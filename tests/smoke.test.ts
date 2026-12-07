import { describe, it, expect } from 'vitest';
import { APP_RESOURCE_URI, APP_RESOURCE_MIME } from '../src/shared/types.js';
import { getServerBanner } from '../src/server/index.js';

describe('Phase 1 smoke test', () => {
  it('exports valid MCP App resource URI and MIME', () => {
    expect(APP_RESOURCE_URI.startsWith('ui://')).toBe(true);
    expect(APP_RESOURCE_MIME).toBe('text/html;profile=mcp-app');
    expect(getServerBanner()).toContain(APP_RESOURCE_URI);
  });
});
