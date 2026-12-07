import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { UserPreferences } from '../shared/types.js';
import { skillSources } from './skillScanner.js';

export const MAX_PINNED_IDS = 100;
export const MAX_RECENT_IDS = 30;

const idList = z.array(z.string().min(1));
const preferencesSchema = z.object({
  pinnedIds: idList,
  recentIds: idList,
  defaultFilter: z.enum(['all', 'pinned', ...skillSources]),
});
export const preferencesPatchSchema = preferencesSchema.partial();

function normalizePreferences(preferences: UserPreferences): UserPreferences {
  return {
    pinnedIds: [...new Set(preferences.pinnedIds)].slice(0, MAX_PINNED_IDS),
    recentIds: [...new Set(preferences.recentIds)].slice(0, MAX_RECENT_IDS),
    defaultFilter: preferences.defaultFilter,
  };
}

export class PreferencesStore {
  private readonly filename: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.filename = path.resolve(dataDir, 'preferences.json');
  }

  async load(): Promise<UserPreferences> {
    const defaults: UserPreferences = { pinnedIds: [], recentIds: [], defaultFilter: 'all' };
    try {
      const parsed = preferencesSchema.safeParse(JSON.parse(await readFile(this.filename, 'utf8')));
      return parsed.success ? normalizePreferences(parsed.data) : defaults;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') return defaults;
      throw error;
    }
  }

  save(patch: Partial<UserPreferences>): Promise<UserPreferences> {
    return this.update(current => {
      const { pinnedIds, recentIds, defaultFilter } = preferencesPatchSchema.parse(patch);
      return {
        pinnedIds: pinnedIds ?? current.pinnedIds,
        recentIds: recentIds ?? current.recentIds,
        defaultFilter: defaultFilter ?? current.defaultFilter,
      };
    });
  }

  recordRecent(ids: string[]): Promise<UserPreferences> {
    if (!ids.length) return this.load();
    return this.update(current => ({ ...current, recentIds: [...ids, ...current.recentIds] }));
  }

  private update(transform: (current: UserPreferences) => UserPreferences): Promise<UserPreferences> {
    const write = this.pending.then(async () => {
      const preferences = normalizePreferences(preferencesSchema.parse(transform(await this.load())));
      const directory = path.dirname(this.filename);
      await mkdir(directory, { recursive: true });
      const temporary = path.join(directory, `.preferences-${randomUUID()}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(preferences, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await rename(temporary, this.filename);
      } finally {
        await rm(temporary, { force: true });
      }
      return preferences;
    });
    this.pending = write.then(() => undefined, () => undefined);
    return write;
  }
}
