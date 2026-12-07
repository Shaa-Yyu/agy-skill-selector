import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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

function validatePluginManifest(stagingDir) {
  const manifestPath = path.join(stagingDir, 'plugin.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid plugin.json: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!manifest || typeof manifest.name !== 'string' || !manifest.name.trim()) {
    throw new Error('Invalid plugin.json: missing non-empty "name" field');
  }
  if (typeof manifest.description !== 'string' || !manifest.description.trim()) {
    throw new Error('Invalid plugin.json: missing non-empty "description" field');
  }
}

function expandConfigArgs(args, pluginRoot, pluginData) {
  return args.map(arg => arg
    .replaceAll('${PLUGIN_ROOT}', pluginRoot)
    .replaceAll('${PLUGIN_DATA}', pluginData));
}

/**
 * PKG-02: Perform a real JSON-RPC stdio MCP handshake (`initialize` + `tools/list` + `resources/read`)
 * by launching the staged plugin using the ACTUAL command & expanded args from its patched mcp_config.json.
 */
function verifyStagedStdioHandshake(stagingDir, serverCfg) {
  return new Promise((resolve, reject) => {
    const smokeDataDir = path.join(os.tmpdir(), `skill-selector-smoke-${randomUUID()}`);
    fs.mkdirSync(smokeDataDir, { recursive: true });

    const expandedArgs = expandConfigArgs(serverCfg.args, stagingDir, smokeDataDir);
    const child = spawn(serverCfg.command, expandedArgs, {
      cwd: smokeDataDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(serverCfg.env ?? {}) },
    });

    let stdoutBuffer = '';
    let stderrBuffer = '';
    let settled = false;
    let finishing = false;
    const responses = new Map();

    const finishWithProcessExit = (cb) => {
      if (finishing) return;
      finishing = true;
      clearTimeout(timer);
      const finalize = () => {
        try {
          fs.rmSync(smokeDataDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup
        }
        cb();
      };
      if (child.exitCode !== null || child.signalCode !== null) {
        finalize();
        return;
      }
      child.once('close', finalize);
      try {
        child.stdin.end();
      } catch {
        // Ignore
      }
      try {
        child.kill();
      } catch {
        // Ignore
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      finishWithProcessExit(() => reject(err instanceof Error ? err : new Error(String(err))));
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      finishWithProcessExit(() => resolve());
    };

    const timer = setTimeout(() => {
      fail(new Error(`Timed out waiting for staged MCP stdio handshake. stderr=${stderrBuffer}`));
    }, 15_000);

    const sendRpc = (obj) => {
      child.stdin.write(JSON.stringify(obj) + '\n');
    };

    child.stderr.on('data', chunk => {
      stderrBuffer += chunk.toString();
    });

    // PKG-04: Capture async EPIPE/stream errors on stdin before any write
    child.stdin.on('error', err => fail(err));

    child.on('error', err => fail(err));
    child.on('exit', code => {
      if (!settled) {
        fail(new Error(`Staged MCP server exited prematurely (code=${code}): ${stderrBuffer}`));
      }
    });

    child.stdout.on('data', chunk => {
      stdoutBuffer += chunk.toString();
      let newlineIdx = stdoutBuffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = stdoutBuffer.slice(0, newlineIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(newlineIdx + 1);
        newlineIdx = stdoutBuffer.indexOf('\n');
        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id !== undefined) {
          responses.set(msg.id, msg);
          if (msg.id === 1) {
            if (msg.error) {
              fail(new Error(`Staged initialize failed: ${JSON.stringify(msg.error)}`));
              return;
            }
            sendRpc({ jsonrpc: '2.0', method: 'notifications/initialized' });
            sendRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
            sendRpc({ jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: 'ui://skill-selector/app.html' } });
          } else if (responses.has(2) && responses.has(3)) {
            const toolsResp = responses.get(2);
            const resResp = responses.get(3);
            if (toolsResp.error || resResp.error) {
              fail(new Error(`Staged handshake error: ${JSON.stringify(toolsResp.error ?? resResp.error)}`));
              return;
            }
            const toolNames = (toolsResp.result?.tools ?? []).map(t => t.name);
            const html = resResp.result?.contents?.[0]?.text ?? '';
            if (!toolNames.includes('open_skill_picker') || !html.includes('Skill Picker')) {
              fail(new Error(`Staged server failed smoke assertions (tools=${toolNames.join(',')})`));
              return;
            }
            succeed();
          }
        }
      }
    });

    sendRpc({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: { experimental: { 'io.modelcontextprotocol/ui': {} } },
        clientInfo: { name: 'install-preflight', version: '1.0.0' },
      },
    });
  });
}

function renameDirWithRetry(src, dest) {
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      fs.renameSync(src, dest);
      return;
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'EXDEV') {
        copyTreeNoSymlinks(src, dest, src);
        fs.rmSync(src, { recursive: true, force: true });
        return;
      }
      if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 9) {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
}

export async function installPlugin(options = {}) {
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
  // Stage in os.tmpdir() so live plugin watchers (like Antigravity LS) never lock or discover half-staged dirs
  const stagingDir = path.join(os.tmpdir(), `.${path.basename(targetDir)}.staging-${suffix}`);
  const backupDir = path.join(os.tmpdir(), `.${path.basename(targetDir)}.backup-${suffix}`);

  let movedOldToBackup = false;
  let movedStagingToTarget = false;

  try {
    // 2. Stage copy outside watched plugins root, rejecting symlinks/junctions
    copyTreeNoSymlinks(srcDir, stagingDir, srcDir);

    // 3. Validate plugin.json and mcp_config.json strictly inside staging
    validatePluginManifest(stagingDir);

    const mcpConfigPath = path.join(stagingDir, 'mcp_config.json');
    const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
    const serverCfg = mcpConfig?.mcpServers?.['skill-selector'];
    if (!serverCfg || !Array.isArray(serverCfg.args) || serverCfg.args.length === 0) {
      throw new Error('Invalid mcp_config.json: missing mcpServers["skill-selector"].args');
    }
    serverCfg.command = nodeBin;
    fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

    // 4. Smoke-verify staged server via real stdio MCP handshake using configured args BEFORE replacing targetDir
    if (options.beforeSwapHook) {
      await options.beforeSwapHook(stagingDir);
    }
    await verifyStagedStdioHandshake(stagingDir, serverCfg);

    // 5. Transactional directory swap with Windows live-plugin EBUSY fallback
    if (fs.existsSync(targetDir)) {
      try {
        renameDirWithRetry(targetDir, backupDir);
        movedOldToBackup = true;
      } catch (err) {
        const code = err && typeof err === 'object' ? err.code : undefined;
        if (process.platform === 'win32' && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES')) {
          // On Windows, Antigravity's running MCP process may hold a directory handle on targetDir,
          // preventing folder rename even though files inside can be safely updated in-place.
          copyTreeNoSymlinks(stagingDir, targetDir, stagingDir);
          return targetDir;
        }
        throw err;
      }
    }
    renameDirWithRetry(stagingDir, targetDir);
    movedStagingToTarget = true;

    if (movedOldToBackup) {
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
    return targetDir;
  } catch (error) {
    if (movedOldToBackup && !movedStagingToTarget && fs.existsSync(backupDir) && !fs.existsSync(targetDir)) {
      try {
        renameDirWithRetry(backupDir, targetDir);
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
  installPlugin()
    .then(installed => {
      console.log(`Installed Antigravity plugin cleanly to ${installed}`);
    })
    .catch(err => {
      console.error(err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
