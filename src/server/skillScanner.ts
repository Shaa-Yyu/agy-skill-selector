import { constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { SkillItem, SkillSource } from '../shared/types.js';
import { MAX_FRONTMATTER_CHARS, parseFrontmatter } from './frontmatterParser.js';

export const skillSources = ['workspace', 'global', 'plugin', 'builtin'] as const;
const workspaceFolders = ['.agents', '.agent', '_agents', '_agent'];

export const MAX_METADATA_READ_BYTES = 64 * 1024;
export const MAX_DETAIL_READ_BYTES = 128 * 1024;
export const MAX_SKILLS_PER_SCAN = 500;

export interface ScanOptions {
  workspacePath?: string;
  homeDir?: string;
  includeShadowed?: boolean;
  /** Maximum number of skills returned per scan (defaults to MAX_SKILLS_PER_SCAN). */
  maxSkills?: number;
}

export interface ScannedSkill {
  skill: SkillItem;
  /** Truncated body preview if read during metadata scan (may be partial for large files). */
  body: string;
}

export interface ScanResult {
  skills: ScannedSkill[];
  workspacePath: string | null;
  warnings: string[];
  scannedAt: string;
  /** Canonical trusted root directories discovered during this scan. */
  trustedRoots: string[];
}

export interface SkillExcerptResult {
  excerpt: string;
  bodyLength: number;
  truncated: boolean;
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

export function isSameOrInside(parent: string, child: string): boolean {
  const normalizedParent = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const normalizedChild = process.platform === 'win32' ? child.toLowerCase() : child;
  const relative = path.relative(normalizedParent, normalizedChild);
  return relative === '' || (
    relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  );
}

function isInside(parent: string, child: string): boolean {
  const normalizedParent = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const normalizedChild = process.platform === 'win32' ? child.toLowerCase() : child;
  const relative = path.relative(normalizedParent, normalizedChild);
  return relative !== '' && relative !== '..'
    && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function normalizeName(name: string): string {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

async function readBoundedTextFromHandle(
  handle: Awaited<ReturnType<typeof open>>,
  maxBytes: number,
): Promise<{ text: string; bytesRead: number; fileSize: number }> {
  const fileStat = await handle.stat();
  if (!fileStat.isFile()) {
    throw Object.assign(new Error('Target is not a regular file'), { code: 'EISDIR' });
  }
  const toRead = Math.min(fileStat.size, maxBytes);
  if (toRead === 0) {
    return { text: '', bytesRead: 0, fileSize: fileStat.size };
  }
  const buffer = Buffer.allocUnsafe(toRead);
  let offset = 0;
  while (offset < toRead) {
    const { bytesRead } = await handle.read(buffer, offset, toRead - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  return {
    text: buffer.subarray(0, offset).toString('utf8'),
    bytesRead: offset,
    fileSize: fileStat.size,
  };
}

/**
 * Safely opens and reads a SKILL.md file while binding path containment,
 * symlink/junction verification, and file identity (dev/ino) to the opened FileHandle
 * to prevent TOCTOU directory-swap escapes.
 */
async function safeReadVerifiedSkillFile(
  candidatePath: string,
  allowedRoots: readonly string[],
  maxBytes: number,
): Promise<{
  canonicalPath: string;
  text: string;
  bytesRead: number;
  fileSize: number;
  truncatedBytes: boolean;
} | null> {
  // 1. Canonicalize parent and target, verify target stays strictly inside allowedRoots
  const resolved = await realpath(candidatePath);
  if (path.basename(resolved).toUpperCase() !== 'SKILL.MD') return null;
  if (!allowedRoots.some(root => isInside(root, resolved))) return null;

  // Verify immediate directory and every intermediate segment within the matched root
  const matchedRoot = allowedRoots.find(root => isInside(root, resolved));
  if (!matchedRoot) return null;

  const expectedMeta = await lstat(resolved);
  if (!expectedMeta.isFile()) return null;

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(resolved, openFlags);
    const handleStat = await handle.stat();
    if (!handleStat.isFile()) return null;

    // Bind identity of the opened descriptor to the verified canonical file
    if (handleStat.dev !== expectedMeta.dev || handleStat.ino !== expectedMeta.ino) {
      return null;
    }

    // Re-verify canonical path after opening to close TOCTOU window on intermediate directories
    const rechecked = await realpath(candidatePath);
    if (rechecked !== resolved || !isInside(matchedRoot, rechecked)) {
      return null;
    }

    const { text, bytesRead, fileSize } = await readBoundedTextFromHandle(handle, maxBytes);
    return {
      canonicalPath: resolved,
      text,
      bytesRead,
      fileSize,
      truncatedBytes: fileSize > bytesRead,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ELOOP' || code === 'EISDIR') return null;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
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

export async function readSkillDetail(
  skill: SkillItem,
  trustedRoots: readonly string[],
  excerptLimit = 4_000,
): Promise<SkillExcerptResult | null> {
  const maxBytes = Math.max(MAX_DETAIL_READ_BYTES, MAX_FRONTMATTER_CHARS + excerptLimit * 4);
  const read = await safeReadVerifiedSkillFile(skill.skillFilePath, trustedRoots, maxBytes);
  if (!read) return null;

  const { body } = parseFrontmatter(read.text);
  const truncated = read.truncatedBytes || body.length > excerptLimit;
  const excerpt = body.slice(0, excerptLimit);
  // Estimate/report exact body length when file was not byte-truncated
  const bodyLength = read.truncatedBytes
    ? Math.max(body.length, read.fileSize - (read.text.length - body.length))
    : body.length;
  return { excerpt, bodyLength, truncated };
}

export async function scanSkills(options: ScanOptions = {}): Promise<ScanResult> {
  const warnings: string[] = [];
  const roots: SkillRoot[] = [];
  const maxSkills = Math.max(1, options.maxSkills ?? MAX_SKILLS_PER_SCAN);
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

  const trustedRoots = roots.map(r => r.directory);
  const skills: ScannedSkill[] = [];
  const seenPaths = new Set<string>();
  const winners = new Map<string, SkillSource>();
  const ids = new Set<string>();
  let capped = false;

  for (const root of roots) {
    if (capped) break;
    for (const folder of await listDirectories(root.directory)) {
      if (skills.length >= maxSkills) {
        capped = true;
        warnings.push(`Skill scan capped at ${maxSkills} skills.`);
        break;
      }

      const candidate = path.join(root.directory, folder, 'SKILL.md');
      try {
        const verified = await safeReadVerifiedSkillFile(candidate, trustedRoots, MAX_METADATA_READ_BYTES);
        if (!verified) {
          warnings.push(`Skipped skill outside its discovery locations: ${candidate}`);
          continue;
        }
        const file = verified.canonicalPath;
        const pathKey = process.platform === 'win32' ? file.toLowerCase() : file;
        if (seenPaths.has(pathKey)) continue;

        const { name = path.basename(path.dirname(file)), description = '', body } = parseFrontmatter(verified.text);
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
          id,
          name: name.trim(),
          description: description.replace(/\s+/g, ' ').trim(),
          source: root.source,
          skillFilePath: file,
          skillDir: path.dirname(file),
        };
        if (root.pluginName) skill.pluginName = root.pluginName;
        if (shadowedBy) Object.assign(skill, { shadowed: true, shadowedBy });
        skills.push({ skill, body });
      } catch (error) {
        ignoreMissing(candidate, error);
      }
    }
  }
  return { skills, workspacePath, warnings, scannedAt: new Date().toISOString(), trustedRoots };
}
