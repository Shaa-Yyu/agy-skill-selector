import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { UserPreferences } from '../shared/types.js';
import { skillSources } from './skillScanner.js';

export const MAX_PINNED_IDS = 100;
export const MAX_RECENT_IDS = 30;

const LOCK_RETRY_MS = 15;
const LOCK_TIMEOUT_MS = 5_000;
const STALE_LOCK_MS = 10_000;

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

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export class PreferencesStore {
  private readonly filename: string;
  private readonly lockFilename: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.filename = path.resolve(dataDir, 'preferences.json');
    this.lockFilename = path.resolve(dataDir, '.preferences.lock');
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

  private async acquireFileLock(): Promise<() => Promise<void>> {
    const directory = path.dirname(this.filename);
    await mkdir(directory, { recursive: true });
    const token = `${process.pid}:${Date.now()}:${randomUUID()}`;
    const deadline = Date.now() + LOCK_TIMEOUT_MS;

    while (true) {
      try {
        const handle = await open(this.lockFilename, 'wx', 0o600);
        try {
          await handle.writeFile(token, 'utf8');
        } finally {
          await handle.close();
        }
        return async () => {
          try {
            const current = await readFile(this.lockFilename, 'utf8').catch(() => '');
            if (current === token) {
              await rm(this.lockFilename, { force: true });
            }
          } catch {
            // Best-effort unlock
          }
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
        // Check if existing lock is stale
        try {
          const info = await stat(this.lockFilename);
          if (Date.now() - info.mtimeMs > STALE_LOCK_MS) {
            await rm(this.lockFilename, { force: true });
            continue;
          }
        } catch {
          // Lock vanished concurrently; retry immediately
          continue;
        }
        if (Date.now() >= deadline) {
          throw new Error('Timed out acquiring preferences lock');
        }
        await sleep(LOCK_RETRY_MS + Math.floor(Math.random() * 10));
      }
    }
  }

  private async atomicReplace(temporary: string): Promise<void> {
    // On Windows, rename over an active reader can transiently hit EPERM/EBUSY
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        await rename(temporary, this.filename);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 4) {
          await sleep(10 * (attempt + 1));
          continue;
        }
        throw error;
      }
    }
  }

  private update(transform: (current: UserPreferences) => UserPreferences): Promise<UserPreferences> {
    const write = this.pending.then(async () => {
      const release = await this.acquireFileLock();
      const directory = path.dirname(this.filename);
      const temporary = path.join(directory, `.preferences-${randomUUID()}.tmp`);
      try {
        const preferences = normalizePreferences(preferencesSchema.parse(transform(await this.load())));
        await writeFile(temporary, JSON.stringify(preferences, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await this.atomicReplace(temporary);
        return preferences;
      } finally {
        await rm(temporary, { force: true }).catch(() => undefined);
        await release();
      }
    });
    this.pending = write.then(() => undefined, () => undefined);
    return write;
  }
}
