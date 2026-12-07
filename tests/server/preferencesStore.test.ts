import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { expect, it } from 'vitest';
import { MAX_PINNED_IDS, MAX_RECENT_IDS, PreferencesStore } from '../../src/server/preferencesStore.js';
import { useTempDirectory } from './fixture.js';

const temp = useTempDirectory();
const defaults = { pinnedIds: [], recentIds: [], defaultFilter: 'all' };

it('creates the data directory and atomically persists bounded, unique IDs', async () => {
  const dataDir = path.join(temp(), 'new', 'data');
  const store = new PreferencesStore(dataDir);
  expect(await store.load()).toEqual(defaults);
  const ids = Array.from({ length: MAX_PINNED_IDS + MAX_RECENT_IDS }, (_, index) => `workspace:${index}`);
  const saved = await store.save({ pinnedIds: [ids[0], ...ids], recentIds: ids, defaultFilter: 'pinned' });
  expect(saved).toEqual({
    pinnedIds: ids.slice(0, MAX_PINNED_IDS),
    recentIds: ids.slice(0, MAX_RECENT_IDS),
    defaultFilter: 'pinned',
    revision: 1,
  });
  expect(JSON.parse(await readFile(path.join(dataDir, 'preferences.json'), 'utf8'))).toEqual(saved);
  expect(await new PreferencesStore(dataDir).load()).toEqual(saved);
  expect(await readdir(dataDir)).toEqual(['preferences.json']);
});

it.each(['{bad json', 'null', '{"pinnedIds":[]}', '{"pinnedIds":[42],"recentIds":[],"defaultFilter":"all"}',
  '{"pinnedIds":[],"recentIds":[],"defaultFilter":"bogus"}'])('recovers from corrupt or invalid JSON %s', async contents => {
  const store = new PreferencesStore(temp());
  await writeFile(path.join(temp(), 'preferences.json'), contents);
  expect(await store.load()).toEqual(defaults);
  await store.save({ defaultFilter: 'global' });
  expect(await store.load()).toEqual({ ...defaults, defaultFilter: 'global', revision: 1 });
});

it('serializes concurrent partial updates and moves selected skills to the front of recents', async () => {
  const store = new PreferencesStore(temp());
  await Promise.all([
    store.save({ pinnedIds: ['workspace:a'], recentIds: ['builtin:b', 'global:c'] }),
    store.recordRecent(['global:c', 'workspace:a']),
    store.save({ defaultFilter: 'workspace' }),
  ]);
  expect(await store.load()).toEqual({
    pinnedIds: ['workspace:a'],
    recentIds: ['global:c', 'workspace:a', 'builtin:b'],
    defaultFilter: 'workspace',
    revision: 3,
  });
});

it('allows retry after filesystem and validation errors without changing saved preferences', async () => {
  const blocked = path.join(temp(), 'blocked');
  await writeFile(blocked, 'keep');
  const store = new PreferencesStore(blocked);
  await expect(store.save({ pinnedIds: ['a'] })).rejects.toThrow();
  await rename(blocked, path.join(temp(), 'preserved'));
  await mkdir(blocked);
  await store.save({ pinnedIds: ['a'] });
  await expect(store.save({ recentIds: [''] })).rejects.toThrow();
  expect(await store.load()).toEqual({ ...defaults, pinnedIds: ['a'], revision: 1 });
  expect(await readdir(blocked)).toEqual(['preferences.json']);
});

it('STATE-02: supports incremental pinDelta updates without overwriting unrelated pins', async () => {
  const store = new PreferencesStore(path.join(temp(), 'delta-pins'));
  await store.save({ pinnedIds: ['workspace:keep'] });
  const added = await store.save({ pinDelta: { id: 'workspace:new', action: 'pin' } });
  expect(added.pinnedIds).toEqual(['workspace:new', 'workspace:keep']);
  expect(added.revision).toBe(2);
  const removed = await store.save({ pinDelta: { id: 'workspace:new', action: 'unpin' } });
  expect(removed.pinnedIds).toEqual(['workspace:keep']);
  expect(removed.revision).toBe(3);
});

it('STATE-01 & TEST-01: preserves independent field updates across two concurrent OS processes built directly from source', async () => {
  const dataDir = path.join(temp(), 'multi-proc');
  const compiledStore = path.join(temp(), 'compiled-preferencesStore.mjs');
  await mkdir(dataDir, { recursive: true });

  // Build directly from current TypeScript source (no dependency on pre-built dist/)
  await esbuild({
    entryPoints: [path.resolve(process.cwd(), 'src', 'server', 'preferencesStore.ts')],
    outfile: compiledStore,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });
  const storeModuleUrl = pathToFileURL(compiledStore).href;

  function runWorker(patchJson: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const code = `
        import { PreferencesStore } from ${JSON.stringify(storeModuleUrl)};
        const store = new PreferencesStore(${JSON.stringify(dataDir)});
        const patch = JSON.parse(${JSON.stringify(patchJson)});
        for (let i = 0; i < 5; i++) {
          await store.save(patch);
        }
      `;
      const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'pipe' });
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk.toString(); });
      child.on('error', reject);
      child.on('exit', code => {
        if (code === 0) resolve();
        else reject(new Error(`Worker exited ${code}: ${stderr}`));
      });
    });
  }

  await Promise.all([
    runWorker(JSON.stringify({ pinnedIds: ['workspace:proc-a'] })),
    runWorker(JSON.stringify({ defaultFilter: 'plugin' })),
  ]);

  const final = await new PreferencesStore(dataDir).load();
  expect(final.pinnedIds).toEqual(['workspace:proc-a']);
  expect(final.defaultFilter).toBe('plugin');
});

it('STATE-01: safely reaps a dead-PID stale lock under concurrent recovery without losing updates', async () => {
  const dataDir = path.join(temp(), 'stale-lock-dir');
  await mkdir(dataDir, { recursive: true });
  // Write a lock owned by a non-existent PID
  await writeFile(
    path.join(dataDir, '.preferences.lock'),
    JSON.stringify({ pid: 999_999_999, token: 'dead-token', createdAt: Date.now() - 5_000 }),
    'utf8',
  );

  const storeA = new PreferencesStore(dataDir);
  const storeB = new PreferencesStore(dataDir);
  await Promise.all([
    storeA.save({ pinnedIds: ['workspace:recovered-a'] }),
    storeB.save({ defaultFilter: 'builtin' }),
  ]);

  const final = await new PreferencesStore(dataDir).load();
  expect(final.pinnedIds).toEqual(['workspace:recovered-a']);
  expect(final.defaultFilter).toBe('builtin');
  expect(await readdir(dataDir)).toEqual(['preferences.json']);
});
