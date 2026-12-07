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

export async function buildPluginBundle(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const outDir = path.resolve(options.outDir ?? path.join(repoRoot, 'dist-plugin'));
  const pluginSrcDir = path.join(repoRoot, 'plugin');
  const compiledServerEntry = path.join(repoRoot, 'dist', 'server', 'server', 'index.js');
  const distAppHtml = path.join(repoRoot, 'dist', 'app', 'index.html');

  if (!fs.existsSync(compiledServerEntry)) {
    throw new Error(`Missing compiled server entry: ${compiledServerEntry}. Run npm run build:server first.`);
  }
  if (!fs.existsSync(distAppHtml)) {
    throw new Error(`Missing built single-file app: ${distAppHtml}. Run npm run build:app first.`);
  }

  // Verify app HTML is a regular file inside repoRoot (no symlink escape)
  const appStat = fs.lstatSync(distAppHtml);
  if (appStat.isSymbolicLink() || !appStat.isFile()) {
    throw new Error(`Built app HTML must be a regular file (not symlink): ${distAppHtml}`);
  }
  const canonicalRepo = fs.realpathSync(repoRoot);
  if (!isSameOrInside(canonicalRepo, fs.realpathSync(distAppHtml))) {
    throw new Error(`Built app HTML resolves outside repository root: ${distAppHtml}`);
  }

  const parentDir = path.dirname(outDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `.dist-plugin-staging-${randomUUID()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });

    // 1. Copy plugin metadata, assets, skills, mcp_config template (strictly rejecting symlinks)
    copyTreeNoSymlinks(pluginSrcDir, stagingDir, pluginSrcDir);

    // 2. Bundle compiled server + all runtime dependencies (@modelcontextprotocol/sdk, zod, etc.)
    // into a single self-contained ESM file so dist-plugin works in any isolated directory without npm install.
    const bundledServerOut = path.join(stagingDir, 'server', 'server', 'index.js');
    fs.mkdirSync(path.dirname(bundledServerOut), { recursive: true });
    await esbuild({
      entryPoints: [compiledServerEntry],
      outfile: bundledServerOut,
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      sourcemap: false,
      minify: false,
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
