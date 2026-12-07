import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  BuildContextResult,
  FilterKey,
  ListSkillsResult,
  PreferencesResult,
  SkillDetailResult,
  SkillItem,
  UserPreferences,
} from '../shared/types.js';

export interface HostCapabilitiesSummary {
  serverTools: boolean;
  updateModelContext: boolean;
  message: boolean;
  isPreviewMode: boolean;
}

export interface PickerHostBridge {
  connect(): Promise<HostCapabilitiesSummary>;
  callTool<T>(name: string, args: Record<string, unknown>): Promise<T>;
  updateModelContext(text: string): Promise<void>;
  sendMessage(text: string): Promise<void>;
  onToolInput(handler: (args: Record<string, unknown>) => void): void;
  onToolResult(handler: (result: ListSkillsResult) => void): void;
  onToolError(handler: (message: string) => void): void;
  onToolCancelled(handler: (reason?: string) => void): void;
  onPreviewUpdate?(handler: (info: { contextText: string; lastSentMessage: string }) => void): void;
}

function extractErrorText(raw: {
  content?: Array<{ type: string; text?: string }>;
}): string {
  return raw.content?.find(c => c.type === 'text' && c.text)?.text ?? 'Tool call failed';
}

function extractStructuredResult<T>(raw: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type: string; text?: string }>;
}): T {
  if (raw.isError) {
    throw new Error(extractErrorText(raw));
  }
  if (raw.structuredContent && typeof raw.structuredContent === 'object') {
    return raw.structuredContent as T;
  }
  const textBlock = raw.content?.find(c => c.type === 'text' && c.text)?.text;
  if (textBlock) {
    return JSON.parse(textBlock) as T;
  }
  throw new Error('Server returned empty tool result');
}

function isListSkillsResult(value: unknown): value is ListSkillsResult {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return Array.isArray(candidate.skills) && typeof candidate.counts === 'object' && candidate.counts !== null;
}

export function createMcpAppBridge(): PickerHostBridge {
  const app = new App({ name: 'agy-skill-selector', version: '1.0.0' }, {});
  let inputHandler: ((args: Record<string, unknown>) => void) | null = null;
  let resultHandler: ((result: ListSkillsResult) => void) | null = null;
  let errorHandler: ((message: string) => void) | null = null;
  let cancelledHandler: ((reason?: string) => void) | null = null;
  let caps: HostCapabilitiesSummary = {
    serverTools: false,
    updateModelContext: false,
    message: false,
    isPreviewMode: false,
  };

  function applyThemeFromContext(): void {
    const ctx = app.getHostContext();
    if (!ctx) return;
    if (ctx.theme) {
      applyDocumentTheme(ctx.theme);
      document.documentElement.setAttribute('data-theme', ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  }

  return {
    onToolInput(handler) {
      inputHandler = handler;
    },
    onToolResult(handler) {
      resultHandler = handler;
    },
    onToolError(handler) {
      errorHandler = handler;
    },
    onToolCancelled(handler) {
      cancelledHandler = handler;
    },
    async connect(): Promise<HostCapabilitiesSummary> {
      // Register all lifecycle handlers BEFORE connect() so no notification is missed.
      app.ontoolinput = ({ arguments: args }) => {
        if (inputHandler && args && typeof args === 'object') {
          inputHandler(args as Record<string, unknown>);
        }
      };

      app.ontoolresult = (result) => {
        if (result.isError) {
          errorHandler?.(extractErrorText(result));
          return;
        }
        const candidate = result.structuredContent;
        if (isListSkillsResult(candidate)) {
          resultHandler?.(candidate);
        } else {
          errorHandler?.('Received unexpected tool result payload.');
        }
      };

      app.ontoolcancelled = (params) => {
        const reason = typeof params?.reason === 'string' ? params.reason : undefined;
        cancelledHandler?.(reason);
      };

      app.onhostcontextchanged = (ctx) => {
        if (ctx.theme) {
          applyDocumentTheme(ctx.theme);
          document.documentElement.setAttribute('data-theme', ctx.theme);
        }
        if (ctx.styles?.variables) {
          applyHostStyleVariables(ctx.styles.variables);
        }
      };

      await app.connect();
      applyThemeFromContext();

      const hostCaps = app.getHostCapabilities();
      caps = {
        serverTools: Boolean(hostCaps?.serverTools),
        updateModelContext: Boolean(hostCaps?.updateModelContext),
        message: Boolean(hostCaps?.message),
        isPreviewMode: false,
      };
      return caps;
    },
    async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
      if (!caps.serverTools) {
        throw new Error('Host does not advertise serverTools capability');
      }
      const raw = await app.callServerTool({ name, arguments: args });
      return extractStructuredResult<T>(raw);
    },
    async updateModelContext(text: string): Promise<void> {
      if (!caps.updateModelContext) return;
      await app.updateModelContext({
        content: text ? [{ type: 'text', text }] : [],
      });
    },
    async sendMessage(text: string): Promise<void> {
      if (!caps.message) {
        throw new Error('Current host view does not support sending chat messages');
      }
      const res = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      if (res && res.isError) {
        throw new Error('Host rejected sendMessage request');
      }
    },
  };
}

/**
 * Local standalone browser preview bridge used ONLY when opened outside an iframe
 * (window.self === window.top), e.g., `npm run dev:app` and browser E2E testing.
 */
export function createPreviewBridge(): PickerHostBridge {
  const sampleSkills: SkillItem[] = [
    {
      id: 'workspace:project-deploy-check',
      name: 'project-deploy-check',
      description: 'Verify build artifacts, environment variables, and smoke tests before release.',
      source: 'workspace',
      skillFilePath: 'H:/DualAI-Workspace/.agents/skills/project-deploy-check/SKILL.md',
      skillDir: 'H:/DualAI-Workspace/.agents/skills/project-deploy-check',
    },
    {
      id: 'plugin:dual-ai-dev/dual-ai-workflow',
      name: 'dual-ai-workflow',
      description: 'Orchestrate Dual-AI collaborative development (Gemini x Codex CLI) inside H:\\DualAI-Workspace.',
      source: 'plugin',
      pluginName: 'dual-ai-dev',
      skillFilePath: 'C:/Users/demo/.gemini/config/plugins/dual-ai-dev/skills/dual-ai-workflow/SKILL.md',
      skillDir: 'C:/Users/demo/.gemini/config/plugins/dual-ai-dev/skills/dual-ai-workflow',
    },
    {
      id: 'plugin:literature-curator/literature-curator',
      name: 'literature-curator',
      description: 'Zero-Zotero academic search, citation snowballing, bilingual notes, and local OA PDF library.',
      source: 'plugin',
      pluginName: 'literature-curator',
      skillFilePath: 'C:/Users/demo/.gemini/config/plugins/literature-curator/skills/literature-curator/SKILL.md',
      skillDir: 'C:/Users/demo/.gemini/config/plugins/literature-curator/skills/literature-curator',
    },
    {
      id: 'global:code-style-guard',
      name: 'code-style-guard',
      description: 'Enforce personal TypeScript strict typing and clean error handling conventions.',
      source: 'global',
      skillFilePath: 'C:/Users/demo/.gemini/config/skills/code-style-guard/SKILL.md',
      skillDir: 'C:/Users/demo/.gemini/config/skills/code-style-guard',
    },
    {
      id: 'builtin:mcp-app-development',
      name: 'mcp-app-development',
      description: 'Build, package, and debug interactive MCP Apps for Antigravity side panes and inline cards.',
      source: 'builtin',
      skillFilePath: 'C:/Users/demo/.gemini/antigravity/builtin/skills/mcp-app-development/SKILL.md',
      skillDir: 'C:/Users/demo/.gemini/antigravity/builtin/skills/mcp-app-development',
    },
  ];

  let prefs: UserPreferences = {
    pinnedIds: ['plugin:dual-ai-dev/dual-ai-workflow'],
    recentIds: ['plugin:literature-curator/literature-curator'],
    defaultFilter: 'all',
  };
  let previewContextText = '';
  let previewLastMessage = '';
  let resultHandler: ((result: ListSkillsResult) => void) | null = null;
  let previewHandler: ((info: { contextText: string; lastSentMessage: string }) => void) | null = null;

  function makeListResult(): ListSkillsResult {
    const pinnedSet = new Set(prefs.pinnedIds);
    return {
      skills: sampleSkills,
      preferences: { ...prefs, pinnedIds: [...prefs.pinnedIds], recentIds: [...prefs.recentIds] },
      counts: {
        total: sampleSkills.length,
        workspace: sampleSkills.filter(s => s.source === 'workspace').length,
        global: sampleSkills.filter(s => s.source === 'global').length,
        plugin: sampleSkills.filter(s => s.source === 'plugin').length,
        builtin: sampleSkills.filter(s => s.source === 'builtin').length,
        pinned: sampleSkills.filter(s => pinnedSet.has(s.id)).length,
      },
      workspacePath: 'H:/DualAI-Workspace/projects/agy-skill-selector',
      warnings: [],
      scannedAt: new Date().toISOString(),
    };
  }

  return {
    onToolInput() {
      // no-op in preview mode
    },
    onToolResult(handler) {
      resultHandler = handler;
    },
    onToolError() {
      // no-op in preview mode
    },
    onToolCancelled() {
      // no-op in preview mode
    },
    onPreviewUpdate(handler) {
      previewHandler = handler;
    },
    async connect(): Promise<HostCapabilitiesSummary> {
      setTimeout(() => {
        resultHandler?.(makeListResult());
      }, 10);
      return {
        serverTools: true,
        updateModelContext: true,
        message: true,
        isPreviewMode: true,
      };
    },
    async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
      if (name === 'app_list_skills') {
        return makeListResult() as T;
      }
      if (name === 'app_get_skill_detail') {
        const found = sampleSkills.find(s => s.id === args.id);
        if (!found) throw new Error('Skill ID was not found in preview registry');
        const body = `# ${found.name}\n\n${found.description}\n\n## Steps\n1. Inspect target files.\n2. Follow the documented procedure.\n3. Verify results cleanly.`;
        const detail: SkillDetailResult = {
          skill: found,
          excerpt: body,
          bodyLength: body.length,
          truncated: false,
        };
        return detail as T;
      }
      if (name === 'app_save_preferences') {
        if (Array.isArray(args.pinnedIds)) prefs.pinnedIds = args.pinnedIds.map(String);
        if (args.pinDelta && typeof args.pinDelta === 'object') {
          const delta = args.pinDelta as { id?: string; action?: 'pin' | 'unpin' };
          if (typeof delta.id === 'string') {
            prefs.pinnedIds = delta.action === 'pin'
              ? [delta.id, ...prefs.pinnedIds.filter(x => x !== delta.id)]
              : prefs.pinnedIds.filter(x => x !== delta.id);
          }
        }
        if (Array.isArray(args.recentIds)) prefs.recentIds = args.recentIds.map(String);
        if (typeof args.defaultFilter === 'string') prefs.defaultFilter = args.defaultFilter as FilterKey;
        prefs.revision = (prefs.revision ?? 0) + 1;
        const res: PreferencesResult = {
          preferences: { ...prefs, pinnedIds: [...prefs.pinnedIds], recentIds: [...prefs.recentIds] },
        };
        return res as T;
      }
      if (name === 'app_build_context') {
        const ids = Array.isArray(args.selectedIds) ? args.selectedIds.map(String) : [];
        const selected = ids.map(id => sampleSkills.find(s => s.id === id)).filter((s): s is SkillItem => Boolean(s));
        const missingIds = ids.filter(id => !sampleSkills.some(s => s.id === id));
        const selectedIds = selected.map(s => s.id);
        prefs.recentIds = [...selectedIds, ...prefs.recentIds.filter(id => !selectedIds.includes(id))].slice(0, 30);
        const contextText = selected.length
          ? [
              'Activate the selected skills. Read each SKILL.md and follow its instructions for this request.',
              ...selected.map(s => `- ${s.name} (${s.skillFilePath}) — ${s.description}`),
            ].join('\n')
          : '';
        const quickSendPrompt = selected.length
          ? `Activate and apply the selected skills: ${selected.map(s => s.name).join(', ')}.`
          : '';
        const res: BuildContextResult = {
          selectedIds,
          missingIds,
          contextText,
          quickSendPrompt,
          preferences: { ...prefs, pinnedIds: [...prefs.pinnedIds], recentIds: [...prefs.recentIds] },
        };
        return res as T;
      }
      throw new Error(`Unsupported preview tool: ${name}`);
    },
    async updateModelContext(text: string): Promise<void> {
      previewContextText = text;
      previewHandler?.({ contextText: previewContextText, lastSentMessage: previewLastMessage });
    },
    async sendMessage(text: string): Promise<void> {
      previewLastMessage = text;
      previewHandler?.({ contextText: previewContextText, lastSentMessage: previewLastMessage });
    },
  };
}

export function createHostBridge(): PickerHostBridge {
  const isStandaloneBrowser = typeof window !== 'undefined' && window.self === window.top;
  return isStandaloneBrowser ? createPreviewBridge() : createMcpAppBridge();
}
