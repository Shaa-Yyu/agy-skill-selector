import { mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';
import { APP_RESOURCE_MIME, APP_RESOURCE_URI, type ListSkillsResult } from '../../src/shared/types.js';
import { createMcpServer, parseCliArgs } from '../../src/server/index.js';
import { enforcePayloadBudget } from '../../src/server/mcpServer.js';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

it('exposes the picker UI to UI-capable clients and executes every tool over the MCP protocol', async () => {
  const workspacePath = path.join(temp(), 'primary');
  const allowedOther = path.join(temp(), 'allowed-other');
  const unauthorizedOther = path.join(temp(), 'unauthorized-other');
  const skillRoot = path.join(workspacePath, '.agents', 'skills');
  const body = '# Instructions\n' + 'x'.repeat(4_100);
  const skillFile = await writeSkill(skillRoot, 'formatter', `---\nname: Formatter\ndescription: Format YAML\n---\n${body}`);
  const another = await writeSkill(path.join(allowedOther, '.agent', 'skills'), 'other', '# Other');
  await writeSkill(path.join(unauthorizedOther, '.agent', 'skills'), 'secret-skill', '# Unauthorized');
  const privateFile = await writeSkill(workspacePath, 'private', 'Secret material');
  const appHtmlPath = path.join(temp(), 'app.html');
  const html = '<!doctype html><title>Picker</title>';
  await writeFile(appHtmlPath, html);
  const dataDir = path.join(temp(), 'data');
  const server = createMcpServer({
    workspacePath,
    allowedWorkspaceRoots: [workspacePath, allowedOther],
    dataDir,
    appHtmlPath,
    homeDir: path.join(temp(), 'empty-home'),
  });
  const client = new Client(
    { name: 'skill-picker-ui-test', version: '1.0.0' },
    { capabilities: { experimental: { 'io.modelcontextprotocol/ui': {} } } },
  );
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const call = (name: string, args?: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }, CallToolResultSchema);

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const tools = (await client.listTools()).tools;
    expect(tools.map(tool => tool.name)).toEqual([
      'open_skill_picker', 'app_list_skills', 'app_get_skill_detail', 'app_save_preferences', 'app_build_context',
    ]);
    expect(tools[0].inputSchema.required ?? []).toEqual([]);
    expect(tools[0]._meta).toEqual({
      ui: { resourceUri: APP_RESOURCE_URI },
      'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'Skill Picker' }] },
    });
    for (const tool of tools.slice(1)) {
      expect(tool._meta?.ui).toEqual({ visibility: ['app'] });
    }

    const resource = { uri: APP_RESOURCE_URI, mimeType: APP_RESOURCE_MIME, _meta: { ui: { prefersBorder: false } } };
    expect((await client.listResources()).resources).toEqual([{ name: 'Skill Picker', ...resource }]);
    expect((await client.readResource({ uri: APP_RESOURCE_URI })).contents).toEqual([{ ...resource, text: html }]);

    const id = 'workspace:formatter';
    const opened = await call('open_skill_picker', {});
    const openedText = (opened.content[0] as { type: string; text: string }).text;
    expect(openedText).toContain('Skill Picker opened with 1 matching skills.');
    expect(openedText).toContain('Formatter [workspace]');
    expect(opened.structuredContent).toMatchObject({
      skills: [{ id, skillFilePath: await realpath(skillFile) }],
      counts: { total: 1, workspace: 1, pinned: 0 },
      workspacePath: await realpath(workspacePath),
      scannedAt: expect.any(String),
    });
    expect((await call('open_skill_picker')).isError).not.toBe(true);

    expect((await call('app_save_preferences', { pinnedIds: [id], defaultFilter: 'pinned' })).structuredContent)
      .toEqual({ preferences: { pinnedIds: [id], recentIds: [], defaultFilter: 'pinned', revision: 1 } });
    expect((await call('app_save_preferences', { defaultFilter: 'invalid' })).isError).toBe(true);
    expect((await call('app_list_skills', { query: 'YAML', source: 'pinned' })).structuredContent)
      .toMatchObject({ skills: [{ id }], counts: { pinned: 1 } });
    expect((await call('app_list_skills', { source: 'builtin' })).structuredContent)
      .toMatchObject({ skills: [], counts: { total: 1 } });

    // SEC-02: Authorized second workspace succeeds, unauthorized workspace is denied across all tools
    expect((await call('app_list_skills', { workspacePath: allowedOther })).structuredContent)
      .toMatchObject({ skills: [{ id: 'workspace:other', skillFilePath: await realpath(another) }] });
    for (const [toolName, args] of [
      ['open_skill_picker', { workspacePath: unauthorizedOther }],
      ['app_list_skills', { workspacePath: unauthorizedOther }],
      ['app_get_skill_detail', { id: 'workspace:secret-skill', workspacePath: unauthorizedOther }],
      ['app_build_context', { selectedIds: ['workspace:secret-skill'], workspacePath: unauthorizedOther }],
    ] as const) {
      const denied = await call(toolName, args);
      expect(denied.isError).toBe(true);
      expect((denied.content[0] as { text: string }).text).toContain('outside authorized workspace roots');
    }

    const detail = await call('app_get_skill_detail', { id });
    expect(detail.structuredContent).toMatchObject({
      skill: { id }, excerpt: body.slice(0, 4_000), bodyLength: body.length, truncated: true,
    });
    const invalidIds = [skillFile, privateFile, '../../private/SKILL.md', '__proto__'];
    for (const invalid of invalidIds) {
      const rejected = await call('app_get_skill_detail', { id: invalid });
      expect(rejected.isError).toBe(true);
      expect(rejected.structuredContent).toBeUndefined();
    }
    expect((await call('app_get_skill_detail', {})).isError).toBe(true);
    expect((await call('app_get_skill_detail', { id, workspacePath: allowedOther })).isError).toBe(true);

    const context = await call('app_build_context', { selectedIds: [id, ...invalidIds, id] });
    expect(context.structuredContent).toEqual({
      selectedIds: [id],
      missingIds: invalidIds,
      contextText: expect.stringContaining(await realpath(skillFile)),
      quickSendPrompt: expect.stringContaining('Formatter'),
      preferences: { pinnedIds: [id], recentIds: [id], defaultFilter: 'pinned', revision: 2 },
    });
    expect(context.structuredContent).not.toMatchObject({ contextText: expect.stringContaining('Secret material') });
    expect(JSON.parse(await readFile(path.join(dataDir, 'preferences.json'), 'utf8')).recentIds).toEqual([id]);

    await rename(path.dirname(skillFile), path.join(temp(), 'removed'));
    await symlink(path.dirname(privateFile), path.dirname(skillFile), 'junction');
    expect((await call('app_get_skill_detail', { id })).isError).toBe(true);
    expect((await call('app_build_context', { selectedIds: [id] })).structuredContent)
      .toMatchObject({ selectedIds: [], missingIds: [id], contextText: '', quickSendPrompt: '' });
  } finally {
    await client.close();
    await server.close();
  }
});

it('MCP-01: strips UI panel metadata in tools/list and returns text mode for text-only clients', async () => {
  const workspacePath = path.join(temp(), 'text-ws');
  await writeSkill(path.join(workspacePath, '.agents', 'skills'), 'alpha', '---\nname: Alpha\ndescription: Alpha helper\n---\n# Alpha');
  const appHtmlPath = path.join(temp(), 'app.html');
  await writeFile(appHtmlPath, '<!doctype html>');
  const server = createMcpServer({
    workspacePath,
    dataDir: path.join(temp(), 'text-data'),
    appHtmlPath,
    homeDir: path.join(temp(), 'empty-home'),
  });
  const textOnlyClient = new Client({ name: 'cli-text-only', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await textOnlyClient.connect(clientTransport);
    const tools = (await textOnlyClient.listTools()).tools;
    expect(tools[0].name).toBe('open_skill_picker');
    expect(tools[0]._meta).toBeUndefined();

    const opened = await textOnlyClient.callTool({ name: 'open_skill_picker', arguments: {} }, CallToolResultSchema);
    const text = (opened.content[0] as { text: string }).text;
    expect(text).toContain('Discovered 1 matching skills (text mode):');
    expect(text).toContain('Alpha [workspace] — Alpha helper');
  } finally {
    await textOnlyClient.close();
    await server.close();
  }
});

it('SEC-02: prevents scanning parent git repo skills above the authorized workspace root', async () => {
  const repoRoot = path.join(temp(), 'parent-repo');
  const subPkg = path.join(repoRoot, 'packages', 'sub');
  await mkdir(subPkg, { recursive: true });
  await writeFile(path.join(repoRoot, '.git'), 'gitdir: ../fake');
  await writeSkill(path.join(repoRoot, '.agents', 'skills'), 'parent-only', '---\nname: ParentOnly\n---\n# Parent');
  await writeSkill(path.join(subPkg, '.agents', 'skills'), 'sub-only', '---\nname: SubOnly\n---\n# Sub');
  const appHtmlPath = path.join(temp(), 'app.html');
  await writeFile(appHtmlPath, '<!doctype html>');

  const server = createMcpServer({
    workspacePath: subPkg,
    allowedWorkspaceRoots: [subPkg],
    dataDir: path.join(temp(), 'sub-data'),
    appHtmlPath,
    homeDir: path.join(temp(), 'empty-home'),
  });
  const client = new Client({ name: 'sub-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const listed = await client.callTool({ name: 'app_list_skills', arguments: {} }, CallToolResultSchema);
    const sc = listed.structuredContent as unknown as ListSkillsResult;
    expect(sc.skills.map(s => s.name)).toEqual(['SubOnly']);
  } finally {
    await client.close();
    await server.close();
  }
});

it('SEC-03: enforces full serialized payload byte budget across skills, warnings, and preferences', () => {
  const hugeResult: ListSkillsResult = {
    skills: Array.from({ length: 100 }, (_, i) => ({
      id: `workspace:s${i}`,
      name: `Skill ${i}`,
      description: 'D'.repeat(400),
      source: 'workspace',
      skillFilePath: `/ws/s${i}/SKILL.md`,
      skillDir: `/ws/s${i}`,
    })),
    preferences: {
      pinnedIds: Array.from({ length: 50 }, (_, i) => `workspace:${'p'.repeat(40)}${i}`),
      recentIds: Array.from({ length: 30 }, (_, i) => `workspace:${'r'.repeat(40)}${i}`),
      defaultFilter: 'all',
    },
    counts: { total: 100, workspace: 100, global: 0, plugin: 0, builtin: 0, pinned: 50 },
    workspacePath: '/ws',
    warnings: Array.from({ length: 60 }, (_, i) => `Warning ${i}: ` + 'W'.repeat(500)),
    scannedAt: new Date().toISOString(),
  };

  const budget = 4_096;
  const bounded = enforcePayloadBudget(hugeResult, budget);
  expect(Buffer.byteLength(JSON.stringify(bounded), 'utf8')).toBeLessThanOrEqual(budget);
  expect(bounded.warnings.length).toBeLessThanOrEqual(21);
});

it('discovers workspace skills from registered Antigravity projects (~/.gemini/config/projects/*.json) across open, refresh, detail, and context', async () => {
  const defaultCwd = path.join(temp(), 'default-cwd');
  const registeredProject = path.join(temp(), 'Antigravity项目');
  const homeDir = path.join(temp(), 'agy-home');
  const projectsDir = path.join(homeDir, '.gemini', 'config', 'projects');
  await mkdir(defaultCwd, { recursive: true });
  await mkdir(projectsDir, { recursive: true });

  const originSkill = await writeSkill(
    path.join(registeredProject, '.agents', 'skills'),
    'origin-2022-local',
    '---\nname: origin-2022-local\ndescription: Local Origin 2022 plotting helper\n---\n# Origin 2022 Guide',
  );
  await writeFile(
    path.join(projectsDir, 'proj-1.json'),
    JSON.stringify({
      id: 'proj-1',
      name: 'Antigravity项目',
      projectResources: {
        resources: [{ folderUri: pathToFileURL(registeredProject).href }],
      },
    }),
  );

  const appHtmlPath = path.join(temp(), 'app.html');
  await writeFile(appHtmlPath, '<!doctype html>');
  const server = createMcpServer({
    workspacePath: defaultCwd,
    dataDir: path.join(temp(), 'proj-data'),
    appHtmlPath,
    homeDir,
  });
  const client = new Client({ name: 'registered-projects-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const call = (name: string, args?: Record<string, unknown>) =>
    client.callTool({ name, arguments: args }, CallToolResultSchema);

  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    // 1. open_skill_picker({}) discovers origin-2022-local from registered project
    const opened = await call('open_skill_picker', {});
    const openedData = opened.structuredContent as unknown as ListSkillsResult;
    expect(openedData.skills.map(s => s.name)).toContain('origin-2022-local');

    // 2. Refresh, detail, and context using returned workspacePath still resolve origin-2022-local!
    const refreshed = await call('app_list_skills', { workspacePath: openedData.workspacePath });
    expect((refreshed.structuredContent as unknown as ListSkillsResult).skills.map(s => s.name))
      .toContain('origin-2022-local');

    const detail = await call('app_get_skill_detail', {
      id: 'workspace:origin-2022-local',
      workspacePath: openedData.workspacePath,
    });
    expect(detail.isError).not.toBe(true);
    expect(detail.structuredContent).toMatchObject({
      skill: { name: 'origin-2022-local', skillFilePath: await realpath(originSkill) },
      excerpt: '# Origin 2022 Guide',
    });

    const ctx = await call('app_build_context', {
      selectedIds: ['workspace:origin-2022-local'],
      workspacePath: openedData.workspacePath,
    });
    expect(ctx.isError).not.toBe(true);
    expect(ctx.structuredContent).toMatchObject({
      selectedIds: ['workspace:origin-2022-local'],
      contextText: expect.stringContaining(await realpath(originSkill)),
    });
  } finally {
    await client.close();
    await server.close();
  }
});

it('resolves CLI paths, allowed workspaces, and gives --app-html precedence over the environment', () => {
  const env = {
    SKILL_SELECTOR_APP_HTML: 'env.html',
    SKILL_SELECTOR_ALLOWED_WORKSPACES: ['extra-a', 'extra-b'].join(path.delimiter),
  };
  expect(parseCliArgs(
    ['--data-dir', 'picker data', '--workspace=work', '--allowed-workspace', 'cli-extra', '--app-html', 'override.html'],
    env,
    temp(),
  )).toEqual({
    dataDir: path.join(temp(), 'picker data'),
    workspacePath: path.join(temp(), 'work'),
    allowedWorkspaceRoots: [
      path.join(temp(), 'work'),
      path.join(temp(), 'cli-extra'),
      path.join(temp(), 'extra-a'),
      path.join(temp(), 'extra-b'),
    ],
    appHtmlPath: path.join(temp(), 'override.html'),
  });
  expect(parseCliArgs([], { SKILL_SELECTOR_APP_HTML: 'env.html' }, temp()).appHtmlPath).toBe(path.join(temp(), 'env.html'));
  expect(parseCliArgs([], {}, temp()).appHtmlPath).toMatch(/dist[/\\]app[/\\]index\.html$/);
  expect(parseCliArgs([], {}, temp()).workspacePath).toBe(temp());
  expect(() => parseCliArgs(['--workspace'], env, temp())).toThrow();
  expect(() => parseCliArgs(['--app-html='], env, temp())).toThrow();
});
