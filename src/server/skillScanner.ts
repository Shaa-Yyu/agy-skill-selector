import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SkillItem, SkillSource } from '../shared/types.js';
import { parseFrontmatter } from './frontmatterParser.js';

export const skillSources = ['workspace', 'global', 'plugin', 'builtin'] as const;
const workspaceFolders = ['.agents', '.agent', '_agents', '_agent'];

export interface ScanOptions {
  workspacePath?: string;
  homeDir?: string;
  includeShadowed?: boolean;
}

export interface ScannedSkill {
  skill: SkillItem;
  body: string;
}

export interface ScanResult {
  skills: ScannedSkill[];
  workspacePath: string | null;
  warnings: string[];
  scannedAt: string;
}

interface SkillRoot {
  directory: string;
  source: SkillSource;
  pluginName?: string;
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== '' && relative !== '..'
    && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function workspaceBases(workspacePath: string): Promise<string[]> {
  const bases = [workspacePath];
  let directory = workspacePath;
  while (true) {
    try {
      const marker = await lstat(path.join(directory, '.git'));
      if (marker.isDirectory() || marker.isFile()) return bases;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return [workspacePath];
    directory = parent;
    bases.push(directory);
  }
}

export async function scanSkills(options: ScanOptions = {}): Promise<ScanResult> {
  const warnings: string[] = [];
  const roots: SkillRoot[] = [];
  const ignoreMissing = (location: string, error: unknown) => {
    if (!isMissing(error)) warnings.push(`Could not scan ${location} (${(error as NodeJS.ErrnoException).code ?? 'error'}).`);
  };

  async function canonicalDirectory(directory: string, anchor: string): Promise<string | undefined> {
    try {
      const resolved = await realpath(directory);
      if (!isInside(anchor, resolved)) {
        warnings.push(`Skipped directory outside its discovery location: ${directory}`);
        return;
      }
      if ((await stat(resolved)).isDirectory()) return resolved;
    } catch (error) {
      ignoreMissing(directory, error);
    }
  }

  async function addRoot(directory: string, anchor: string, source: SkillSource, pluginName?: string) {
    const resolved = await canonicalDirectory(directory, anchor);
    if (resolved) roots.push({ directory: resolved, source, pluginName });
  }

  async function listDirectories(directory: string): Promise<string[]> {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.filter(entry => entry.isDirectory() || entry.isSymbolicLink()).map(entry => entry.name).sort();
    } catch (error) {
      ignoreMissing(directory, error);
      return [];
    }
  }

  let workspacePath: string | null = null;
  if (options.workspacePath) {
    try {
      const resolved = await realpath(path.resolve(options.workspacePath));
      if ((await stat(resolved)).isDirectory()) workspacePath = resolved;
      else warnings.push(`Workspace is not a directory: ${options.workspacePath}`);
    } catch {
      warnings.push(`Could not open workspace: ${options.workspacePath}`);
    }
  }
  if (workspacePath) {
    let bases = [workspacePath];
    try {
      bases = await workspaceBases(workspacePath);
    } catch (error) {
      ignoreMissing(workspacePath, error);
    }
    for (const base of bases) {
      for (const folder of workspaceFolders) {
        await addRoot(path.join(base, folder, 'skills'), base, 'workspace');
      }
    }
  }

  const homePath = options.homeDir ?? homedir();
  let home: string | undefined;
  try {
    home = await realpath(homePath);
  } catch (error) {
    ignoreMissing(homePath, error);
  }
  if (home) {
    const config = path.join(home, '.gemini', 'config');
    await addRoot(path.join(config, 'skills'), home, 'global');
    const plugins = await canonicalDirectory(path.join(config, 'plugins'), home);
    if (plugins) {
      for (const name of await listDirectories(plugins)) {
        const plugin = await canonicalDirectory(path.join(plugins, name), plugins);
        if (plugin) await addRoot(path.join(plugin, 'skills'), plugin, 'plugin', name);
      }
    }
    await addRoot(path.join(home, '.gemini', 'antigravity', 'builtin', 'skills'), home, 'builtin');
  }

  const skills: ScannedSkill[] = [];
  const seenPaths = new Set<string>();
  const winners = new Map<string, SkillSource>();
  const ids = new Set<string>();
  for (const root of roots) {
    for (const folder of await listDirectories(root.directory)) {
      const candidate = path.join(root.directory, folder, 'SKILL.md');
      try {
        const file = await realpath(candidate);
        if (!roots.some(allowed => isInside(allowed.directory, file)) || path.basename(file).toUpperCase() !== 'SKILL.MD') {
          warnings.push(`Skipped skill outside its discovery locations: ${candidate}`);
          continue;
        }
        const pathKey = process.platform === 'win32' ? file.toLowerCase() : file;
        if (seenPaths.has(pathKey) || !(await stat(file)).isFile()) continue;
        const { name = path.basename(path.dirname(file)), description = '', body } = parseFrontmatter(await readFile(file, 'utf8'));
        seenPaths.add(pathKey);

        const normalized = normalizeName(name);
        const shadowedBy = winners.get(normalized);
        if (shadowedBy && !options.includeShadowed) continue;
        if (!shadowedBy) winners.set(normalized, root.source);

        const prefix = root.pluginName ? `plugin:${encodeURIComponent(root.pluginName)}/` : `${root.source}:`;
        const baseId = prefix + encodeURIComponent(Buffer.from(normalized).toString('utf8'));
        const id = ids.has(baseId) ? `${baseId}#${createHash('sha256').update(pathKey).digest('hex')}` : baseId;
        ids.add(id);
        const skill: SkillItem = {
          id, name: name.trim(), description: description.replace(/\s+/g, ' ').trim(),
          source: root.source, skillFilePath: file, skillDir: path.dirname(file),
        };
        if (root.pluginName) skill.pluginName = root.pluginName;
        if (shadowedBy) Object.assign(skill, { shadowed: true, shadowedBy });
        skills.push({ skill, body });
      } catch (error) {
        ignoreMissing(candidate, error);
      }
    }
  }
  return { skills, workspacePath, warnings, scannedAt: new Date().toISOString() };
}
