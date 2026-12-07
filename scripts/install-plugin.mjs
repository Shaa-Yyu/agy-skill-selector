import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { copyTreeNoSymlinks } from './build-plugin.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRepoRoot = path.resolve(__dirname, '..');

const REQUIRED_BUNDLE_FILES = [
  'plugin.json',
  'mcp_config.json',
  'package.json',
  path.join('server', 'server', 'index.js'),
  path.join('app', 'index.html'),
  path.join('skills', 'skill-selector', 'SKILL.md'),
];

function validateBundleSource(srcDir) {
  if (!fs.existsSync(srcDir)) {
    throw new Error(`Plugin bundle directory not found: ${srcDir}. Run \`npm run build\` first.`);
  }
  const srcStat = fs.lstatSync(srcDir);
  if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) {
    throw new Error(`Plugin bundle source must be a regular directory: ${srcDir}`);
  }
  for (const rel of REQUIRED_BUNDLE_FILES) {
    const full = path.join(srcDir, rel);
    if (!fs.existsSync(full)) {
      throw new Error(`Incomplete plugin bundle: missing ${rel} in ${srcDir}`);
    }
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Invalid plugin bundle entry (expected regular file): ${rel}`);
    }
  }
}

function verifyStagedServer(stagingDir, nodeBin) {
  const stagedEntry = path.join(stagingDir, 'server', 'server', 'index.js');
  const entryUrl = pathToFileURL(stagedEntry).href;
  const probeScript = `
    import(${JSON.stringify(entryUrl)}).then(mod => {
      if (typeof mod.createMcpServer !== 'function' || typeof mod.getServerBanner !== 'function') {
        throw new Error('Staged server missing expected exports');
      }
      const banner = mod.getServerBanner();
      if (!banner.includes('ui://skill-selector/app.html')) {
        throw new Error('Unexpected staged server banner: ' + banner);
      }
    });
  `;
  execFileSync(nodeBin, ['--input-type=module', '-e', probeScript], {
    cwd: stagingDir,
    stdio: 'pipe',
    timeout: 15_000,
  });
}

export function installPlugin(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const srcDir = path.resolve(options.srcDir ?? path.join(repoRoot, 'dist-plugin'));
  const targetDir = path.resolve(
    options.targetDir ?? path.join(os.homedir(), '.gemini', 'config', 'plugins', 'skill-selector'),
  );
  const nodeBin = options.nodeBin ?? process.execPath;

  // 1. Validate source bundle completeness BEFORE touching any existing installation
  validateBundleSource(srcDir);

  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const suffix = randomUUID();
  const stagingDir = path.join(parentDir, `.${path.basename(targetDir)}.staging-${suffix}`);
  const backupDir = path.join(parentDir, `.${path.basename(targetDir)}.backup-${suffix}`);

  let movedOldToBackup = false;
  let movedStagingToTarget = false;

  try {
    // 2. Stage copy on same filesystem, rejecting symlinks/junctions
    copyTreeNoSymlinks(srcDir, stagingDir, srcDir);

    // 3. Validate and patch mcp_config.json inside staging directory
    const mcpConfigPath = path.join(stagingDir, 'mcp_config.json');
    const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    if (!mcpConfig?.mcpServers?.['skill-selector']) {
      throw new Error('Invalid mcp_config.json: missing mcpServers["skill-selector"]');
    }
    mcpConfig.mcpServers['skill-selector'].command = nodeBin;
    fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

    // 4. Smoke-verify staged server can load and initialize cleanly in isolation BEFORE replacing targetDir
    if (options.beforeSwapHook) {
      options.beforeSwapHook(stagingDir);
    }
    verifyStagedServer(stagingDir, nodeBin);

    // 5. Transactional directory swap with rollback on failure
    if (fs.existsSync(targetDir)) {
      fs.renameSync(targetDir, backupDir);
      movedOldToBackup = true;
    }
    fs.renameSync(stagingDir, targetDir);
    movedStagingToTarget = true;

    if (movedOldToBackup) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    return targetDir;
  } catch (error) {
    // Roll back to previous installation if swap failed mid-flight
    if (movedOldToBackup && !movedStagingToTarget && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        fs.renameSync(backupDir, targetDir);
      } catch {
        // Best-effort rollback
      }
    }
    throw error;
  } finally {
    if (fs.existsSync(stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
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
  try {
    const installed = installPlugin();
    console.log(`Installed Antigravity plugin cleanly to ${installed}`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
