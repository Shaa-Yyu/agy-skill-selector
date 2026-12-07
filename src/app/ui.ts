import type {
  BuildContextResult,
  FilterKey,
  ListSkillsResult,
  PreferencesResult,
  SkillDetailResult,
  SkillItem,
  SkillSource,
  UserPreferences,
} from '../shared/types.js';
import type { HostCapabilitiesSummary, PickerHostBridge } from './hostBridge.js';

const SOURCE_LABELS: Record<SkillSource, string> = {
  workspace: '工作区',
  global: '全局',
  plugin: '插件',
  builtin: '内置',
};

const SOURCE_ORDER: Record<SkillSource, number> = {
  workspace: 0,
  global: 1,
  plugin: 2,
  builtin: 3,
};

const FILTER_TABS: Array<{ key: FilterKey; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'pinned', label: '★ 收藏' },
  { key: 'workspace', label: '工作区' },
  { key: 'global', label: '全局' },
  { key: 'plugin', label: '插件' },
  { key: 'builtin', label: '内置' },
];

export interface SkillPickerElements {
  countBadge: HTMLElement;
  refreshBtn: HTMLButtonElement;
  triggerBtn: HTMLButtonElement;
  triggerLabel: HTMLElement;
  selectedPills: HTMLElement;
  popover: HTMLElement;
  searchInput: HTMLInputElement;
  searchClearBtn: HTMLButtonElement;
  filtersBar: HTMLElement;
  skillList: HTMLElement;
  detailDrawer: HTMLElement;
  detailTitle: HTMLElement;
  detailPath: HTMLElement;
  detailExcerpt: HTMLElement;
  detailCloseBtn: HTMLButtonElement;
  banner: HTMLElement;
  previewInspector: HTMLElement;
  previewContextPre: HTMLElement;
  previewMessagePre: HTMLElement;
  statusDot: HTMLElement;
  statusText: HTMLElement;
  clearBtn: HTMLButtonElement;
  sendBtn: HTMLButtonElement;
}

interface PendingHostInput {
  query?: string;
  source?: FilterKey;
  wasFilteredSubset: boolean;
  startedAtPrefVersion: number;
}

interface SyncOutcome {
  built: BuildContextResult;
  contextSynced: boolean;
}

export function createSkillPickerController(
  bridge: PickerHostBridge,
  els: SkillPickerElements,
) {
  let capabilities: HostCapabilitiesSummary = {
    serverTools: false,
    updateModelContext: false,
    message: false,
    isPreviewMode: false,
  };
  let skills: SkillItem[] = [];
  let preferences: UserPreferences = {
    pinnedIds: [],
    recentIds: [],
    defaultFilter: 'all',
  };
  let confirmedPinnedIds: string[] = [];
  let confirmedDefaultFilter: FilterKey = 'all';
  let confirmedPrefRevision = -1;

  // Committed view state (APP-02 & APP-07: never mutated by pending onToolInput until onToolResult commits!)
  let workspacePath: string | null = null;
  let activeFilter: FilterKey = 'all';
  let searchQuery = '';
  let dropdownOpen = true;
  let selectedIds: string[] = [];
  let selectedFileMap = new Map<string, string>();
  let initializedFilter = false;
  let isSending = false;
  let listIsPartialSubset = false;
  let pendingHostInput: PendingHostInput | null = null;
  let activeRefreshId = 0;

  // Monotonic versions & serialized delta preference queues (APP-05)
  let listVersion = 0;
  let selectionVersion = 0;
  let contextSeq = 0;
  let detailSeq = 0;
  let prefMutationVersion = 0;
  let pendingPinnedSaves = 0;
  let pendingFilterSaves = 0;
  let pinSaveChain: Promise<void> = Promise.resolve();
  let filterSaveChain: Promise<void> = Promise.resolve();

  function canMutateViaServer(): boolean {
    return capabilities.serverTools;
  }

  function canSelectAndAttach(): boolean {
    return capabilities.serverTools && (capabilities.updateModelContext || capabilities.message);
  }

  function setStatus(state: 'idle' | 'syncing' | 'synced' | 'error', text: string): void {
    els.statusDot.setAttribute('data-state', state);
    els.statusText.textContent = text;
  }

  function showBanner(message: string, tone: 'info' | 'error' = 'info'): void {
    if (!message) {
      els.banner.hidden = true;
      els.banner.textContent = '';
      return;
    }
    els.banner.hidden = false;
    els.banner.setAttribute('data-tone', tone);
    els.banner.textContent = message;
  }

  function getSkillById(id: string): SkillItem | undefined {
    return skills.find(s => s.id === id);
  }

  function computeCounts() {
    const pinnedSet = new Set(preferences.pinnedIds);
    const counts = {
      all: skills.length,
      pinned: 0,
      workspace: 0,
      global: 0,
      plugin: 0,
      builtin: 0,
    };
    for (const s of skills) {
      counts[s.source]++;
      if (pinnedSet.has(s.id)) counts.pinned++;
    }
    return counts;
  }

  function getFilteredSkills(): SkillItem[] {
    const pinnedSet = new Set(preferences.pinnedIds);
    const recentIndex = new Map(preferences.recentIds.map((id, idx) => [id, idx]));
    const q = searchQuery.trim().toLowerCase();

    return skills
      .filter(s => {
        if (activeFilter === 'pinned' && !pinnedSet.has(s.id)) return false;
        if (activeFilter !== 'all' && activeFilter !== 'pinned' && s.source !== activeFilter) {
          return false;
        }
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          (s.pluginName?.toLowerCase().includes(q) ?? false) ||
          SOURCE_LABELS[s.source].includes(q)
        );
      })
      .sort((a, b) => {
        const aPinned = pinnedSet.has(a.id) ? 0 : 1;
        const bPinned = pinnedSet.has(b.id) ? 0 : 1;
        if (aPinned !== bPinned) return aPinned - bPinned;

        const aRecent = recentIndex.has(a.id) ? recentIndex.get(a.id)! : Number.MAX_SAFE_INTEGER;
        const bRecent = recentIndex.has(b.id) ? recentIndex.get(b.id)! : Number.MAX_SAFE_INTEGER;
        if (aRecent !== bRecent) return aRecent - bRecent;

        if (SOURCE_ORDER[a.source] !== SOURCE_ORDER[b.source]) {
          return SOURCE_ORDER[a.source] - SOURCE_ORDER[b.source];
        }
        return a.name.localeCompare(b.name);
      });
  }

  function renderHeaderAndTrigger(): void {
    const count = selectedIds.length;
    const interactive = canSelectAndAttach();

    els.countBadge.textContent = count > 0 ? `已选 ${count} 个` : `${skills.length} 个可用`;
    els.countBadge.setAttribute('data-active', String(count > 0));

    // APP-07: Prevent concurrent manual refresh while a host tool invocation is in flight
    els.refreshBtn.disabled = !canMutateViaServer() || activeRefreshId !== 0 || pendingHostInput !== null;

    els.triggerBtn.setAttribute('aria-expanded', String(dropdownOpen));
    els.popover.hidden = !dropdownOpen;

    if (!interactive) {
      els.triggerLabel.textContent = '只读浏览模式（仅查看已发现 Skills）';
      els.triggerLabel.setAttribute('data-placeholder', 'true');
    } else if (count === 0) {
      els.triggerLabel.textContent = '选择要挂载的 Skill（支持多选）...';
      els.triggerLabel.setAttribute('data-placeholder', 'true');
    } else if (count === 1) {
      const first = getSkillById(selectedIds[0]);
      els.triggerLabel.textContent = first ? first.name : selectedIds[0];
      els.triggerLabel.setAttribute('data-placeholder', 'false');
    } else {
      const first = getSkillById(selectedIds[0]);
      const firstName = first ? first.name : selectedIds[0];
      els.triggerLabel.textContent = `${firstName} 等 ${count} 个 Skills`;
      els.triggerLabel.setAttribute('data-placeholder', 'false');
    }

    els.clearBtn.disabled = !interactive || isSending || count === 0;
    const canSend = capabilities.serverTools && capabilities.message;
    els.sendBtn.hidden = !canSend;
    els.sendBtn.disabled = !canSend || isSending || count === 0;
  }

  function renderSelectedPills(): void {
    els.selectedPills.replaceChildren();
    for (const id of selectedIds) {
      const skill = getSkillById(id);
      if (!skill) continue;
      const pill = document.createElement('span');
      pill.className = 'sp-pill';

      const label = document.createElement('span');
      label.className = 'sp-pill-text';
      label.textContent = `⚡ ${skill.name}`;

      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'sp-pill-remove';
      rm.disabled = isSending || !canSelectAndAttach();
      rm.setAttribute('aria-label', `移除 ${skill.name}`);
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        void toggleSkillSelection(id);
      });

      pill.append(label, rm);
      els.selectedPills.appendChild(pill);
    }
  }

  function renderFilters(): void {
    const counts = computeCounts();
    els.filtersBar.replaceChildren();
    for (const tab of FILTER_TABS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sp-filter-chip';
      btn.setAttribute('data-filter', tab.key);
      btn.setAttribute('aria-pressed', String(activeFilter === tab.key));
      btn.textContent = `${tab.label} (${counts[tab.key]})`;
      btn.addEventListener('click', () => {
        if (activeFilter === tab.key) return;
        activeFilter = tab.key;
        renderFilters();
        renderSkillList();
        if (listIsPartialSubset && canMutateViaServer()) {
          void refreshSkills({ preserveFilter: true });
        }
        if (canMutateViaServer()) {
          void persistDefaultFilter(tab.key);
        }
      });
      els.filtersBar.appendChild(btn);
    }
  }

  function renderSkillList(): void {
    const filtered = getFilteredSkills();
    const selectedSet = new Set(selectedIds);
    const pinnedSet = new Set(preferences.pinnedIds);
    const recentSet = new Set(preferences.recentIds.slice(0, 5));
    const interactive = canSelectAndAttach();
    const serverEnabled = canMutateViaServer();

    els.skillList.replaceChildren();
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'sp-empty';
      empty.textContent = skills.length === 0
        ? '未扫描到可用 Skill，点击右上角「刷新」重试'
        : '没有符合当前筛选条件的 Skill';
      els.skillList.appendChild(empty);
      return;
    }

    for (const skill of filtered) {
      const isSelected = selectedSet.has(skill.id);
      const isPinned = pinnedSet.has(skill.id);

      const row = document.createElement('div');
      row.className = 'sp-row';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(isSelected));
      row.setAttribute('aria-disabled', String(!interactive));
      row.setAttribute('data-skill-id', skill.id);
      row.setAttribute('data-selected', String(isSelected));
      row.tabIndex = 0;

      row.addEventListener('click', () => {
        if (!interactive) return;
        void toggleSkillSelection(skill.id);
      });
      row.addEventListener('keydown', (e) => {
        if (e.target !== row) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!interactive) return;
          void toggleSkillSelection(skill.id);
        }
      });

      const checkbox = document.createElement('span');
      checkbox.className = 'sp-checkbox';
      checkbox.setAttribute('aria-hidden', 'true');
      checkbox.textContent = isSelected ? '✓' : '';

      const body = document.createElement('div');
      body.className = 'sp-row-body';

      const head = document.createElement('div');
      head.className = 'sp-row-head';

      const nameEl = document.createElement('span');
      nameEl.className = 'sp-skill-name';
      nameEl.textContent = skill.name;

      const sourceTag = document.createElement('span');
      sourceTag.className = 'sp-source-tag';
      sourceTag.setAttribute('data-source', skill.source);
      sourceTag.textContent = skill.pluginName
        ? `${SOURCE_LABELS[skill.source]} · ${skill.pluginName}`
        : SOURCE_LABELS[skill.source];

      head.append(nameEl, sourceTag);

      if (recentSet.has(skill.id)) {
        const recentTag = document.createElement('span');
        recentTag.className = 'sp-recent-tag';
        recentTag.textContent = '最近';
        head.appendChild(recentTag);
      }

      const descEl = document.createElement('p');
      descEl.className = 'sp-skill-desc';
      descEl.textContent = skill.description || '（无描述）';

      body.append(head, descEl);

      const actions = document.createElement('div');
      actions.className = 'sp-row-actions';

      const detailBtn = document.createElement('button');
      detailBtn.type = 'button';
      detailBtn.className = 'sp-row-action';
      detailBtn.disabled = !serverEnabled;
      detailBtn.textContent = '详情';
      detailBtn.setAttribute('aria-label', `查看 ${skill.name} 详情`);
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!serverEnabled) return;
        void openDetail(skill.id);
      });

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = 'sp-row-action sp-star';
      starBtn.disabled = !serverEnabled;
      starBtn.setAttribute('data-pinned', String(isPinned));
      starBtn.setAttribute('aria-label', isPinned ? `取消收藏 ${skill.name}` : `收藏 ${skill.name}`);
      starBtn.title = serverEnabled
        ? (isPinned ? '取消置顶收藏' : '置顶收藏')
        : '只读模式下不可修改收藏';
      starBtn.textContent = isPinned ? '★' : '☆';
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (!serverEnabled) return;
        void togglePin(skill.id);
      });

      actions.append(detailBtn, starBtn);
      row.append(checkbox, body, actions);
      els.skillList.appendChild(row);
    }
  }

  function renderAll(): void {
    els.searchClearBtn.hidden = searchQuery.length === 0;
    renderHeaderAndTrigger();
    renderSelectedPills();
    renderFilters();
    renderSkillList();
  }

  function mergeIncomingPreferences(incoming: UserPreferences, snapshotPrefVersion: number): void {
    // APP-05: Reject stale snapshots by BOTH local mutation version AND server revision counter
    const incomingRev = typeof incoming.revision === 'number' ? incoming.revision : -1;
    const staleByRevision = incomingRev >= 0 && confirmedPrefRevision >= 0 && incomingRev < confirmedPrefRevision;
    const acceptPinned = !staleByRevision && pendingPinnedSaves === 0 && snapshotPrefVersion === prefMutationVersion;
    const acceptFilter = !staleByRevision && pendingFilterSaves === 0 && snapshotPrefVersion === prefMutationVersion;

    const nextPinned = acceptPinned ? [...incoming.pinnedIds] : preferences.pinnedIds;
    const nextFilter = acceptFilter ? incoming.defaultFilter : preferences.defaultFilter;
    if (acceptPinned) confirmedPinnedIds = [...incoming.pinnedIds];
    if (acceptFilter) confirmedDefaultFilter = incoming.defaultFilter;
    if (!staleByRevision && incomingRev > confirmedPrefRevision) {
      confirmedPrefRevision = incomingRev;
    }

    preferences = {
      pinnedIds: nextPinned,
      recentIds: [...incoming.recentIds],
      defaultFilter: nextFilter,
      revision: Math.max(incomingRev, confirmedPrefRevision, 0),
    };
  }

  function applyListResult(
    result: ListSkillsResult,
    options: {
      fromHostResult?: boolean;
      preserveFilter?: boolean;
      snapshotPrefVersion: number;
      incomingQuery?: string;
      incomingSource?: FilterKey;
    },
  ): void {
    const previousWorkspace = workspacePath;
    const nextWorkspace = result.workspacePath !== undefined ? result.workspacePath : workspacePath;
    const workspaceChanged = previousWorkspace !== null && nextWorkspace !== previousWorkspace;

    skills = result.skills;
    workspacePath = nextWorkspace;
    mergeIncomingPreferences(result.preferences, options.snapshotPrefVersion);

    if (options.incomingQuery !== undefined) {
      searchQuery = options.incomingQuery;
      els.searchInput.value = searchQuery;
    }
    if (options.incomingSource !== undefined) {
      activeFilter = options.incomingSource;
      initializedFilter = true;
    } else if (!initializedFilter && !options.preserveFilter) {
      activeFilter = preferences.defaultFilter ?? 'all';
      initializedFilter = true;
    }

    // APP-02: Atomically clear/prune selections on workspace switch or canonical file path change
    let selectionInvalidated = false;
    if (workspaceChanged) {
      if (selectedIds.length > 0) {
        selectedIds = [];
        selectedFileMap.clear();
        selectionInvalidated = true;
      }
      detailSeq++;
      els.detailDrawer.hidden = true;
    } else if (selectedIds.length > 0) {
      const byId = new Map(skills.map(s => [s.id, s]));
      const nextSelected: string[] = [];
      const nextMap = new Map<string, string>();
      for (const id of selectedIds) {
        const current = byId.get(id);
        const prevFile = selectedFileMap.get(id);
        if (current && (!prevFile || current.skillFilePath === prevFile)) {
          nextSelected.push(id);
          nextMap.set(id, current.skillFilePath);
        } else {
          selectionInvalidated = true;
        }
      }
      selectedIds = nextSelected;
      selectedFileMap = nextMap;
    }

    if (selectionInvalidated) {
      selectionVersion++;
    }

    if (!canMutateViaServer()) {
      showBanner('只读模式：当前宿主未提供 serverTools 能力，仅支持浏览列表。', 'info');
    } else if (result.warnings.length > 0) {
      showBanner(`扫描提示：${result.warnings[0]}`, 'info');
    } else {
      showBanner('');
    }

    renderAll();

    if (selectionInvalidated) {
      void syncModelContext(selectionVersion);
    } else if (!canSelectAndAttach()) {
      setStatus('idle', '只读浏览模式');
    } else if (selectedIds.length === 0) {
      setStatus('idle', '未挂载 Skill（勾选后自动挂入下一条消息）');
    }

    if (options.fromHostResult && listIsPartialSubset && canMutateViaServer()) {
      void refreshSkills({ preserveFilter: true, silent: true });
    }
  }

  /**
   * APP-05 & STATE-02: Send incremental pinDelta mutations instead of full pinnedIds overwrites
   * and track server revision so stale snapshots or truncated lists can never delete pins.
   */
  async function enqueuePinDelta(id: string, action: 'pin' | 'unpin'): Promise<void> {
    if (!canMutateViaServer()) return;
    prefMutationVersion++;
    pendingPinnedSaves++;

    const run = pinSaveChain.then(async () => {
      try {
        const res = await bridge.callTool<PreferencesResult>('app_save_preferences', {
          pinDelta: { id, action },
        });
        confirmedPinnedIds = [...res.preferences.pinnedIds];
        if (typeof res.preferences.revision === 'number' && res.preferences.revision > confirmedPrefRevision) {
          confirmedPrefRevision = res.preferences.revision;
        }
        if (pendingPinnedSaves === 1) {
          preferences = {
            ...preferences,
            pinnedIds: [...confirmedPinnedIds],
            revision: confirmedPrefRevision >= 0 ? confirmedPrefRevision : preferences.revision,
          };
          renderFilters();
          renderSkillList();
        }
      } catch (err) {
        showBanner(`保存收藏失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        if (pendingPinnedSaves === 1) {
          preferences = {
            ...preferences,
            pinnedIds: [...confirmedPinnedIds],
          };
          renderFilters();
          renderSkillList();
        }
      } finally {
        pendingPinnedSaves = Math.max(0, pendingPinnedSaves - 1);
      }
    });
    pinSaveChain = run.then(() => undefined, () => undefined);
    await run;
  }

  async function persistDefaultFilter(filter: FilterKey): Promise<void> {
    if (!canMutateViaServer()) return;
    prefMutationVersion++;
    pendingFilterSaves++;
    const run = filterSaveChain.then(async () => {
      try {
        const res = await bridge.callTool<PreferencesResult>('app_save_preferences', {
          defaultFilter: filter,
        });
        confirmedDefaultFilter = res.preferences.defaultFilter;
        if (typeof res.preferences.revision === 'number' && res.preferences.revision > confirmedPrefRevision) {
          confirmedPrefRevision = res.preferences.revision;
        }
        if (pendingFilterSaves === 1) {
          preferences = {
            ...preferences,
            defaultFilter: confirmedDefaultFilter,
            revision: confirmedPrefRevision >= 0 ? confirmedPrefRevision : preferences.revision,
          };
        }
      } catch (err) {
        showBanner(`保存默认筛选失败：${err instanceof Error ? err.message : String(err)}`, 'error');
        if (pendingFilterSaves === 1) {
          preferences = {
            ...preferences,
            defaultFilter: confirmedDefaultFilter,
          };
        }
      } finally {
        pendingFilterSaves = Math.max(0, pendingFilterSaves - 1);
      }
    });
    filterSaveChain = run.then(() => undefined, () => undefined);
    await run;
  }

  async function togglePin(id: string): Promise<void> {
    if (!canMutateViaServer()) return;
    const exists = preferences.pinnedIds.includes(id);
    const action: 'pin' | 'unpin' = exists ? 'unpin' : 'pin';
    const optimisticPinned = exists
      ? preferences.pinnedIds.filter(x => x !== id)
      : [id, ...preferences.pinnedIds];
    preferences = { ...preferences, pinnedIds: optimisticPinned };
    renderFilters();
    renderSkillList();
    await enqueuePinDelta(id, action);
  }

  async function syncModelContext(expectedVersion = selectionVersion): Promise<SyncOutcome | null> {
    const seq = ++contextSeq;
    const targetWorkspace = workspacePath;

    if (selectedIds.length === 0) {
      if (capabilities.updateModelContext) {
        try {
          setStatus('syncing', '正在清空挂载...');
          await bridge.updateModelContext('');
          if (seq === contextSeq && expectedVersion === selectionVersion) {
            setStatus('idle', '已清空挂载');
          }
        } catch (err) {
          if (seq === contextSeq && expectedVersion === selectionVersion) {
            setStatus('error', '清空挂载失败');
            showBanner(err instanceof Error ? err.message : String(err), 'error');
          }
        }
      } else {
        setStatus('idle', canSelectAndAttach() ? '已清空选择' : '只读浏览模式');
      }
      return null;
    }

    if (!canMutateViaServer()) {
      setStatus('idle', '只读浏览模式');
      return null;
    }

    try {
      setStatus('syncing', `正在同步 ${selectedIds.length} 个 Skill...`);
      const args: Record<string, unknown> = { selectedIds: [...selectedIds] };
      if (targetWorkspace) args.workspacePath = targetWorkspace;

      const built = await bridge.callTool<BuildContextResult>('app_build_context', args);
      if (seq !== contextSeq || expectedVersion !== selectionVersion || targetWorkspace !== workspacePath) {
        return null;
      }

      preferences = {
        ...preferences,
        recentIds: [...built.preferences.recentIds],
      };
      renderSkillList();

      let contextSynced = !capabilities.updateModelContext;
      if (capabilities.updateModelContext) {
        await bridge.updateModelContext(built.contextText);
        if (seq !== contextSeq || expectedVersion !== selectionVersion || targetWorkspace !== workspacePath) {
          return null;
        }
        contextSynced = true;
        setStatus('synced', `已挂载 ${built.selectedIds.length} 个 Skill 到下一条消息`);
      } else {
        setStatus('idle', `已选 ${built.selectedIds.length} 个（此视图无上下文挂载能力）`);
      }
      showBanner('');
      return { built, contextSynced };
    } catch (err) {
      if (seq === contextSeq && expectedVersion === selectionVersion) {
        setStatus('error', '上下文挂载失败');
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      }
      return null;
    }
  }

  async function toggleSkillSelection(id: string): Promise<void> {
    if (!canSelectAndAttach() || isSending) return;
    if (selectedIds.includes(id)) {
      selectedIds = selectedIds.filter(x => x !== id);
      selectedFileMap.delete(id);
    } else {
      const skill = getSkillById(id);
      if (!skill) return;
      selectedIds = [...selectedIds, id];
      selectedFileMap.set(id, skill.skillFilePath);
    }
    selectionVersion++;
    renderHeaderAndTrigger();
    renderSelectedPills();
    renderSkillList();
    await syncModelContext(selectionVersion);
  }

  async function openDetail(id: string): Promise<void> {
    if (!canMutateViaServer()) return;
    const seq = ++detailSeq;
    const targetWorkspace = workspacePath;
    const skill = getSkillById(id);
    els.detailDrawer.hidden = false;
    els.detailTitle.textContent = skill ? skill.name : id;
    els.detailPath.textContent = skill ? skill.skillFilePath : '';
    els.detailExcerpt.textContent = '正在加载 SKILL.md 摘要...';

    try {
      const args: Record<string, unknown> = { id };
      if (targetWorkspace) args.workspacePath = targetWorkspace;
      const detail = await bridge.callTool<SkillDetailResult>('app_get_skill_detail', args);
      if (seq !== detailSeq || targetWorkspace !== workspacePath) return;
      els.detailTitle.textContent = `${detail.skill.name} (${SOURCE_LABELS[detail.skill.source]})`;
      els.detailPath.textContent = detail.skill.skillFilePath;
      els.detailExcerpt.textContent = detail.excerpt
        ? `${detail.excerpt}${detail.truncated ? '\n\n...（已截断，完整内容将在激活时由 Agent 读取）' : ''}`
        : '（SKILL.md 正文为空）';
    } catch (err) {
      if (seq !== detailSeq || targetWorkspace !== workspacePath) return;
      els.detailExcerpt.textContent = `加载详情失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function refreshSkills(
    options: { preserveFilter?: boolean; silent?: boolean } = {},
  ): Promise<void> {
    if (!canMutateViaServer() || pendingHostInput !== null) return;
    const myVersion = ++listVersion;
    const myRefreshId = myVersion;
    const startPrefVersion = prefMutationVersion;
    const targetWorkspace = workspacePath;

    if (!options.silent) {
      activeRefreshId = myRefreshId;
      els.refreshBtn.disabled = true;
      els.refreshBtn.textContent = '刷新中...';
    }

    try {
      const args: Record<string, unknown> = {};
      if (targetWorkspace) args.workspacePath = targetWorkspace;
      const res = await bridge.callTool<ListSkillsResult>('app_list_skills', args);
      if (myVersion !== listVersion) return;
      listIsPartialSubset = false;
      applyListResult(res, {
        preserveFilter: options.preserveFilter,
        snapshotPrefVersion: startPrefVersion,
      });
    } catch (err) {
      if (myVersion === listVersion && !options.silent) {
        showBanner(`刷新 Skills 失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (!options.silent && activeRefreshId === myRefreshId) {
        activeRefreshId = 0;
        els.refreshBtn.textContent = '↻ 刷新';
        els.refreshBtn.disabled = !canMutateViaServer() || pendingHostInput !== null;
      }
    }
  }

  async function handleQuickSend(): Promise<void> {
    if (isSending || selectedIds.length === 0 || !capabilities.serverTools || !capabilities.message) {
      return;
    }
    const sendVersion = selectionVersion;
    const sendWorkspace = workspacePath;
    isSending = true;
    renderHeaderAndTrigger();
    renderSelectedPills();

    try {
      const outcome = await syncModelContext(sendVersion);
      if (
        !outcome ||
        !outcome.contextSynced ||
        !outcome.built.quickSendPrompt ||
        selectionVersion !== sendVersion ||
        workspacePath !== sendWorkspace
      ) {
        return;
      }

      await bridge.sendMessage(outcome.built.quickSendPrompt);
      if (selectionVersion === sendVersion && workspacePath === sendWorkspace) {
        setStatus('synced', `已发送触发指令（${outcome.built.selectedIds.length} 个 Skill）`);
      }
    } catch (err) {
      if (selectionVersion === sendVersion && workspacePath === sendWorkspace) {
        setStatus('error', '触发发送失败');
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      }
    } finally {
      isSending = false;
      renderHeaderAndTrigger();
      renderSelectedPills();
    }
  }

  // Wire UI events
  els.triggerBtn.addEventListener('click', () => {
    dropdownOpen = !dropdownOpen;
    renderHeaderAndTrigger();
    if (dropdownOpen) {
      els.searchInput.focus();
    }
  });

  els.searchInput.addEventListener('input', () => {
    searchQuery = els.searchInput.value;
    els.searchClearBtn.hidden = searchQuery.length === 0;
    renderSkillList();
    if (searchQuery === '' && listIsPartialSubset && canMutateViaServer()) {
      void refreshSkills({ preserveFilter: true });
    }
  });

  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchQuery) {
      searchQuery = '';
      els.searchInput.value = '';
      els.searchClearBtn.hidden = true;
      renderSkillList();
      if (listIsPartialSubset && canMutateViaServer()) {
        void refreshSkills({ preserveFilter: true });
      }
    }
  });

  els.searchClearBtn.addEventListener('click', () => {
    searchQuery = '';
    els.searchInput.value = '';
    els.searchClearBtn.hidden = true;
    renderSkillList();
    if (listIsPartialSubset && canMutateViaServer()) {
      void refreshSkills({ preserveFilter: true });
    }
    els.searchInput.focus();
  });

  els.refreshBtn.addEventListener('click', () => {
    void refreshSkills();
  });

  els.detailCloseBtn.addEventListener('click', () => {
    els.detailDrawer.hidden = true;
  });

  els.clearBtn.addEventListener('click', () => {
    if (isSending || !canSelectAndAttach() || selectedIds.length === 0) return;
    selectedIds = [];
    selectedFileMap.clear();
    selectionVersion++;
    renderHeaderAndTrigger();
    renderSelectedPills();
    renderSkillList();
    void syncModelContext(selectionVersion);
  });

  els.sendBtn.addEventListener('click', () => {
    void handleQuickSend();
  });

  bridge.onToolInput((args) => {
    // APP-02, APP-03, APP-07: Isolate pending host input from committed state until onToolResult commits
    listVersion++;
    activeRefreshId = 0;
    els.refreshBtn.textContent = '↻ 刷新';

    const query = typeof args.query === 'string' ? args.query : undefined;
    const source = typeof args.source === 'string' ? (args.source as FilterKey) : undefined;
    const wasFilteredSubset = Boolean((query && query.trim().length > 0) || (source && source !== 'all'));

    pendingHostInput = {
      query,
      source,
      wasFilteredSubset,
      startedAtPrefVersion: prefMutationVersion,
    };
    renderHeaderAndTrigger();
    setStatus('syncing', '正在扫描本地 Skills...');
  });

  bridge.onToolResult((result) => {
    listVersion++;
    activeRefreshId = 0;
    els.refreshBtn.textContent = '↻ 刷新';

    const pending = pendingHostInput;
    pendingHostInput = null;
    const wasFilteredSubset = pending?.wasFilteredSubset ?? false;
    listIsPartialSubset = wasFilteredSubset;

    applyListResult(result, {
      fromHostResult: true,
      preserveFilter: wasFilteredSubset,
      snapshotPrefVersion: pending?.startedAtPrefVersion ?? prefMutationVersion,
      incomingQuery: pending?.query,
      incomingSource: pending?.source,
    });
  });

  bridge.onToolError((message) => {
    listVersion++;
    activeRefreshId = 0;
    pendingHostInput = null;
    els.refreshBtn.textContent = '↻ 刷新';
    renderAll();
    const text = `加载 Skills 失败：${message}`;
    setStatus('error', text);
    showBanner(text, 'error');
  });

  bridge.onToolCancelled((reason) => {
    listVersion++;
    activeRefreshId = 0;
    pendingHostInput = null;
    els.refreshBtn.textContent = '↻ 刷新';
    renderAll();
    const text = reason ? `扫描已取消：${reason}` : '本次 Skill 扫描已取消';
    setStatus('idle', text);
    showBanner(text, 'info');
  });

  if (bridge.onPreviewUpdate) {
    bridge.onPreviewUpdate(({ contextText, lastSentMessage }) => {
      els.previewContextPre.textContent = contextText || '（当前未挂载上下文）';
      els.previewMessagePre.textContent = lastSentMessage || '（尚未点击一键触发）';
    });
  }

  return {
    async start(): Promise<void> {
      setStatus('syncing', '正在连接 Antigravity 宿主...');
      try {
        capabilities = await bridge.connect();
        els.previewInspector.hidden = !capabilities.isPreviewMode;
        if (!canMutateViaServer()) {
          showBanner('只读模式：当前宿主未提供 serverTools 能力，仅支持浏览列表。', 'info');
        }
        renderAll();
        // APP-04: Also hydrate full list if a pre-filtered result arrived BEFORE connect() resolved
        if (capabilities.serverTools && !capabilities.isPreviewMode) {
          if (skills.length === 0) {
            await refreshSkills();
          } else if (listIsPartialSubset) {
            await refreshSkills({ preserveFilter: true, silent: true });
          }
        }
      } catch (err) {
        setStatus('error', '宿主连接失败');
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      }
    },
  };
}
