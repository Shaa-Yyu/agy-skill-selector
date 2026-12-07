import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { expect, it } from 'vitest';
import { APP_RESOURCE_MIME, APP_RESOURCE_URI } from '../../src/shared/types.js';
import { buildPluginBundle, copyTreeNoSymlinks } from '../../scripts/build-plugin.mjs';
import { installPlugin } from '../../scripts/install-plugin.mjs';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

it('builds a self-contained dist-plugin that starts over stdio in an isolated directory without node_modules', async () => {
  const isolatedOut = path.join(temp(), 'isolated-plugin');
  await buildPluginBundle({ repoRoot: process.cwd(), outDir: isolatedOut });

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
  const client = new Client({ name: 'isolated-bundle-test', version: '1.0.0' });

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

it('rejects symlinks and junctions pointing outside copy root', async () => {
  const srcRoot = path.join(temp(), 'src-root');
  const outside = path.join(temp(), 'outside-secret');
  await mkdir(srcRoot, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, 'secret.txt'), 'secret');
  await symlink(outside, path.join(srcRoot, 'linked-dir'), 'junction');

  expect(() => copyTreeNoSymlinks(srcRoot, path.join(temp(), 'dest-root'), srcRoot)).toThrow(/symbolic link|junction/i);
});

it('installs transactionally and preserves existing working installation if staging fails', async () => {
  const bundleDir = path.join(temp(), 'bundle');
  await buildPluginBundle({ repoRoot: process.cwd(), outDir: bundleDir });

  const targetDir = path.join(temp(), 'installed', 'skill-selector');
  installPlugin({ srcDir: bundleDir, targetDir, nodeBin: process.execPath });

  const installedConfig = JSON.parse(await readFile(path.join(targetDir, 'mcp_config.json'), 'utf8'));
  expect(installedConfig.mcpServers['skill-selector'].command).toBe(process.execPath);

  // Write a sentinel file to the existing working installation
  await writeFile(path.join(targetDir, 'v1-marker.txt'), 'keep-v1');

  // Attempt a failing install (broken staged server via beforeSwapHook)
  expect(() => installPlugin({
    srcDir: bundleDir,
    targetDir,
    nodeBin: process.execPath,
    beforeSwapHook: (stagingDir: string) => {
      throw new Error('Simulated staging failure');
    },
  })).toThrow('Simulated staging failure');

  // Existing v1 installation must remain completely intact!
  expect(await readFile(path.join(targetDir, 'v1-marker.txt'), 'utf8')).toBe('keep-v1');
});
