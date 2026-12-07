import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');
const outDir = path.join(repoRoot, 'dist-plugin');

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

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

// 1. Copy plugin metadata, assets, skills, mcp_config template
copyRecursive(path.join(repoRoot, 'plugin'), outDir);

// 2. Copy compiled server & shared JS
const distServer = path.join(repoRoot, 'dist', 'server');
if (!fs.existsSync(distServer)) {
  throw new Error(`Missing compiled server directory: ${distServer}. Run npm run build:server first.`);
}
copyRecursive(distServer, path.join(outDir, 'server'));

// 3. Copy single-file built app HTML
const distAppHtml = path.join(repoRoot, 'dist', 'app', 'index.html');
if (!fs.existsSync(distAppHtml)) {
  throw new Error(`Missing built single-file app: ${distAppHtml}. Run npm run build:app first.`);
}
fs.mkdirSync(path.join(outDir, 'app'), { recursive: true });
fs.copyFileSync(distAppHtml, path.join(outDir, 'app', 'index.html'));

// 4. Write minimal package.json inside dist-plugin for ESM resolution + production dependencies info
const rootPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const pluginPkg = {
  name: 'skill-selector-runtime',
  version: rootPkg.version,
  type: 'module',
  dependencies: {
    '@modelcontextprotocol/sdk': rootPkg.dependencies['@modelcontextprotocol/sdk'],
    zod: rootPkg.dependencies.zod
  }
};
fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify(pluginPkg, null, 2) + '\n', 'utf8');

console.log(`Built plugin bundle at ${outDir}`);
