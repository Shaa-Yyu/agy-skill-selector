import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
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
  expect(await store.load()).toEqual({ ...defaults, defaultFilter: 'global' });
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
  expect(await store.load()).toEqual({ ...defaults, pinnedIds: ['a'] });
  expect(await readdir(blocked)).toEqual(['preferences.json']);
});
