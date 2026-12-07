import { constants as fsConstants } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat, open, opendir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillItem, SkillSource } from '../shared/types.js';
import { MAX_FRONTMATTER_CHARS, parseFrontmatter } from './frontmatterParser.js';

export const skillSources = ['workspace', 'global', 'plugin', 'builtin'] as const;
const workspaceFolders = ['.agents', '.agent', '_agents', '_agent'];

export const MAX_METADATA_READ_BYTES = 64 * 1024;
export const MAX_DETAIL_READ_BYTES = 128 * 1024;
export const MAX_SKILLS_PER_SCAN = 500;
export const MAX_CANDIDATES_PER_SCAN = 2_000;
export const MAX_TOTAL_READ_BYTES = 8 * 1024 * 1024;

export interface ScanOptions {
  workspacePath?: string;
  /** Upper boundary root when walking upward toward .git (SEC-02). */
  authorizedWorkspaceRoot?: string;
  /** Additional authorized workspace directories (e.g. MCP roots & Antigravity registered projects). */
  extraWorkspacePaths?: string[];
  homeDir?: string;
  includeShadowed?: boolean;
  /** Maximum number of skills returned per scan (defaults to MAX_SKILLS_PER_SCAN). */
  maxSkills?: number;
  /** Maximum number of candidate folders visited per scan (defaults to MAX_CANDIDATES_PER_SCAN). */
  maxCandidates?: number;
  /** Maximum total bytes read across all candidates in a single scan (defaults to MAX_TOTAL_READ_BYTES). */
  maxTotalReadBytes?: number;
}

export interface DiscoveredProject {
  path: string;
  name: string;
}

const MAX_PROJECT_FILES = 100;
const MAX_PROJECT_FILE_BYTES = 64 * 1024;

/**
 * Discovers workspace folder paths registered in Antigravity's ~/.gemini/config/projects/*.json.
 */
export async function discoverAntigravityProjects(homeDir = homedir()): Promise<DiscoveredProject[]> {
  let home: string;
  try {
    home = await realpath(homeDir);
  } catch {
    return [];
  }
  const projectsDir = path.join(home, '.gemini', 'config', 'projects');
  let canonicalProjectsDir: string;
  try {
    canonicalProjectsDir = await realpath(projectsDir);
    if (!isInside(home, canonicalProjectsDir) || !(await stat(canonicalProjectsDir)).isDirectory()) {
      return [];
    }
  } catch {
    return [];
  }

  const discovered: DiscoveredProject[] = [];
  const seen = new Set<string>();
  let dir: Awaited<ReturnType<typeof opendir>> | undefined;
  let scannedFiles = 0;

  try {
    dir = await opendir(canonicalProjectsDir);
    for await (const entry of dir) {
      if (scannedFiles >= MAX_PROJECT_FILES) break;
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      scannedFiles++;

      const filePath = path.join(canonicalProjectsDir, entry.name);
      try {
        const meta = await lstat(filePath);
        if (meta.isSymbolicLink() || !meta.isFile() || meta.size > MAX_PROJECT_FILE_BYTES) continue;
        const parsed = JSON.parse(await readFile(filePath, 'utf8')) as {
          projectResources?: { resources?: Array<{ folderUri?: unknown }> };
        };
        const resources = parsed?.projectResources?.resources;
        if (!Array.isArray(resources)) continue;

        for (const res of resources) {
          if (typeof res?.folderUri !== 'string' || !res.folderUri.startsWith('file://')) continue;
          try {
            const fsPath = fileURLToPath(res.folderUri);
            const canonicalFolder = await realpath(fsPath);
            if (!(await stat(canonicalFolder)).isDirectory()) continue;
            const key = process.platform === 'win32' ? canonicalFolder.toLowerCase() : canonicalFolder;
            if (seen.has(key)) continue;
            seen.add(key);
            discovered.push({ path: canonicalFolder, name: path.basename(canonicalFolder) || canonicalFolder });
          } catch {
            // Skip missing or inaccessible project folder
          }
        }
      } catch {
        // Ignore malformed project JSON
      }
    }
  } catch {
    return [];
  } finally {
    await dir?.close().catch(() => undefined);
  }

  return discovered.sort((a, b) => a.name.localeCompare(b.name));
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

interface SegmentIdentity {
  segmentPath: string;
  dev: number;
  ino: number;
  isDir: boolean;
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

/**
 * Verifies every path segment from a canonical trusted root down to a canonical file
 * using lstat (rejecting any symbolic link or junction along the chain) and captures
 * each segment's (dev, ino) identity so invariance can be re-checked after open().
 */
async function snapshotTrustedChain(
  trustedRoot: string,
  canonicalFile: string,
): Promise<SegmentIdentity[] | null> {
  if (!isInside(trustedRoot, canonicalFile)) return null;
  const rootMeta = await lstat(trustedRoot);
  if (rootMeta.isSymbolicLink() || !rootMeta.isDirectory()) return null;

  const chain: SegmentIdentity[] = [{
    segmentPath: trustedRoot,
    dev: rootMeta.dev,
    ino: rootMeta.ino,
    isDir: true,
  }];

  const relSegments = path.relative(trustedRoot, canonicalFile).split(path.sep).filter(Boolean);
  let cursor = trustedRoot;
  for (let i = 0; i < relSegments.length; i++) {
    cursor = path.join(cursor, relSegments[i]);
    const meta = await lstat(cursor);
    if (meta.isSymbolicLink()) return null;
    const isLast = i === relSegments.length - 1;
    if (isLast ? !meta.isFile() : !meta.isDirectory()) return null;
    chain.push({
      segmentPath: cursor,
      dev: meta.dev,
      ino: meta.ino,
      isDir: !isLast,
    });
  }
  return chain;
}

async function verifyChainUnchanged(chain: readonly SegmentIdentity[]): Promise<boolean> {
  for (const item of chain) {
    const meta = await lstat(item.segmentPath);
    if (meta.isSymbolicLink()) return false;
    if (item.isDir ? !meta.isDirectory() : !meta.isFile()) return false;
    if (meta.dev !== item.dev || meta.ino !== item.ino) return false;
  }
  return true;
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
 * Safely opens and reads a SKILL.md file while:
 * 1. Requiring every intermediate directory segment from the trusted root to the file to be
 *    a non-symlink directory with verified (dev, ino) before open;
 * 2. Opening with O_NOFOLLOW (where supported) and checking handle.stat() matches the
 *    verified file identity (dev, ino);
 * 3. Re-verifying the entire root-to-file directory chain (dev, ino) AFTER open to reject
 *    concurrent intermediate directory swaps.
 */
export async function safeReadVerifiedSkillFile(
  candidatePath: string,
  allowedRoots: readonly string[],
  maxBytes: number,
  hooks?: { afterPreVerifyBeforeOpen?: () => Promise<void> },
): Promise<{
  canonicalPath: string;
  text: string;
  bytesRead: number;
  fileSize: number;
  truncatedBytes: boolean;
} | null> {
  const resolved = await realpath(candidatePath);
  if (path.basename(resolved).toUpperCase() !== 'SKILL.MD') return null;

  const matchedRoot = allowedRoots.find(root => isInside(root, resolved));
  if (!matchedRoot) return null;

  const chainBefore = await snapshotTrustedChain(matchedRoot, resolved);
  if (!chainBefore) return null;
  const expectedFile = chainBefore[chainBefore.length - 1];

  if (hooks?.afterPreVerifyBeforeOpen) {
    await hooks.afterPreVerifyBeforeOpen();
  }

  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(resolved, openFlags);
    const handleStat = await handle.stat();
    if (!handleStat.isFile()) return null;

    // Bind opened FileHandle identity strictly to the pre-verified chain leaf
    if (handleStat.dev !== expectedFile.dev || handleStat.ino !== expectedFile.ino) {
      return null;
    }

    // Re-verify every segment in the root-to-file chain after open so any swap is rejected
    if (!(await verifyChainUnchanged(chainBefore))) {
      return null;
    }

    // Also confirm the original candidate path still resolves to the exact verified file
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
    if (code === 'ELOOP' || code === 'EISDIR' || code === 'ENOENT') return null;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function workspaceBases(workspacePath: string, boundaryRoot?: string): Promise<string[]> {
  const bases = [workspacePath];
  let directory = workspacePath;
  while (true) {
    try {
      const marker = await lstat(path.join(directory, '.git'));
      if (marker.isDirectory() || marker.isFile()) return bases;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    // SEC-02: Never walk above the authorized workspace root
    if (boundaryRoot && !isInside(boundaryRoot, directory)) {
      return bases;
    }
    const parent = path.dirname(directory);
    if (parent === directory) return [workspacePath];
    if (boundaryRoot && !isSameOrInside(boundaryRoot, parent)) {
      return bases;
    }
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
  const bodyLength = read.truncatedBytes
    ? Math.max(body.length, read.fileSize - (read.text.length - body.length))
    : body.length;
  return { excerpt, bodyLength, truncated };
}

export async function scanSkills(options: ScanOptions = {}): Promise<ScanResult> {
  const warnings: string[] = [];
  const roots: SkillRoot[] = [];
  const maxSkills = Math.max(1, options.maxSkills ?? MAX_SKILLS_PER_SCAN);
  const maxCandidates = Math.max(1, options.maxCandidates ?? MAX_CANDIDATES_PER_SCAN);
  const maxTotalReadBytes = Math.max(1, options.maxTotalReadBytes ?? MAX_TOTAL_READ_BYTES);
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

  let remainingDirBudget = maxCandidates;
  let dirBudgetExceeded = false;

  async function listDirectoriesBounded(directory: string): Promise<string[]> {
    if (remainingDirBudget <= 0) {
      dirBudgetExceeded = true;
      return [];
    }
    const collected: string[] = [];
    let dir: Awaited<ReturnType<typeof opendir>> | undefined;
    try {
      dir = await opendir(directory);
      for await (const entry of dir) {
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          if (remainingDirBudget <= 0) {
            dirBudgetExceeded = true;
            break;
          }
          remainingDirBudget--;
          collected.push(entry.name);
        }
      }
      return collected.sort();
    } catch (error) {
      ignoreMissing(directory, error);
      return collected.sort();
    } finally {
      await dir?.close().catch(() => undefined);
    }
  }

  let workspacePath: string | null = null;
  let authorizedRoot: string | undefined;
  let authorizedRootFailed = false;
  if (options.authorizedWorkspaceRoot) {
    try {
      authorizedRoot = await realpath(path.resolve(options.authorizedWorkspaceRoot));
    } catch {
      authorizedRootFailed = true;
      warnings.push(`Could not resolve authorized workspace root: ${options.authorizedWorkspaceRoot}`);
    }
  }
  if (options.workspacePath && !authorizedRootFailed) {
    try {
      const resolved = await realpath(path.resolve(options.workspacePath));
      if (!(await stat(resolved)).isDirectory()) {
        warnings.push(`Workspace is not a directory: ${options.workspacePath}`);
      } else if (authorizedRoot && !isSameOrInside(authorizedRoot, resolved)) {
        warnings.push(`Workspace escaped authorized root: ${options.workspacePath}`);
      } else {
        workspacePath = resolved;
      }
    } catch {
      warnings.push(`Could not open workspace: ${options.workspacePath}`);
    }
  }
  if (workspacePath) {
    let bases = [workspacePath];
    try {
      bases = await workspaceBases(workspacePath, authorizedRoot);
    } catch (error) {
      ignoreMissing(workspacePath, error);
    }
    for (const base of bases) {
      for (const folder of workspaceFolders) {
        await addRoot(path.join(base, folder, 'skills'), base, 'workspace');
      }
    }
  }

  // Also scan additional authorized workspaces (e.g., MCP roots & registered Antigravity projects)
  if (options.extraWorkspacePaths?.length) {
    const primaryKey = workspacePath
      ? (process.platform === 'win32' ? workspacePath.toLowerCase() : workspacePath)
      : null;
    const seenExtra = new Set<string>(primaryKey ? [primaryKey] : []);
    for (const extraPath of options.extraWorkspacePaths) {
      try {
        const resolved = await realpath(path.resolve(extraPath));
        if (!(await stat(resolved)).isDirectory()) continue;
        const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (seenExtra.has(key)) continue;
        seenExtra.add(key);
        for (const folder of workspaceFolders) {
          await addRoot(path.join(resolved, folder, 'skills'), resolved, 'workspace');
        }
      } catch {
        // Skip inaccessible extra workspace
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
      for (const name of await listDirectoriesBounded(plugins)) {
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
  let visitedCandidates = 0;
  let totalReadBytes = 0;
  let capped = false;

  for (const root of roots) {
    if (capped) break;
    for (const folder of await listDirectoriesBounded(root.directory)) {
      if (skills.length >= maxSkills) {
        capped = true;
        warnings.push(`Skill scan capped at ${maxSkills} skills.`);
        break;
      }
      if (visitedCandidates >= maxCandidates) {
        capped = true;
        warnings.push(`Skill scan candidate budget reached (${maxCandidates} entries).`);
        break;
      }
      if (totalReadBytes >= maxTotalReadBytes) {
        capped = true;
        warnings.push(`Skill scan read budget reached (${maxTotalReadBytes} bytes).`);
        break;
      }
      visitedCandidates++;

      const candidate = path.join(root.directory, folder, 'SKILL.md');
      try {
        const remainingBytes = Math.min(MAX_METADATA_READ_BYTES, maxTotalReadBytes - totalReadBytes);
        const verified = await safeReadVerifiedSkillFile(candidate, trustedRoots, remainingBytes);
        if (!verified) {
          warnings.push(`Skipped skill outside its discovery locations: ${candidate}`);
          continue;
        }
        totalReadBytes += verified.bytesRead;
        if (verified.truncatedBytes && totalReadBytes >= maxTotalReadBytes) {
          capped = true;
          warnings.push(`Skill scan read budget reached (${maxTotalReadBytes} bytes).`);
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
  if (dirBudgetExceeded && !warnings.some(w => w.includes('candidate budget'))) {
    warnings.push(`Skill scan candidate budget reached (${maxCandidates} entries).`);
  }
  return { skills, workspacePath, warnings, scannedAt: new Date().toISOString(), trustedRoots };
}
