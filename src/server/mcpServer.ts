import { readFile } from 'node:fs/promises';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  APP_RESOURCE_MIME, APP_RESOURCE_URI,
  type BuildContextResult, type FilterKey, type ListSkillsResult,
  type PreferencesResult, type SkillCounts, type SkillDetailResult,
} from '../shared/types.js';
import { buildContext } from './contextBuilder.js';
import { PreferencesStore, preferencesPatchSchema } from './preferencesStore.js';
import { scanSkills, skillSources } from './skillScanner.js';

const EXCERPT_LIMIT = 4_000;
const appOnly = { ui: { visibility: ['app'] } };
const workspacePathSchema = z.string().min(1).optional();
const idSchema = z.string().min(1);
const listSchema = {
  workspacePath: workspacePathSchema,
  query: z.string().optional(),
  source: z.enum(['all', 'pinned', ...skillSources]).optional(),
};

export interface ServerOptions {
  dataDir: string;
  appHtmlPath: string;
  workspacePath?: string;
  homeDir?: string;
}

function toolResult(result: object, text = JSON.stringify(result)): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { ...result } };
}

export function createMcpServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: 'agy-skill-selector', version: '1.0.0' });
  const store = new PreferencesStore(options.dataDir);
  const scan = (workspacePath?: string, includeShadowed?: boolean) =>
    scanSkills({ workspacePath: workspacePath ?? options.workspacePath, homeDir: options.homeDir, includeShadowed });

  async function listSkills(args: {
    workspacePath?: string;
    query?: string;
    source?: FilterKey;
    includeShadowed?: boolean;
  }): Promise<ListSkillsResult> {
    const [{ skills: entries, ...scanInfo }, preferences] = await Promise.all([
      scan(args.workspacePath, args.includeShadowed), store.load(),
    ]);
    const pinned = new Set(preferences.pinnedIds);
    const counts: SkillCounts = { total: entries.length, workspace: 0, global: 0, plugin: 0, builtin: 0, pinned: 0 };
    const query = args.query?.normalize('NFKC').trim().toLowerCase();
    const skills = entries.map(entry => entry.skill).filter(skill => {
      counts[skill.source]++;
      if (pinned.has(skill.id)) counts.pinned++;
      if (args.source === 'pinned' && !pinned.has(skill.id)) return false;
      if (args.source && args.source !== 'all' && args.source !== 'pinned' && args.source !== skill.source) return false;
      return !query || [skill.name, skill.description, skill.pluginName].some(
        field => field?.normalize('NFKC').toLowerCase().includes(query),
      );
    });
    return { ...scanInfo, skills, preferences, counts };
  }

  const resourceMeta = { ui: { prefersBorder: false } };
  server.registerResource('Skill Picker', APP_RESOURCE_URI, {
    mimeType: APP_RESOURCE_MIME,
    _meta: resourceMeta,
  }, async () => ({
    contents: [{
      uri: APP_RESOURCE_URI,
      mimeType: APP_RESOURCE_MIME,
      text: await readFile(options.appHtmlPath, 'utf8'),
      _meta: resourceMeta,
    }],
  }));

  server.registerTool('open_skill_picker', {
    description: 'Open the Skill Picker and discover available skills.',
    inputSchema: listSchema,
    _meta: {
      ui: { resourceUri: APP_RESOURCE_URI },
      'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'Skill Picker' }] },
    },
  }, async args => {
    const result = await listSkills(args);
    return toolResult(result, `Skill Picker opened with ${result.skills.length} matching skills.`);
  });

  server.registerTool('app_list_skills', {
    description: 'List discovered skills and preferences.',
    inputSchema: { ...listSchema, includeShadowed: z.boolean().optional() },
    _meta: appOnly,
  }, async args => toolResult(await listSkills(args)));

  server.registerTool('app_get_skill_detail', {
    description: 'Read a preview of a discovered skill by ID.',
    inputSchema: { id: idSchema, workspacePath: workspacePathSchema },
    _meta: appOnly,
  }, async ({ id, workspacePath }) => {
    const { skills } = await scan(workspacePath, true);
    const entry = skills.find(({ skill }) => skill.id === id);
    if (!entry) return { isError: true, content: [{ type: 'text', text: 'Skill ID was not found in the scanned workspace.' }] };

    const result: SkillDetailResult = {
      skill: entry.skill,
      excerpt: entry.body.slice(0, EXCERPT_LIMIT),
      bodyLength: entry.body.length,
      truncated: entry.body.length > EXCERPT_LIMIT,
    };
    return toolResult(result);
  });

  server.registerTool('app_save_preferences', {
    description: 'Update the supplied picker preferences.',
    inputSchema: preferencesPatchSchema,
    _meta: appOnly,
  }, async patch => {
    const result: PreferencesResult = { preferences: await store.save(patch) };
    return toolResult(result);
  });

  server.registerTool('app_build_context', {
    description: 'Build assistant context and refresh recents for selected skill IDs.',
    inputSchema: { selectedIds: z.array(idSchema), workspacePath: workspacePathSchema },
    _meta: appOnly,
  }, async ({ selectedIds, workspacePath }) => {
    const { skills } = await scan(workspacePath, true);
    const context = buildContext(selectedIds, new Map(skills.map(({ skill }) => [skill.id, skill])));
    const result: BuildContextResult = {
      ...context,
      preferences: await store.recordRecent(context.selectedIds),
    };
    return toolResult(result);
  });

  return server;
}
