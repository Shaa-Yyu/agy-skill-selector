import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  APP_RESOURCE_MIME, APP_RESOURCE_URI,
  type BuildContextResult, type FilterKey, type ListSkillsResult,
  type PreferencesResult, type SkillCounts, type SkillDetailResult, type SkillItem,
} from '../shared/types.js';
import { buildContext } from './contextBuilder.js';
import { PreferencesStore, preferencesPatchSchema } from './preferencesStore.js';
import {
  discoverAntigravityProjects,
  isSameOrInside,
  readSkillDetail,
  scanSkills,
  skillSources,
} from './skillScanner.js';

const EXCERPT_LIMIT = 4_000;
export const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_WARNINGS_IN_PAYLOAD = 20;
const MAX_WARNING_CHARS = 240;
const MAX_TEXT_SUMMARY_ITEMS = 50;
const MAX_TEXT_SUMMARY_CHARS = 8_000;

const OPEN_PICKER_UI_META = {
  ui: { resourceUri: APP_RESOURCE_URI },
  'com.google.antigravity/ui': { entrypoints: [{ type: 'aux_pane', title: 'Skill Picker' }] },
};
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
  /** Explicit allowlist of workspace roots tools may target (defaults to [workspacePath] when set). */
  allowedWorkspaceRoots?: string[];
  homeDir?: string;
}

function toolResult(result: object, text = JSON.stringify(result)): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { ...result } };
}

function toolError(text: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

function formatReadableSkillSummary(skills: SkillItem[], uiSupported: boolean): string {
  const header = uiSupported
    ? `Skill Picker opened with ${skills.length} matching skills.`
    : `Discovered ${skills.length} matching skills (text mode):`;
  if (skills.length === 0) return header;

  const lines = [header];
  const shown = skills.slice(0, MAX_TEXT_SUMMARY_ITEMS);
  for (const skill of shown) {
    const sourceLabel = skill.pluginName ? `${skill.source}:${skill.pluginName}` : skill.source;
    const desc = skill.description ? ` — ${skill.description.slice(0, 120)}` : '';
    const line = `- ${skill.name} [${sourceLabel}]${desc}`;
    if (lines.join('\n').length + line.length + 1 > MAX_TEXT_SUMMARY_CHARS) {
      lines.push(`... (${skills.length - (lines.length - 1)} more skills omitted)`);
      return lines.join('\n');
    }
    lines.push(line);
  }
  if (skills.length > shown.length) {
    lines.push(`... (${skills.length - shown.length} more skills omitted)`);
  }
  return lines.join('\n');
}

export function enforcePayloadBudget(result: ListSkillsResult, maxBytes = MAX_PAYLOAD_BYTES): ListSkillsResult {
  // Bound warnings first so oversized warning lists cannot starve skills or blow the byte cap
  const boundedWarnings = result.warnings
    .slice(0, MAX_WARNINGS_IN_PAYLOAD)
    .map(w => (w.length > MAX_WARNING_CHARS ? w.slice(0, MAX_WARNING_CHARS - 1) + '…' : w));
  if (result.warnings.length > MAX_WARNINGS_IN_PAYLOAD) {
    boundedWarnings.push(`... (${result.warnings.length - MAX_WARNINGS_IN_PAYLOAD} additional warnings omitted)`);
  }

  const candidate: ListSkillsResult = {
    ...result,
    warnings: boundedWarnings,
    preferences: {
      pinnedIds: [...result.preferences.pinnedIds],
      recentIds: [...result.preferences.recentIds],
      defaultFilter: result.preferences.defaultFilter,
    },
  };

  if (Buffer.byteLength(JSON.stringify(candidate), 'utf8') <= maxBytes) {
    return candidate;
  }

  const kept: SkillItem[] = [];
  const truncationNotice = 'Skill list truncated to stay within host payload size budget.';
  const base: ListSkillsResult = {
    ...candidate,
    skills: kept,
    warnings: [...candidate.warnings.slice(0, Math.max(0, MAX_WARNINGS_IN_PAYLOAD - 1)), truncationNotice],
  };

  // If even empty-skills metadata exceeds maxBytes (e.g. huge preference IDs), trim warnings & preferences safely
  while (Buffer.byteLength(JSON.stringify(base), 'utf8') > maxBytes && base.warnings.length > 1) {
    base.warnings.shift();
  }
  while (Buffer.byteLength(JSON.stringify(base), 'utf8') > maxBytes && base.preferences.recentIds.length > 0) {
    base.preferences.recentIds.pop();
  }
  while (Buffer.byteLength(JSON.stringify(base), 'utf8') > maxBytes && base.preferences.pinnedIds.length > 0) {
    base.preferences.pinnedIds.pop();
  }

  let budget = Math.max(0, maxBytes - Buffer.byteLength(JSON.stringify(base), 'utf8'));
  for (const skill of candidate.skills) {
    const itemBytes = Buffer.byteLength(JSON.stringify(skill), 'utf8') + 2;
    if (itemBytes > budget) break;
    kept.push(skill);
    budget -= itemBytes;
  }
  return base;
}

export function createMcpServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: 'agy-skill-selector', version: '1.0.0' });
  const store = new PreferencesStore(options.dataDir);

  async function getClientMcpRoots(): Promise<string[]> {
    const caps = server.server.getClientCapabilities() as Record<string, unknown> | undefined;
    if (!caps || !('roots' in caps)) return [];
    try {
      const response = await server.server.listRoots();
      const paths: string[] = [];
      for (const root of response.roots ?? []) {
        if (typeof root?.uri === 'string' && root.uri.startsWith('file://')) {
          try {
            paths.push(fileURLToPath(root.uri));
          } catch {
            // Ignore malformed file URI
          }
        }
      }
      return paths;
    } catch {
      return [];
    }
  }

  async function resolveAuthorizedWorkspace(requestedWorkspace?: string): Promise<
    { ok: true; workspacePath?: string; authorizedRoot?: string; extraWorkspacePaths?: string[] } | { ok: false; error: string }
  > {
    const configuredRoots = options.allowedWorkspaceRoots?.length
      ? options.allowedWorkspaceRoots
      : (options.workspacePath ? [options.workspacePath] : []);

    const [clientRoots, registeredProjects] = await Promise.all([
      getClientMcpRoots(),
      discoverAntigravityProjects(options.homeDir),
    ]);
    const dynamicWorkspacePaths = [
      ...clientRoots,
      ...registeredProjects.map(p => p.path),
    ];

    const allCandidateRoots = [...configuredRoots, ...dynamicWorkspacePaths];
    const canonicalRoots: string[] = [];
    const seenRoots = new Set<string>();
    for (const root of allCandidateRoots) {
      try {
        const canonical = await realpath(path.resolve(root));
        const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
        if (!seenRoots.has(key)) {
          seenRoots.add(key);
          canonicalRoots.push(canonical);
        }
      } catch {
        // Ignore unresolvable root
      }
    }

    const primaryWorkspace = clientRoots[0] ?? options.workspacePath;
    let canonicalPrimary: string | undefined;
    if (primaryWorkspace) {
      try {
        canonicalPrimary = await realpath(path.resolve(primaryWorkspace));
      } catch {
        canonicalPrimary = undefined;
      }
    }

    if (!requestedWorkspace) {
      const defaultRoot = canonicalPrimary
        ? (canonicalRoots.find(root => isSameOrInside(root, canonicalPrimary!)) ?? canonicalPrimary)
        : canonicalRoots[0];
      return {
        ok: true,
        workspacePath: primaryWorkspace,
        authorizedRoot: defaultRoot,
        extraWorkspacePaths: dynamicWorkspacePaths,
      };
    }

    if (canonicalRoots.length === 0) {
      return { ok: false, error: 'Workspace path is not authorized by server configuration.' };
    }

    let canonicalRequested: string;
    try {
      canonicalRequested = await realpath(path.resolve(requestedWorkspace));
      if (!(await stat(canonicalRequested)).isDirectory()) {
        return { ok: false, error: `Requested workspacePath is not a directory: ${requestedWorkspace}` };
      }
    } catch {
      return { ok: false, error: `Requested workspacePath could not be resolved: ${requestedWorkspace}` };
    }

    const matchedRoot = canonicalRoots.find(root => isSameOrInside(root, canonicalRequested));
    if (!matchedRoot) {
      return {
        ok: false,
        error: 'Requested workspacePath is outside authorized workspace roots.',
      };
    }

    const isDefaultWorkspace = canonicalPrimary !== undefined && (
      process.platform === 'win32'
        ? canonicalRequested.toLowerCase() === canonicalPrimary.toLowerCase()
        : canonicalRequested === canonicalPrimary
    );
    return {
      ok: true,
      workspacePath: canonicalRequested,
      authorizedRoot: matchedRoot,
      extraWorkspacePaths: isDefaultWorkspace ? dynamicWorkspacePaths : undefined,
    };
  }

  function clientSupportsAppsUi(): boolean {
    const caps = server.server.getClientCapabilities() as Record<string, unknown> | undefined;
    if (!caps) return false;
    const extensions = caps.extensions as Record<string, unknown> | undefined;
    const experimental = caps.experimental as Record<string, unknown> | undefined;
    if (extensions && ('io.modelcontextprotocol/ui' in extensions || 'com.google.antigravity/ui' in extensions)) {
      return true;
    }
    if (experimental && ('io.modelcontextprotocol/ui' in experimental || 'ui' in experimental)) {
      return true;
    }
    return false;
  }

  const scan = (
    workspacePath?: string,
    authorizedWorkspaceRoot?: string,
    extraWorkspacePaths?: string[],
    includeShadowed?: boolean,
  ) =>
    scanSkills({
      workspacePath,
      authorizedWorkspaceRoot,
      extraWorkspacePaths,
      homeDir: options.homeDir,
      includeShadowed,
    });

  async function listSkills(args: {
    workspacePath?: string;
    query?: string;
    source?: FilterKey;
    includeShadowed?: boolean;
  }): Promise<{ ok: true; result: ListSkillsResult } | { ok: false; error: string }> {
    const auth = await resolveAuthorizedWorkspace(args.workspacePath);
    if (!auth.ok) return auth;

    const [{ skills: entries, workspacePath, warnings, scannedAt }, preferences] = await Promise.all([
      scan(auth.workspacePath, auth.authorizedRoot, auth.extraWorkspacePaths, args.includeShadowed),
      store.load(),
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
    const payload = enforcePayloadBudget({ skills, preferences, counts, workspacePath, warnings, scannedAt });
    return { ok: true, result: payload };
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

  const openPickerTool = server.registerTool('open_skill_picker', {
    description: 'Open the Skill Picker and discover available skills.',
    inputSchema: listSchema,
    _meta: OPEN_PICKER_UI_META,
  }, async args => {
    const listed = await listSkills(args);
    if (!listed.ok) return toolError(listed.error);
    return toolResult(listed.result, formatReadableSkillSummary(listed.result.skills, clientSupportsAppsUi()));
  });

  // MCP-01: Negotiate UI metadata in tools/list based on client's advertised MCP Apps UI capability
  server.server.oninitialized = () => {
    openPickerTool._meta = clientSupportsAppsUi() ? OPEN_PICKER_UI_META : undefined;
  };

  server.registerTool('app_list_skills', {
    description: 'List discovered skills and preferences.',
    inputSchema: { ...listSchema, includeShadowed: z.boolean().optional() },
    _meta: appOnly,
  }, async args => {
    const listed = await listSkills(args);
    if (!listed.ok) return toolError(listed.error);
    return toolResult(listed.result);
  });

  server.registerTool('app_get_skill_detail', {
    description: 'Read a preview of a discovered skill by ID.',
    inputSchema: { id: idSchema, workspacePath: workspacePathSchema },
    _meta: appOnly,
  }, async ({ id, workspacePath }) => {
    const auth = await resolveAuthorizedWorkspace(workspacePath);
    if (!auth.ok) return toolError(auth.error);

    const { skills, trustedRoots } = await scan(
      auth.workspacePath,
      auth.authorizedRoot,
      auth.extraWorkspacePaths,
      true,
    );
    const entry = skills.find(({ skill }) => skill.id === id);
    if (!entry) return toolError('Skill ID was not found in the scanned workspace.');

    const detail = await readSkillDetail(entry.skill, trustedRoots, EXCERPT_LIMIT);
    if (!detail) return toolError('Skill file failed verification or could not be read safely.');

    const result: SkillDetailResult = {
      skill: entry.skill,
      excerpt: detail.excerpt,
      bodyLength: detail.bodyLength,
      truncated: detail.truncated,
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
    const auth = await resolveAuthorizedWorkspace(workspacePath);
    if (!auth.ok) return toolError(auth.error);

    const { skills } = await scan(
      auth.workspacePath,
      auth.authorizedRoot,
      auth.extraWorkspacePaths,
      true,
    );
    const context = buildContext(selectedIds, new Map(skills.map(({ skill }) => [skill.id, skill])));
    const result: BuildContextResult = {
      ...context,
      preferences: await store.recordRecent(context.selectedIds),
    };
    return toolResult(result);
  });

  return server;
}
