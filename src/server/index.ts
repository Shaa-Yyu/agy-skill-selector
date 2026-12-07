import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { APP_RESOURCE_URI } from '../shared/types.js';
import { createMcpServer, type ServerOptions } from './mcpServer.js';

export { createMcpServer, type ServerOptions };

export function getServerBanner(): string {
  return `agy-skill-selector MCP server (${APP_RESOURCE_URI})`;
}

export function parseCliArgs(
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
): ServerOptions {
  const { values } = parseArgs({
    args,
    options: {
      'data-dir': { type: 'string' },
      workspace: { type: 'string' },
      'allowed-workspace': { type: 'string', multiple: true },
      'app-html': { type: 'string' },
    },
  });
  for (const [flag, value] of Object.entries(values)) {
    if (typeof value === 'string' && value === '') {
      throw new Error(`--${flag} requires a non-empty path.`);
    }
    if (Array.isArray(value) && value.some(v => v === '')) {
      throw new Error(`--${flag} requires non-empty paths.`);
    }
  }

  const appLocation = import.meta.url.endsWith('.ts') ? '../../dist/app/index.html' : '../../app/index.html';
  const appHtmlPath = values['app-html'] ?? (env.SKILL_SELECTOR_APP_HTML || undefined)
    ?? fileURLToPath(new URL(appLocation, import.meta.url));
  const workspacePath = path.resolve(cwd, values.workspace ?? '.');

  const envAllowed = (env.SKILL_SELECTOR_ALLOWED_WORKSPACES ?? '')
    .split(path.delimiter)
    .map(s => s.trim())
    .filter(Boolean);
  const cliAllowed = values['allowed-workspace'] ?? [];
  const allowedWorkspaceRoots = [
    workspacePath,
    ...cliAllowed.map(p => path.resolve(cwd, p)),
    ...envAllowed.map(p => path.resolve(cwd, p)),
  ];

  return {
    dataDir: path.resolve(cwd, values['data-dir'] ?? path.join(homedir(), '.gemini', 'config', 'skill-selector')),
    workspacePath,
    allowedWorkspaceRoots: [...new Set(allowedWorkspaceRoots)],
    appHtmlPath: path.resolve(cwd, appHtmlPath),
  };
}

export async function runServer(args: string[] = process.argv.slice(2)): Promise<void> {
  const server = createMcpServer(parseCliArgs(args));
  await server.connect(new StdioServerTransport());
}

function isDirectExecution(): boolean {
  if (!process.argv[1]) return false;
  try {
    return path.relative(realpathSync(fileURLToPath(import.meta.url)), realpathSync(process.argv[1])) === '';
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  runServer().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
