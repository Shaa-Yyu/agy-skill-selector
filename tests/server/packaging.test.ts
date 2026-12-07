import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build as esbuild } from 'esbuild';
import { build as viteBuild } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { expect, it } from 'vitest';
import { APP_RESOURCE_MIME, APP_RESOURCE_URI } from '../../src/shared/types.js';
import { buildPluginBundle, copyTreeNoSymlinks } from '../../scripts/build-plugin.mjs';
import { installPlugin } from '../../scripts/install-plugin.mjs';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

/**
 * TEST-01: Build fresh server + single-file app artifacts directly from current src/
 * into an isolated temporary directory so packaging tests NEVER depend on pre-built dist/.
 */
async function buildFreshInputsInTemp(baseDir: string) {
  const serverBuildRoot = path.join(baseDir, 'fresh-server');
  const compiledServerEntry = path.join(serverBuildRoot, 'server', 'index.js');
  const appOutDir = path.join(baseDir, 'fresh-app');

  await esbuild({
    entryPoints: [path.resolve(process.cwd(), 'src', 'server', 'index.ts')],
    outfile: compiledServerEntry,
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });

  await viteBuild({
    configFile: false,
    logLevel: 'silent',
    root: path.resolve(process.cwd(), 'src', 'app'),
    plugins: [viteSingleFile()],
    build: {
      outDir: appOutDir,
      emptyOutDir: true,
      target: 'es2022',
      assetsInlineLimit: 100_000_000,
      cssCodeSplit: false,
    },
  });

  return {
    serverBuildRoot,
    compiledServerEntry,
    appHtmlPath: path.join(appOutDir, 'index.html'),
  };
}

it('PKG-01 & TEST-01: builds a fresh self-contained plugin that passes stdio handshake in an isolated directory', async () => {
  const inputs = await buildFreshInputsInTemp(temp());
  const isolatedOut = path.join(temp(), 'isolated-plugin');
  await buildPluginBundle({
    repoRoot: process.cwd(),
    outDir: isolatedOut,
    ...inputs,
  });

  const isolatedWorkspace = path.join(temp(), 'ws');
  await writeSkill(path.join(isolatedWorkspace, '.agents', 'skills'), 'demo', '---\nname: Demo\ndescription: Isolated test\n---\n# Demo');
  const dataDir = path.join(temp(), 'plugin-data');

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      path.join(isolatedOut, 'server', 'server', 'index.js'),
      '--data-dir',
      dataDir,
      '--workspace',
      isolatedWorkspace,
    ],
    cwd: temp(),
  });
  const client = new Client(
    { name: 'isolated-bundle-test', version: '1.0.0' },
    { capabilities: { experimental: { 'io.modelcontextprotocol/ui': {} } } },
  );

  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name)).toEqual([
      'open_skill_picker',
      'app_list_skills',
      'app_get_skill_detail',
      'app_save_preferences',
      'app_build_context',
    ]);
    expect(tools[0]._meta).toBeDefined();
    const resource = await client.readResource({ uri: APP_RESOURCE_URI });
    expect(resource.contents[0].mimeType).toBe(APP_RESOURCE_MIME);
    const html = (resource.contents[0] as { text: string }).text;
    expect(html).toContain('Skill Picker');
    expect(html).not.toMatch(/<script[^>]+src=["']https?:/i);
    expect(html).not.toMatch(/<link[^>]+href=["']https?:/i);
  } finally {
    await client.close();
  }
});

it('PKG-03: rejects symlinks/junctions in both copyTreeNoSymlinks and esbuild server inputs', async () => {
  const srcRoot = path.join(temp(), 'src-root');
  const outside = path.join(temp(), 'outside-secret');
  await mkdir(srcRoot, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  await symlink(outside, path.join(srcRoot, 'linked-dir'), 'junction');

  expect(() => copyTreeNoSymlinks(srcRoot, path.join(temp(), 'dest-root'), srcRoot)).toThrow(/symbolic link|junction/i);

  // Also test esbuild input boundary: a linked module inside serverBuildRoot must be rejected!
  const fakeBuildRoot = path.join(temp(), 'linked-build');
  const fakeEntryDir = path.join(fakeBuildRoot, 'server');
  const fakeAppHtml = path.join(temp(), 'fake-app.html');
  await mkdir(fakeEntryDir, { recursive: true });
  await writeFile(fakeAppHtml, '<!doctype html><div>App</div>');
  await writeFile(path.join(outside, 'leak.js'), 'export const leaked = 42;\n');
  await symlink(outside, path.join(fakeEntryDir, 'linked-mod'), 'junction');
  await writeFile(
    path.join(fakeEntryDir, 'index.js'),
    "import { leaked } from './linked-mod/leak.js'; console.log(leaked);\n",
  );

  await expect(buildPluginBundle({
    repoRoot: process.cwd(),
    outDir: path.join(temp(), 'bad-out'),
    serverBuildRoot: fakeBuildRoot,
    compiledServerEntry: path.join(fakeEntryDir, 'index.js'),
    appHtmlPath: fakeAppHtml,
  })).rejects.toThrow(/symbolic link|junction|outside allowed/i);
});

it('PKG-02: validates manifest & real stdio launch config during install and preserves v1 on invalid config or manifest', async () => {
  const inputs = await buildFreshInputsInTemp(temp());
  const bundleDir = path.join(temp(), 'bundle');
  await buildPluginBundle({ repoRoot: process.cwd(), outDir: bundleDir, ...inputs });

  const targetDir = path.join(temp(), 'installed', 'skill-selector');
  await installPlugin({ srcDir: bundleDir, targetDir, nodeBin: process.execPath });

  const installedConfig = JSON.parse(await readFile(path.join(targetDir, 'mcp_config.json'), 'utf8'));
  expect(installedConfig.mcpServers['skill-selector'].command).toBe(process.execPath);

  await writeFile(path.join(targetDir, 'v1-marker.txt'), 'keep-v1');

  // 1. Corrupt plugin.json in a copy of bundle -> install fails preflight and keeps v1 intact
  const badManifestBundle = path.join(temp(), 'bad-manifest-bundle');
  copyTreeNoSymlinks(bundleDir, badManifestBundle, bundleDir);
  await writeFile(path.join(badManifestBundle, 'plugin.json'), '{ invalid json');
  await expect(installPlugin({ srcDir: badManifestBundle, targetDir, nodeBin: process.execPath }))
    .rejects.toThrow(/Invalid plugin\.json/i);
  expect(await readFile(path.join(targetDir, 'v1-marker.txt'), 'utf8')).toBe('keep-v1');

  // 2. Broken mcp_config.json startup args -> real stdio preflight fails and keeps v1 intact
  const badArgsBundle = path.join(temp(), 'bad-args-bundle');
  copyTreeNoSymlinks(bundleDir, badArgsBundle, bundleDir);
  await writeFile(
    path.join(badArgsBundle, 'mcp_config.json'),
    JSON.stringify({ mcpServers: { 'skill-selector': { command: 'node', args: ['${PLUGIN_ROOT}/missing.js'] } } }),
  );
  await expect(installPlugin({ srcDir: badArgsBundle, targetDir, nodeBin: process.execPath }))
    .rejects.toThrow(/exited prematurely|handshake/i);
  expect(await readFile(path.join(targetDir, 'v1-marker.txt'), 'utf8')).toBe('keep-v1');
});
