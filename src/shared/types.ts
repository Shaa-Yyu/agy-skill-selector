export const APP_RESOURCE_URI = 'ui://skill-selector/app.html';
export const APP_RESOURCE_MIME = 'text/html;profile=mcp-app';

export type SkillSource = 'workspace' | 'global' | 'plugin' | 'builtin';

export type FilterKey = 'all' | 'pinned' | SkillSource;

export interface SkillItem {
  /** Stable unique identifier derived from source + normalized skill name (e.g. "plugin:dual-ai-dev/dual-ai-workflow" or normalized name). */
  id: string;
  /** Frontmatter `name` (or fallback directory name). */
  name: string;
  /** Concise single-line or folded description from YAML frontmatter. */
  description: string;
  /** Discovery source category. */
  source: SkillSource;
  /** Plugin directory/name when source === "plugin". */
  pluginName?: string;
  /** Absolute normalized path to SKILL.md. */
  skillFilePath: string;
  /** Parent directory containing SKILL.md. */
  skillDir: string;
  /** True if shadowed by a higher-priority skill with the same name. */
  shadowed?: boolean;
  /** Higher-priority source that shadowed this skill, if any. */
  shadowedBy?: SkillSource;
}

export interface UserPreferences {
  pinnedIds: string[];
  recentIds: string[];
  defaultFilter: FilterKey;
  /** Monotonic server-side revision incremented on each persisted update. */
  revision?: number;
}

export interface PinDelta {
  id: string;
  action: 'pin' | 'unpin';
}

export interface SkillCounts {
  total: number;
  workspace: number;
  global: number;
  plugin: number;
  builtin: number;
  pinned: number;
}

export interface ListSkillsResult {
  skills: SkillItem[];
  preferences: UserPreferences;
  counts: SkillCounts;
  workspacePath: string | null;
  warnings: string[];
  scannedAt: string;
}

export interface SkillDetailResult {
  skill: SkillItem;
  /** Safe truncated markdown excerpt of SKILL.md (excluding frontmatter). */
  excerpt: string;
  /** Total character length of SKILL.md body. */
  bodyLength: number;
  /** True if excerpt was truncated. */
  truncated: boolean;
}

export interface BuildContextResult {
  selectedIds: string[];
  missingIds: string[];
  /** Hybrid context text to pass to app.updateModelContext({ content: [{ type: "text", text }] }). */
  contextText: string;
  /** Suggested one-click prompt text for app.sendMessage(). */
  quickSendPrompt: string;
  /** Updated preferences (with recentIds refreshed). */
  preferences: UserPreferences;
}

export interface PreferencesResult {
  preferences: UserPreferences;
}
