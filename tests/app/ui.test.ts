import { describe, expect, it } from 'vitest';
import type {
  BuildContextResult,
  ListSkillsResult,
  PreferencesResult,
  SkillItem,
  SkillSource,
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

function makeSkill(id: string, name: string, filePath: string, source: SkillSource = 'workspace'): SkillItem {
  return {
    id,
    name,
    description: `Desc for ${name}`,
    source,
    skillFilePath: filePath,
    skillDir: filePath.replace(/\/SKILL\.md$/, ''),
  };
}

function makeListResult(skills: SkillItem[], workspacePath: string, prefs?: Partial<UserPreferences>): ListSkillsResult {
  const preferences: UserPreferences = {
    pinnedIds: prefs?.pinnedIds ?? [],
    recentIds: prefs?.recentIds ?? [],
    defaultFilter: prefs?.defaultFilter ?? 'all',
    revision: prefs?.revision ?? 0,
  };
  return {
    skills,
    preferences,
    counts: {
      total: skills.length,
      workspace: skills.filter(s => s.source === 'workspace').length,
      global: skills.filter(s => s.source === 'global').length,
      plugin: skills.filter(s => s.source === 'plugin').length,
      builtin: skills.filter(s => s.source === 'builtin').length,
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

    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));

    failBuild = true;
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:b')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));

    raw.sendBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(sentMessages).toEqual([]);

    failBuild = false;
    holdSend = true;
    raw.sendBtn.dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(raw.sendBtn.disabled).toBe(true);
    raw.triggerBtn.dispatch('click');
    expect(raw.sendBtn.disabled).toBe(true);
    sendGate.resolve();
    await new Promise(r => setTimeout(r, 10));
    expect(sentMessages).toEqual(['prompt:workspace:a,workspace:b']);
    expect(raw.sendBtn.disabled).toBe(false);
  });

  it('APP-02 & APP-03: clears selection even for identical global skills across workspaces when onToolInput precedes onToolResult', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    // Same global skill ID and identical skillFilePath across both workspaces!
    const globalSkill = makeSkill('global:common', 'Common', '/home/.gemini/config/skills/common/SKILL.md', 'global');

    const contextUpdates: string[] = [];
    const staleRefresh = deferred<ListSkillsResult>();
    let refreshCount = 0;
    let onInput!: (a: Record<string, unknown>) => void;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'app_list_skills') {
          refreshCount++;
          if (refreshCount === 1) return makeListResult([globalSkill], '/ws-a') as T;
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
      onToolInput(h) { onInput = h; },
      onToolResult(h) { onResult = h; },
      onToolError() {},
      onToolCancelled() {},
    };

    const ctrl = createSkillPickerController(bridge, els);
    await ctrl.start();

    // Select global skill in /ws-a
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'global:common')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(contextUpdates.at(-1)).toBe('ctx:/ws-a');

    // Start slow manual refresh in /ws-a, then host invokes open_skill_picker for /ws-b (onToolInput -> onToolResult)
    raw.refreshBtn.dispatch('click');
    onInput({ workspacePath: '/ws-b' });
    // Pending host call must NOT overwrite committed workspace yet, and refreshBtn must be disabled
    expect(raw.refreshBtn.disabled).toBe(true);
    onResult(makeListResult([globalSkill], '/ws-b'));
    await new Promise(r => setTimeout(r, 10));

    // Even though global:common has the same path, switching /ws-a -> /ws-b MUST clear selection & context!
    expect(raw.selectedPills.children).toHaveLength(0);
    expect(contextUpdates.at(-1)).toBe('');

    // Resolving stale /ws-a refresh must be ignored
    staleRefresh.resolve(makeListResult([globalSkill], '/ws-a'));
    await new Promise(r => setTimeout(r, 10));
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'global:common')[0].dispatch('click');
    await new Promise(r => setTimeout(r, 10));
    expect(contextUpdates.at(-1)).toBe('ctx:/ws-b');
  });

  it('APP-04: hydrates full list even when pre-filtered onToolResult arrives BEFORE connect() completes', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:alpha', 'Alpha', '/ws/a/SKILL.md');
    const skillB = makeSkill('workspace:beta', 'Beta', '/ws/b/SKILL.md');

    const connectGate = deferred<HostCapabilitiesSummary>();
    let onInput!: (a: Record<string, unknown>) => void;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      connect() {
        return connectGate.promise;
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
    const startPromise = ctrl.start();

    // Deliver pre-filtered tool input & result BEFORE connect() resolves!
    onInput({ query: 'Alpha' });
    onResult(makeListResult([skillA], '/ws'));

    // Now finish connect()
    connectGate.resolve({ serverTools: true, updateModelContext: true, message: true, isPreviewMode: false });
    await startPromise;
    await new Promise(r => setTimeout(r, 15));

    // Only Alpha is visible while query='Alpha' is still active
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') !== null)).toHaveLength(1);

    // Clearing search must immediately show BOTH Alpha and Beta!
    raw.searchClearBtn.dispatch('click');
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') !== null)).toHaveLength(2);
  });

  it('APP-05: rejects stale list preference snapshots and never persists an earlier failed pin in queued saves', async () => {
    installFakeDocument();
    const { els, raw } = createElements();
    const skillA = makeSkill('workspace:a', 'SkillA', '/ws/a/SKILL.md');
    const skillB = makeSkill('workspace:b', 'SkillB', '/ws/b/SKILL.md');

    const staleListGate = deferred<ListSkillsResult>();
    const firstPinGate = deferred<PreferencesResult>();
    const savedPinPayloads: string[][] = [];
    let listCallCount = 0;
    let pinCallCount = 0;
    let onResult!: (r: ListSkillsResult) => void;

    const bridge: PickerHostBridge = {
      async connect() {
        return { serverTools: true, updateModelContext: true, message: true, isPreviewMode: false };
      },
      async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
        if (name === 'app_list_skills') {
          listCallCount++;
          if (listCallCount === 1) return makeListResult([skillA, skillB], '/ws') as T;
          return (await staleListGate.promise) as T;
        }
        if (name === 'app_save_preferences') {
          pinCallCount++;
          const delta = args.pinDelta as { id: string; action: 'pin' | 'unpin' };
          savedPinPayloads.push([`${delta.action}:${delta.id}`]);
          if (pinCallCount === 1) return (await firstPinGate.promise) as T;
          return {
            preferences: {
              pinnedIds: delta.action === 'pin' ? [delta.id] : [],
              recentIds: [],
              defaultFilter: 'all',
              revision: 2,
            },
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

    // Start a refresh (captures pre-mutation pref version), then pin A (fails) and queue pin B (succeeds)
    raw.refreshBtn.dispatch('click');
    raw.skillList.findAll(n => n.getAttribute('aria-label') === '收藏 SkillA')[0].dispatch('click');
    raw.skillList.findAll(n => n.getAttribute('aria-label') === '收藏 SkillB')[0].dispatch('click');

    // Reject pin A; queued pin B sends incremental pinDelta and never persists failed A!
    firstPinGate.reject(new Error('Transient write error'));
    await new Promise(r => setTimeout(r, 20));
    expect(savedPinPayloads).toEqual([['pin:workspace:a'], ['pin:workspace:b']]);
    expect(raw.skillList.findAll(n => n.getAttribute('aria-label') === '取消收藏 SkillB')).toHaveLength(1);
    expect(raw.skillList.findAll(n => n.getAttribute('aria-label') === '收藏 SkillA')).toHaveLength(1);

    // Now resolve the stale refresh carrying old revision 0 & pinnedIds: [] -> must NOT wipe confirmed SkillB pin!
    staleListGate.resolve(makeListResult([skillA, skillB], '/ws', { pinnedIds: [], revision: 0 }));
    await new Promise(r => setTimeout(r, 15));
    expect(raw.skillList.findAll(n => n.getAttribute('aria-label') === '取消收藏 SkillB')).toHaveLength(1);
  });

  it('APP-06, APP-07, APP-08: gates controls without serverTools, isolates pending host call on error/cancel, and stops nested button keydown', async () => {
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

    expect(raw.refreshBtn.disabled).toBe(true);
    expect(raw.sendBtn.disabled).toBe(true);
    expect(raw.sendBtn.hidden).toBe(true);
    raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')[0].dispatch('click');
    expect(toolCallCount).toBe(0);

    // APP-07: Pending onToolInput does NOT overwrite committed search/skills; error & cancel preserve committed view
    onInput({ workspacePath: '/ws-bad', query: 'broken' });
    expect(raw.statusDot.getAttribute('data-state')).toBe('syncing');
    expect(raw.searchInput.value).toBe('');
    onError('Access denied');
    expect(raw.statusDot.getAttribute('data-state')).toBe('error');
    expect(raw.skillList.findAll(n => n.getAttribute('data-skill-id') === 'workspace:a')).toHaveLength(1);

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
