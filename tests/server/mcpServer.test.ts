import { readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { expect, it } from 'vitest';
import { APP_RESOURCE_MIME, APP_RESOURCE_URI } from '../../src/shared/types.js';
import { createMcpServer, parseCliArgs } from '../../src/server/index.js';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

it('exposes the picker UI and executes every tool over the MCP protocol', async () => {
  const workspacePath = temp();
  const skillRoot = path.join(workspacePath, '.agents', 'skills');
  const body = '# Instructions\n' + 'x'.repeat(4_100);
  const skillFile = await writeSkill(skillRoot, 'formatter', `---\nname: Formatter\ndescription: Format YAML\n---\n${body}`);
  const another = await writeSkill(path.join(temp(), 'other', '.agent', 'skills'), 'other', '# Other');
  const privateFile = await writeSkill(workspacePath, 'private', 'Secret material');
  const appHtmlPath = path.join(temp(), 'app.html');
  const html = '<!doctype html><title>Picker</title>';
  await writeFile(appHtmlPath, html);
  const dataDir = path.join(temp(), 'data');
  const server = createMcpServer({ workspacePath, dataDir, appHtmlPath, homeDir: path.join(temp(), 'empty-home') });
  const client = new Client({ name: 'skill-picker-test', version: '1.0.0' });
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
    expect(opened.content).toEqual([{ type: 'text', text: 'Skill Picker opened with 1 matching skills.' }]);
    expect(opened.structuredContent).toMatchObject({
      skills: [{ id, skillFilePath: await realpath(skillFile) }],
      counts: { total: 1, workspace: 1, pinned: 0 },
      workspacePath: await realpath(workspacePath),
      scannedAt: expect.any(String),
    });
    expect((await call('open_skill_picker')).isError).not.toBe(true);

    expect((await call('app_save_preferences', { pinnedIds: [id], defaultFilter: 'pinned' })).structuredContent)
      .toEqual({ preferences: { pinnedIds: [id], recentIds: [], defaultFilter: 'pinned' } });
    expect((await call('app_save_preferences', { defaultFilter: 'invalid' })).isError).toBe(true);
    expect((await call('app_list_skills', { query: 'YAML', source: 'pinned' })).structuredContent)
      .toMatchObject({ skills: [{ id }], counts: { pinned: 1 } });
    expect((await call('app_list_skills', { source: 'builtin' })).structuredContent)
      .toMatchObject({ skills: [], counts: { total: 1 } });
    expect((await call('app_list_skills', { workspacePath: path.join(temp(), 'other') })).structuredContent)
      .toMatchObject({ skills: [{ id: 'workspace:other', skillFilePath: await realpath(another) }] });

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
    expect((await call('app_get_skill_detail', { id, workspacePath: path.join(temp(), 'other') })).isError).toBe(true);

    const context = await call('app_build_context', { selectedIds: [id, ...invalidIds, id] });
    expect(context.structuredContent).toEqual({
      selectedIds: [id],
      missingIds: invalidIds,
      contextText: expect.stringContaining(await realpath(skillFile)),
      quickSendPrompt: expect.stringContaining('Formatter'),
      preferences: { pinnedIds: [id], recentIds: [id], defaultFilter: 'pinned' },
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

it('resolves CLI paths and gives --app-html precedence over the environment', () => {
  const env = { SKILL_SELECTOR_APP_HTML: 'env.html' };
  expect(parseCliArgs(['--data-dir', 'picker data', '--workspace=work', '--app-html', 'override.html'], env, temp()))
    .toEqual({
      dataDir: path.join(temp(), 'picker data'),
      workspacePath: path.join(temp(), 'work'),
      appHtmlPath: path.join(temp(), 'override.html'),
    });
  expect(parseCliArgs([], env, temp()).appHtmlPath).toBe(path.join(temp(), 'env.html'));
  expect(parseCliArgs([], {}, temp()).appHtmlPath).toMatch(/dist[/\\]app[/\\]index\.html$/);
  expect(parseCliArgs([], {}, temp()).workspacePath).toBe(temp());
  expect(() => parseCliArgs(['--workspace'], env, temp())).toThrow();
  expect(() => parseCliArgs(['--app-html='], env, temp())).toThrow();
});
