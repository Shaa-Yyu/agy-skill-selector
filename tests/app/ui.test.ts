import { describe, expect, it } from 'vitest';
import type {
  BuildContextResult,
  ListSkillsResult,
  PreferencesResult,
  SkillItem,
  UserPreferences,
} from '../../src/shared/types.js';
import type { HostCapabilitiesSummary, PickerHostBridge } from '../../src/app/hostBridge.js';
import { createSkillPickerController, type SkillPickerElements } from '../../src/app/ui.js';

type Listener = (event: FakeEvent) => void;

interface FakeEvent {
  target: FakeElement;
  key?: string;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class FakeElement {
  tagName: string;
  className = '';
  textContent = '';
  value = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  attrs = new Map<string, string>();
  children: FakeElement[] = [];
  listeners = new Map<string, Listener[]>();

  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, init: Partial<FakeEvent> = {}): FakeEvent {
    const event: FakeEvent = {
      target: init.target ?? this,
      key: init.key,
      defaultPrevented: false,
      stopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.stopped = true;
      },
    };
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
    return event;
  }

  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }

  appendChild(node: FakeElement): FakeElement {
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.children = [...nodes];
  }

  focus(): void {
    // no-op
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }
}

function installFakeDocument(): void {
  (globalThis as unknown as { document: { createElement(tag: string): FakeElement } }).document = {
    createElement(tag: string) {
      return new FakeElement(tag);
    },
  };
}

function createElements(): { els: SkillPickerElements; raw: Record<keyof SkillPickerElements, FakeElement> } {
  const keys: Array<keyof SkillPickerElements> = [
    'countBadge', 'refreshBtn', 'triggerBtn', 'triggerLabel', 'selectedPills',
    'popover', 'searchInput', 'searchClearBtn', 'filtersBar', 'skillList',
    'detailDrawer', 'detailTitle', 'detailPath', 'detailExcerpt', 'detailCloseBtn',
    'banner', 'previewInspector', 'previewContextPre', 'previewMessagePre',
    'statusDot', 'statusText', 'clearBtn', 'sendBtn',
  ];
  const raw = {} as Record<keyof SkillPickerElements, FakeElement>;
  for (const k of keys) raw[k] = new FakeElement(k.endsWith('Btn') ? 'button' : 'div');
  return { els: raw as unknown as SkillPickerElements, raw };
}

function makeSkill(id: string, name: string, filePath: string): SkillItem {
  return {
    id,
    name,
    description: `Desc for ${name}`,
    source: 'workspace',
    skillFilePath: filePath,
    skillDir: filePath.replace(/\/SKILL\.md$/, ''),
  };
}

function makeListResult(skills: SkillItem[], workspacePath: string, prefs?: Partial<UserPreferences>): ListSkillsResult {
  const preferences: UserPreferences = {
    pinnedIds: prefs?.pinnedIds ?? [],
    recentIds: prefs?.recentIds ?? [],
    defaultFilter: prefs?.defaultFilter ?? 'all',
  };
  return {
    skills,
    preferences,
    counts: {
      total: skills.length,
      workspace: skills.length,
      global: 0,
      plugin: 0,
      builtin: 0,
      pinned: preferences.pinnedIds.length,
    },
    workspacePath,
    warnings: [],
    scannedAt: new Date().toISOString(),
  };
}

function deferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('SkillPicker UI controller review regression tests', () => {
  it('APP-01: never falls back to stale quickSendPrompt on context build failure and keeps sendBtn disabled while sending', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:a', 'SkillA', '/ws/a/SKILL.md');
    const skillB = makeSkill('workspace:b', 'SkillB', '/ws/b/SKILL.md');

    let failBuild = false;
    const sentMessages: string[] = [];
    const sendGate = deferred<void>();
    let holdSend = false;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect(): Promise<HostCapabilitiesSummary> {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'app_list_skills') return makeListResult([skillA, skillB], '/ws') as T;
        if (name === 'app_build_context') {
          if (failBuild) throw new Error('Build boom');
          const ids = args.selectedIds as string[];
          const res: BuildContextResult = {
            selectedIds: ids,
            missingIds: [],
            contextText: `ctx:${ids.join(',')}`,
            quickSendPrompt: `prompt:${ids.join(',')}`,
            preferences: { pinnedIds: [], recentIds: ids, defaultFilter: 'all' },
          };
          return res as T;
        }
        throw new Error(`Unexpected tool ${name}`);
      },
      async updateModelContext() {},
      async sendMessage(text: string) {
        if (holdSend) await sendGate.promise;
        sentMessages.push(text);
      },
      onToolInput() {},
      onToolResult(h) { onResult = h; },
      onToolError() {},
      onToolCancelled() {},
    };

    const ctrl = createSkillPickerController(bridge, els);
    await ctrl.start();
    onResult(makeListResult([skillA, skillB], '/ws'));

    // Select A (succeeds)
    const rowA = raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0];
    rowA.dispatch('click');
    await Promise.resolve();
    await Promise.resolve();

    // Select B with build failing
    failBuild = true;
    const rowB = raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:b')[0];
    rowB.dispatch('click');
    await Promise.resolve();
    await Promise.resolve();

    // Click send: must NOT send stale prompt:workspace:a!
    raw.sendBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(sentMessages).toEqual([]);

    // Now let build succeed and hold send to verify sendBtn stays disabled during in-flight send
    failBuild = false;
    holdSend = true;
    raw.sendBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(raw.sendBtn.disabled).toBe(true);
    // Re-rendering via trigger click must NOT re-enable sendBtn while sending
    raw.triggerBtn.dispatch('click');
    expect(raw.sendBtn.disabled).toBe(true);
    sendGate.resolve();
    await new Promise(r => setTimeout(r, 10));
    expect(sentMessages).toEqual(['prompt:workspace:a,workspace:b']);
    expect(raw.sendBtn.disabled).toBe(false);
  });

  it('APP-02 & APP-03: clears selection & context on workspace switch and ignores stale manual refreshes', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const wsASkill = makeSkill('workspace:shared', 'Shared', '/ws-a/SKILL.md');
    const wsBSkill = makeSkill('workspace:shared', 'Shared', '/ws-b/SKILL.md');

    const contextUpdates: string[] = [];
    const staleRefresh = deferred<ListSkillsResult>();
    let refreshCount = 0;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'app_list_skills') {
          refreshCount++;
          if (refreshCount === 1) return makeListResult([wsASkill], '/ws-a') as T;
          return (await staleRefresh.promise) as T;
        }
        if (name === 'app_build_context') {
          return {
            selectedIds: args.selectedIds as string[],
            missingIds: [],
            contextText: `ctx:${args.workspacePath}`,
            quickSendPrompt: 'go',
            preferences: { pinnedIds: [], recentIds: [], defaultFilter: 'all' },
          } as T;
        }
        throw new Error(name);
      },
      async updateModelContext(text: string) {
        contextUpdates.push(text);
      },
      async sendMessage() {},
      onToolInput() {},
      onToolResult(h) { onResult = h; },
      onToolError() {},
      onToolCancelled() {},
    };

    const ctrl = createSkillPickerController(bridge, els);
    await ctrl.start();

    // Select skill in /ws-a
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:shared')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(contextUpdates.at(-1)).toBe('ctx:/ws-a');

    // Start slow manual refresh in /ws-a, then receive host switch to /ws-b BEFORE refresh completes
    raw.refreshBtn.dispatch('click');
    onResult(makeListResult([wsBSkill], '/ws-b'));
    await new Promise(r => setTimeout(r, 10));

    // Selection must be cleared and host context cleared
    expect(raw.selectedPills.children).toHaveLength(0);
    expect(contextUpdates.at(-1)).toBe('');

    // Now resolve the stale /ws-a refresh — it must be ignored!
    staleRefresh.resolve(makeListResult([wsASkill], '/ws-a'));
    await new Promise(r => setTimeout(r, 10));
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:shared')).toHaveLength(1);
    // Selecting now must build context for /ws-b, not /ws-a!
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:shared')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(contextUpdates.at(-1)).toBe('ctx:/ws-b');
  });

  it('APP-04: hydrates full list when open_skill_picker starts with a pre-filtered query so clearing search shows all skills', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:alpha', 'Alpha', '/ws/a/SKILL.md');
    const skillB = makeSkill('workspace:beta', 'Beta', '/ws/b/SKILL.md');

    let onInput!: (a: Record<string, unknown>) => void;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string): Promise<T> {
        if (name === 'app_list_skills') return makeListResult([skillA, skillB], '/ws') as T;
        throw new Error(name);
      },
      async updateModelContext() {},
      async sendMessage() {},
      onToolInput(h) { onInput = h; },
      onToolResult(h) { onResult = h; },
      onToolError() {},
      onToolCancelled() {},
    };

    const ctrl = createSkillPickerController(bridge, els);
    await ctrl.start();
    onInput({ query: 'Alpha' });
    onResult(makeListResult([skillA], '/ws'));
    await new Promise(r => setTimeout(r, 15));

    // Only Alpha is visible while query is active
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') !== null)).toHaveLength(1);

    // Clear search -> both Alpha and Beta must appear!
    raw.searchClearBtn.dispatch('click');
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') !== null)).toHaveLength(2);
  });

  it('APP-05: preserves pending pin saves across context syncs and rolls back on save error', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:a', 'SkillA', '/ws/a/SKILL.md');
    const skillB = makeSkill('workspace:b', 'SkillB', '/ws/b/SKILL.md');

    const pinAGate = deferred<PreferencesResult>();
    const savedPinPayloads: string[][] = [];
    let shouldFailNextPin = false;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'app_list_skills') return makeListResult([skillA, skillB], '/ws') as T;
        if (name === 'app_save_preferences') {
          if (shouldFailNextPin) throw new Error('Disk full');
          const pins = [...(args.pinnedIds as string[])];
          savedPinPayloads.push(pins);
          if (savedPinPayloads.length === 1) return (await pinAGate.promise) as T;
          return { preferences: { pinnedIds: pins, recentIds: [], defaultFilter: 'all' } } as T;
        }
        if (name === 'app_build_context') {
          // Return stale pinnedIds: [] from server while pin A is still saving
          return {
            selectedIds: args.selectedIds as string[],
            missingIds: [],
            contextText: 'ctx',
            quickSendPrompt: 'go',
            preferences: { pinnedIds: [], recentIds: args.selectedIds as string[], defaultFilter: 'all' },
          } as T;
        }
        throw new Error(name);
      },
      async updateModelContext() {},
      async sendMessage() {},
      onToolInput() {},
      onToolResult(h) { onResult = h; },
      onToolError() {},
      onToolCancelled() {},
    };

    const ctrl = createSkillPickerController(bridge, els);
    await ctrl.start();
    onResult(makeListResult([skillA, skillB], '/ws'));

    // Click star on A (in-flight)
    const starA = raw.skillList.findAll(n => n.getAttribute('aria-label') === '收藏 SkillA')[0];
    starA.dispatch('click');

    // Trigger app_build_context which returns stale pinnedIds: []
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));

    // Now click star on B while A is still pending
    const starB = raw.skillList.findAll(n => n.getAttribute('aria-label') === '收藏 SkillB')[0];
    starB.dispatch('click');

    pinAGate.resolve({ preferences: { pinnedIds: ['workspace:a'], recentIds: [], defaultFilter: 'all' } });
    await new Promise(r => setTimeout(r, 15));

    // Second save must include BOTH B and A!
    expect(savedPinPayloads[1]).toEqual(['workspace:b', 'workspace:a']);

    // Now fail an unpin save -> UI must roll back to confirmed [B, A]
    shouldFailNextPin = true;
    raw.skillList.findAll(n => n.getAttribute('aria-label') === '取消收藏 SkillB')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 15));
    expect(raw.skillList.findAll(n => n.getAttribute('aria-label') === '取消收藏 SkillB')).toHaveLength(1);
  });

  it('APP-06, APP-07, APP-08: gates controls without serverTools, handles tool error/cancel, and isolates nested button keydown', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:a', 'SkillA', '/ws/a/SKILL.md');
    let toolCallCount = 0;
    let onInput!: (a: Record<string, unknown>) => void;
    let onResult!: (r: ListSkillsResult) => void;
    let onError!: (msg: string) => void;
    let onCancel!: (reason?: string) => void;

    const readOnlyBridge: PickerHostBridge = {
      async connect() {
        return { serverTools: false, updateModelContext: false, message: true, isPreviewMode: false };
      },
      async callTool<T>(): Promise<T> {
        toolCallCount++;
        throw new Error('Should not be called');
      },
      async updateModelContext() {},
      async sendMessage() {},
      onToolInput(h) { onInput = h; },
      onToolResult(h) { onResult = h; },
      onToolError(h) { onError = h; },
      onToolCancelled(h) { onCancel = h; },
    };

    const ctrl = createSkillPickerController(readOnlyBridge, els);
    await ctrl.start();
    onResult(makeListResult([skillA], '/ws-good'));

    // APP-06: Read-only mode disables refresh, send, detail, star, and row selection
    expect(raw.refreshBtn.disabled).toBe(true);
    expect(raw.sendBtn.disabled).toBe(true);
    expect(raw.sendBtn.hidden).toBe(true);
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0].dispatch('click');
    expect(toolCallCount).toBe(0);

    // APP-07: Host error & cancel end syncing state and restore previous search/filter
    onInput({ workspacePath: '/ws-bad', query: 'broken' });
    expect(raw.statusDot.getAttribute('data-state')).toBe('syncing');
    onError('Access denied');
    expect(raw.statusDot.getAttribute('data-state')).toBe('error');
    expect(raw.searchInput.value).toBe('');

    onInput({ workspacePath: '/ws-cancelled', query: 'cancelme' });
    onCancel('User aborted');
    expect(raw.statusDot.getAttribute('data-state')).toBe('idle');
    expect(raw.searchInput.value).toBe('');

    // APP-08: Keyboard Enter/Space on nested button must NOT toggle row selection
    const { els: els2, raw: raw2 } = createElements();
    let onResult2!: (r: ListSkillsResult) => void;
    const interactiveBridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string): Promise<T> {
        if (name === 'app_list_skills') return makeListResult([skillA], '/ws') as T;
        throw new Error(name);
      },
      async updateModelContext() {},
      async sendMessage() {},
      onToolInput() {},
      onToolResult(h) { onResult2 = h; },
      onToolError() {},
      onToolCancelled() {},
    };
    const ctrl2 = createSkillPickerController(interactiveBridge, els2);
    await ctrl2.start();
    onResult2(makeListResult([skillA], '/ws'));

    const row = raw2.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0];
    const detailBtn = raw2.skillList.findAll(n => n.textContent === '详情')[0];
    const bubbled = row.dispatch('keydown', { key: 'Enter', target: detailBtn });
    expect(bubbled.defaultPrevented).toBe(false);
    expect(raw2.selectedPills.children).toHaveLength(0);
  });
});
