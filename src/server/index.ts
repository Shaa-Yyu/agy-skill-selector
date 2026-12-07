/**
 * Phase 1 placeholder entry point.
 * Codex implements the full MCP server in Phase 2.
 */
import { APP_RESOURCE_URI } from '../shared/types.js';

export function getServerBanner(): string {
  return `agy-skill-selector MCP server (${APP_RESOURCE_URI})`;
}
