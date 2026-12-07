import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRepoRoot = path.resolve(__dirname, '..');

function isSameOrInside(parent, child) {
  const normParent = process.platform === 'win32' ? parent.toLowerCase() : parent;
  const normChild = process.platform === 'win32' ? child.toLowerCase() : child;
  const rel = path.relative(normParent, normChild);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

export function copyTreeNoSymlinks(src, dest, allowedRoot = src) {
  const canonicalRoot = fs.realpathSync(allowedRoot);

  function visit(currentSrc, currentDest) {
    const info = fs.lstatSync(currentSrc);
    if (info.isSymbolicLink()) {
      throw new Error(`Refusing to copy symbolic link or junction: ${currentSrc}`);
    }
    const resolved = fs.realpathSync(currentSrc);
    if (!isSameOrInside(canonicalRoot, resolved)) {
      throw new Error(`Refusing to copy path outside allowed root: ${currentSrc}`);
    }

    if (info.isDirectory()) {
      fs.mkdirSync(currentDest, { recursive: true });
      for (const entry of fs.readdirSync(currentSrc)) {
        visit(path.join(currentSrc, entry), path.join(currentDest, entry));
      }
    } else if (info.isFile()) {
      fs.mkdirSync(path.dirname(currentDest), { recursive: true });
      fs.copyFileSync(currentSrc, currentDest);
    } else {
      throw new Error(`Unsupported file type during copy: ${currentSrc}`);
    }
  }

  visit(src, dest);
}

function assertNoSymlinksUnderRoot(targetPath, allowedRoot) {
  const canonicalRoot = fs.realpathSync(allowedRoot);
  if (!isSameOrInside(allowedRoot, targetPath)) {
    throw new Error(`Input file lies outside allowed directory (${allowedRoot}): ${targetPath}`);
  }
  const relSegments = path.relative(allowedRoot, targetPath).split(path.sep).filter(Boolean);
  let cursor = allowedRoot;
  for (const segment of relSegments) {
    cursor = path.join(cursor, segment);
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing to bundle symbolic link or junction: ${cursor}`);
    }
  }
  const resolved = fs.realpathSync(targetPath);
  if (!isSameOrInside(canonicalRoot, resolved)) {
    throw new Error(`Input file resolves outside allowed root (${canonicalRoot}): ${targetPath}`);
  }
}

export async function buildPluginBundle(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const outDir = path.resolve(options.outDir ?? path.join(repoRoot, 'dist-plugin'));
  const pluginSrcDir = path.resolve(options.pluginSrcDir ?? path.join(repoRoot, 'plugin'));
  const serverBuildRoot = path.resolve(options.serverBuildRoot ?? path.join(repoRoot, 'dist', 'server'));
  const compiledServerEntry = path.resolve(
    options.compiledServerEntry ?? path.join(serverBuildRoot, 'server', 'index.js'),
  );
  const distAppHtml = path.resolve(options.appHtmlPath ?? path.join(repoRoot, 'dist', 'app', 'index.html'));
  const nodeModulesRoot = path.resolve(options.nodeModulesRoot ?? path.join(repoRoot, 'node_modules'));

  if (!fs.existsSync(compiledServerEntry)) {
    throw new Error(`Missing compiled server entry: ${compiledServerEntry}. Run npm run build:server first.`);
  }
  if (!fs.existsSync(distAppHtml)) {
    throw new Error(`Missing built single-file app: ${distAppHtml}. Run npm run build:app first.`);
  }

  // PKG-03: Enforce identical symlink & containment checks on build roots, server entry, and built app HTML
  if (fs.lstatSync(serverBuildRoot).isSymbolicLink()) {
    throw new Error(`Refusing symbolic link serverBuildRoot: ${serverBuildRoot}`);
  }
  assertNoSymlinksUnderRoot(compiledServerEntry, serverBuildRoot);
  const appParentDir = path.dirname(distAppHtml);
  if (fs.lstatSync(appParentDir).isSymbolicLink()) {
    throw new Error(`Refusing symbolic link app output directory: ${appParentDir}`);
  }
  const appStat = fs.lstatSync(distAppHtml);
  if (appStat.isSymbolicLink() || !appStat.isFile()) {
    throw new Error(`Built app HTML must be a regular file (not symlink): ${distAppHtml}`);
  }
  const canonicalAppRoot = fs.realpathSync(appParentDir);
  if (!isSameOrInside(canonicalAppRoot, fs.realpathSync(distAppHtml))) {
    throw new Error(`Built app HTML resolves outside its output directory: ${distAppHtml}`);
  }

  const canonicalServerRoot = fs.realpathSync(serverBuildRoot);
  const canonicalNodeModules = fs.existsSync(nodeModulesRoot) ? fs.realpathSync(nodeModulesRoot) : null;

  // PKG-03: Constrain every module loaded by esbuild to either serverBuildRoot (no symlinks) or node_modules
  const enforceInputRootsPlugin = {
    name: 'enforce-allowed-input-roots',
    setup(build) {
      build.onLoad({ filter: /.*/ }, args => {
        if (args.namespace !== 'file') return null;
        const filePath = path.resolve(args.path);
        if (isSameOrInside(serverBuildRoot, filePath)) {
          assertNoSymlinksUnderRoot(filePath, serverBuildRoot);
          return null;
        }
        const resolved = fs.realpathSync(filePath);
        if (isSameOrInside(canonicalServerRoot, resolved)) {
          assertNoSymlinksUnderRoot(filePath, serverBuildRoot);
          return null;
        }
        if (canonicalNodeModules && isSameOrInside(canonicalNodeModules, resolved)) {
          return null;
        }
        throw new Error(`Refusing to bundle file outside allowed build/dependency roots: ${filePath}`);
      });
    },
  };

  const parentDir = path.dirname(outDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `.dist-plugin-staging-${randomUUID()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });

    // 1. Copy plugin metadata, assets, skills, mcp_config template (strictly rejecting symlinks)
    copyTreeNoSymlinks(pluginSrcDir, stagingDir, pluginSrcDir);

    // 2. Bundle compiled server + runtime dependencies into a self-contained ESM file
    const bundledServerOut = path.join(stagingDir, 'server', 'server', 'index.js');
    fs.mkdirSync(path.dirname(bundledServerOut), { recursive: true });
    await esbuild({
      entryPoints: [compiledServerEntry],
      outfile: bundledServerOut,
      bundle: true,
      preserveSymlinks: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      nodePaths: [nodeModulesRoot],
      sourcemap: false,
      minify: false,
      plugins: [enforceInputRootsPlugin],
      banner: {
        js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
      },
    });

    // 3. Copy single-file built app HTML
    const targetAppDir = path.join(stagingDir, 'app');
    fs.mkdirSync(targetAppDir, { recursive: true });
    fs.copyFileSync(distAppHtml, path.join(targetAppDir, 'index.html'));

    // 4. Write runtime package.json (self-contained ESM bundle, zero external runtime dependencies needed)
    const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    const pluginPkg = {
      name: 'skill-selector-runtime',
      version: rootPkg.version,
      type: 'module',
      private: true,
    };
    fs.writeFileSync(path.join(stagingDir, 'package.json'), JSON.stringify(pluginPkg, null, 2) + '\n', 'utf8');

    // 5. Replace outDir cleanly after staging succeeds
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.renameSync(stagingDir, outDir);
    return outDir;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  try {
    return path.relative(fs.realpathSync(__filename), fs.realpathSync(process.argv[1])) === '';
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  buildPluginBundle()
    .then(outDir => {
      console.log(`Built self-contained plugin bundle at ${outDir}`);
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
