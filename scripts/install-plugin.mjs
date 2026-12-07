import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const srcDir = path.join(repoRoot, 'dist-plugin');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'skill-selector');

if (!fs.existsSync(srcDir)) {
  throw new Error('dist-plugin not found. Run `npm run build` first.');
}

function copyRecursive(src, dest) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

fs.rmSync(targetDir, { recursive: true, force: true });
copyRecursive(srcDir, targetDir);

// Patch mcp_config.json with the exact Node.js binary path on this host
const mcpConfigPath = path.join(targetDir, 'mcp_config.json');
const mcpConfig = JSON.parse(fs.readFileSync(mcpConfigPath, 'utf8'));
mcpConfig.mcpServers['skill-selector'].command = process.execPath;
fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2) + '\n', 'utf8');

// Install production dependencies inside installed plugin directory
execSync('npm install --omit=dev --no-audit --no-fund', {
  cwd: targetDir,
  stdio: 'inherit'
});

console.log(`Installed Antigravity plugin to ${targetDir}`);
