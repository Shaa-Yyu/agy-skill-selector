import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';

export function useTempDirectory(): () => string {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'agy-skill-picker-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });
  return () => directory;
}

export async function writeSkill(root: string, directory: string, contents: string): Promise<string> {
  const target = path.join(root, directory);
  await mkdir(target, { recursive: true });
  const file = path.join(target, 'SKILL.md');
  await writeFile(file, contents, 'utf8');
  return file;
}
