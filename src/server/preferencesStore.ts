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

const idList = z.array(z.string().min(1));
const pinDeltaSchema = z.object({
  id: z.string().min(1),
  action: z.enum(['pin', 'unpin']),
});
const preferencesSchema = z.object({
  pinnedIds: idList,
  recentIds: idList,
  defaultFilter: z.enum(['all', 'pinned', ...skillSources]),
  revision: z.number().int().nonnegative().optional(),
});
export const preferencesPatchSchema = preferencesSchema.omit({ revision: true }).partial().extend({
  pinDelta: pinDeltaSchema.optional(),
});

interface LockPayload {
  pid: number;
  token: string;
  createdAt: number;
}

function normalizePreferences(preferences: UserPreferences): UserPreferences {
  const normalized: UserPreferences = {
    pinnedIds: [...new Set(preferences.pinnedIds)].slice(0, MAX_PINNED_IDS),
    recentIds: [...new Set(preferences.recentIds)].slice(0, MAX_RECENT_IDS),
    defaultFilter: preferences.defaultFilter,
  };
  if (typeof preferences.revision === 'number') {
    normalized.revision = preferences.revision;
  }
  return normalized;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // EPERM means the process exists but belongs to another user/privilege level
    return code === 'EPERM';
  }
}

function parseLockPayload(raw: string): LockPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<LockPayload>;
    if (typeof parsed.pid === 'number' && typeof parsed.token === 'string' && typeof parsed.createdAt === 'number') {
      return { pid: parsed.pid, token: parsed.token, createdAt: parsed.createdAt };
    }
    return null;
  } catch {
    return null;
  }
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

  save(patch: Partial<UserPreferences> & { pinDelta?: { id: string; action: 'pin' | 'unpin' } }): Promise<UserPreferences> {
    return this.update(current => {
      const { pinnedIds, recentIds, defaultFilter, pinDelta } = preferencesPatchSchema.parse(patch);
      let nextPinned = pinnedIds ?? current.pinnedIds;
      if (pinDelta) {
        nextPinned = pinDelta.action === 'pin'
          ? [pinDelta.id, ...nextPinned.filter(id => id !== pinDelta.id)]
          : nextPinned.filter(id => id !== pinDelta.id);
      }
      return {
        pinnedIds: nextPinned,
        recentIds: recentIds ?? current.recentIds,
        defaultFilter: defaultFilter ?? current.defaultFilter,
        revision: (current.revision ?? 0) + 1,
      };
    });
  }

  recordRecent(ids: string[]): Promise<UserPreferences> {
    if (!ids.length) return this.load();
    return this.update(current => ({
      ...current,
      recentIds: [...ids, ...current.recentIds],
      revision: (current.revision ?? 0) + 1,
    }));
  }

  /**
   * STATE-01: Safe dead-owner lock reaper. Never evicts a lock whose owner PID is still alive;
   * only reaps locks whose PID is confirmed dead (ESRCH) or corrupt, using atomic rename-to-reap.
   */
  private async tryReapDeadLock(): Promise<boolean> {
    let raw: string;
    let info: Awaited<ReturnType<typeof stat>>;
    try {
      info = await stat(this.lockFilename);
      raw = await readFile(this.lockFilename, 'utf8');
    } catch {
      return true; // Lock already vanished
    }

    const payload = parseLockPayload(raw);
    const ageMs = Date.now() - info.mtimeMs;
    const ownerDead = payload ? !isPidAlive(payload.pid) : ageMs > 1_000;

    if (!ownerDead) {
      return false;
    }

    const reapPath = `${this.lockFilename}.reap-${randomUUID()}`;
    try {
      const currentRaw = await readFile(this.lockFilename, 'utf8');
      if (currentRaw !== raw) return false;
      await rename(this.lockFilename, reapPath);
      await rm(reapPath, { force: true });
      return true;
    } catch {
      await rm(reapPath, { force: true }).catch(() => undefined);
      return false;
    }
  }

  private async verifyLockOwnership(expectedToken: string): Promise<boolean> {
    try {
      const current = parseLockPayload(await readFile(this.lockFilename, 'utf8'));
      return current?.token === expectedToken;
    } catch {
      return false;
    }
  }

  private async acquireFileLock(): Promise<{ token: string; release: () => Promise<void> }> {
    const directory = path.dirname(this.filename);
    await mkdir(directory, { recursive: true });
    const token = `${process.pid}:${Date.now()}:${randomUUID()}`;
    const payload: LockPayload = { pid: process.pid, token, createdAt: Date.now() };
    const serialized = JSON.stringify(payload);
    const deadline = Date.now() + LOCK_TIMEOUT_MS;

    while (true) {
      try {
        const handle = await open(this.lockFilename, 'wx', 0o600);
        try {
          await handle.writeFile(serialized, 'utf8');
        } finally {
          await handle.close();
        }
        return {
          token,
          release: async () => {
            try {
              if (await this.verifyLockOwnership(token)) {
                await rm(this.lockFilename, { force: true });
              }
            } catch {
              // Best-effort unlock
            }
          },
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw error;
        }
        if (await this.tryReapDeadLock()) {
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
      const { token, release } = await this.acquireFileLock();
      const directory = path.dirname(this.filename);
      const temporary = path.join(directory, `.preferences-${randomUUID()}.tmp`);
      try {
        const preferences = normalizePreferences(preferencesSchema.parse(transform(await this.load())));
        await writeFile(temporary, JSON.stringify(preferences, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        if (!(await this.verifyLockOwnership(token))) {
          throw new Error('Lost preferences lock ownership before commit');
        }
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
