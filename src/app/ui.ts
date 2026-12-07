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
  let workspacePath: string | null = null;
  let activeFilter: FilterKey = 'all';
  let searchQuery = '';
  let dropdownOpen = true;
  let selectedIds: string[] = [];
  let lastQuickSendPrompt = '';
  let initializedFilter = false;

  // Monotonic sequence counters to prevent stale async responses from clobbering newer state
  let listSeq = 0;
  let contextSeq = 0;
  let detailSeq = 0;
  let prefSeq = 0;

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
    els.countBadge.textContent = count > 0 ? `已选 ${count} 个` : `${skills.length} 个可用`;
    els.countBadge.setAttribute('data-active', String(count > 0));

    els.triggerBtn.setAttribute('aria-expanded', String(dropdownOpen));
    els.popover.hidden = !dropdownOpen;

    if (count === 0) {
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

    els.clearBtn.disabled = count === 0;
    els.sendBtn.hidden = !capabilities.message;
    els.sendBtn.disabled = count === 0;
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
        void persistPreferences({ defaultFilter: tab.key });
      });
      els.filtersBar.appendChild(btn);
    }
  }

  function renderSkillList(): void {
    const filtered = getFilteredSkills();
    const selectedSet = new Set(selectedIds);
    const pinnedSet = new Set(preferences.pinnedIds);
    const recentSet = new Set(preferences.recentIds.slice(0, 5));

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
      row.setAttribute('data-skill-id', skill.id);
      row.setAttribute('data-selected', String(isSelected));
      row.tabIndex = 0;

      row.addEventListener('click', () => {
        void toggleSkillSelection(skill.id);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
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
      detailBtn.textContent = '详情';
      detailBtn.setAttribute('aria-label', `查看 ${skill.name} 详情`);
      detailBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void openDetail(skill.id);
      });

      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = 'sp-row-action sp-star';
      starBtn.setAttribute('data-pinned', String(isPinned));
      starBtn.setAttribute('aria-label', isPinned ? `取消收藏 ${skill.name}` : `收藏 ${skill.name}`);
      starBtn.title = isPinned ? '取消置顶收藏' : '置顶收藏';
      starBtn.textContent = isPinned ? '★' : '☆';
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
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

  function applyListResult(result: ListSkillsResult): void {
    skills = result.skills;
    preferences = result.preferences;
    if (result.workspacePath !== undefined) {
      workspacePath = result.workspacePath;
    }

    if (!initializedFilter) {
      activeFilter = preferences.defaultFilter ?? 'all';
      initializedFilter = true;
    }

    // Prune any selected IDs that disappeared after a refresh
    const available = new Set(skills.map(s => s.id));
    const pruned = selectedIds.filter(id => available.has(id));
    const selectionChanged = pruned.length !== selectedIds.length;
    selectedIds = pruned;

    if (result.warnings.length > 0) {
      showBanner(`扫描提示：${result.warnings[0]}`, 'info');
    } else {
      showBanner('');
    }

    renderAll();

    if (selectionChanged) {
      void syncModelContext();
    } else if (selectedIds.length === 0) {
      setStatus('idle', '未挂载 Skill（勾选后自动挂入下一条消息）');
    }
  }

  async function persistPreferences(patch: Partial<UserPreferences>): Promise<void> {
    if (!capabilities.serverTools) return;
    const seq = ++prefSeq;
    try {
      const res = await bridge.callTool<PreferencesResult>('app_save_preferences', patch);
      if (seq === prefSeq) {
        preferences = res.preferences;
        renderFilters();
        renderSkillList();
      }
    } catch (err) {
      showBanner(`保存偏好失败：${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }

  async function togglePin(id: string): Promise<void> {
    const exists = preferences.pinnedIds.includes(id);
    const nextPinned = exists
      ? preferences.pinnedIds.filter(x => x !== id)
      : [id, ...preferences.pinnedIds];
    preferences = { ...preferences, pinnedIds: nextPinned };
    renderFilters();
    renderSkillList();
    await persistPreferences({ pinnedIds: nextPinned });
  }

  async function syncModelContext(): Promise<BuildContextResult | null> {
    const seq = ++contextSeq;
    if (selectedIds.length === 0) {
      lastQuickSendPrompt = '';
      if (capabilities.updateModelContext) {
        try {
          setStatus('syncing', '正在清空挂载...');
          await bridge.updateModelContext('');
          if (seq === contextSeq) {
            setStatus('idle', '已清空挂载');
          }
        } catch (err) {
          if (seq === contextSeq) {
            setStatus('error', '清空挂载失败');
            showBanner(err instanceof Error ? err.message : String(err), 'error');
          }
        }
      } else {
        setStatus('idle', '当前视图不支持自动挂载上下文');
      }
      return null;
    }

    try {
      setStatus('syncing', `正在同步 ${selectedIds.length} 个 Skill...`);
      const args: Record<string, unknown> = { selectedIds: [...selectedIds] };
      if (workspacePath) args.workspacePath = workspacePath;

      const built = await bridge.callTool<BuildContextResult>('app_build_context', args);
      if (seq !== contextSeq) return null;

      preferences = built.preferences;
      lastQuickSendPrompt = built.quickSendPrompt;
      renderSkillList();

      if (capabilities.updateModelContext) {
        await bridge.updateModelContext(built.contextText);
        if (seq !== contextSeq) return null;
        setStatus('synced', `已挂载 ${built.selectedIds.length} 个 Skill 到下一条消息`);
      } else {
        setStatus('idle', `已选 ${built.selectedIds.length} 个（此视图无上下文挂载能力）`);
      }
      showBanner('');
      return built;
    } catch (err) {
      if (seq === contextSeq) {
        setStatus('error', '上下文挂载失败');
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      }
      return null;
    }
  }

  async function toggleSkillSelection(id: string): Promise<void> {
    if (selectedIds.includes(id)) {
      selectedIds = selectedIds.filter(x => x !== id);
    } else {
      selectedIds = [...selectedIds, id];
    }
    renderHeaderAndTrigger();
    renderSelectedPills();
    renderSkillList();
    await syncModelContext();
  }

  async function openDetail(id: string): Promise<void> {
    const seq = ++detailSeq;
    const skill = getSkillById(id);
    els.detailDrawer.hidden = false;
    els.detailTitle.textContent = skill ? skill.name : id;
    els.detailPath.textContent = skill ? skill.skillFilePath : '';
    els.detailExcerpt.textContent = '正在加载 SKILL.md 摘要...';

    try {
      const args: Record<string, unknown> = { id };
      if (workspacePath) args.workspacePath = workspacePath;
      const detail = await bridge.callTool<SkillDetailResult>('app_get_skill_detail', args);
      if (seq !== detailSeq) return;
      els.detailTitle.textContent = `${detail.skill.name} (${SOURCE_LABELS[detail.skill.source]})`;
      els.detailPath.textContent = detail.skill.skillFilePath;
      els.detailExcerpt.textContent = detail.excerpt
        ? `${detail.excerpt}${detail.truncated ? '\n\n...（已截断，完整内容将在激活时由 Agent 读取）' : ''}`
        : '（SKILL.md 正文为空）';
    } catch (err) {
      if (seq !== detailSeq) return;
      els.detailExcerpt.textContent = `加载详情失败：${err instanceof Error ? err.message : String(err)}`;
    }
  }

  async function refreshSkills(): Promise<void> {
    if (!capabilities.serverTools) return;
    const seq = ++listSeq;
    els.refreshBtn.disabled = true;
    els.refreshBtn.textContent = '刷新中...';
    try {
      const args: Record<string, unknown> = {};
      if (workspacePath) args.workspacePath = workspacePath;
      const res = await bridge.callTool<ListSkillsResult>('app_list_skills', args);
      if (seq === listSeq) {
        applyListResult(res);
      }
    } catch (err) {
      if (seq === listSeq) {
        showBanner(`刷新 Skills 失败：${err instanceof Error ? err.message : String(err)}`, 'error');
      }
    } finally {
      if (seq === listSeq) {
        els.refreshBtn.disabled = false;
        els.refreshBtn.textContent = '↻ 刷新';
      }
    }
  }

  async function handleQuickSend(): Promise<void> {
    if (selectedIds.length === 0 || !capabilities.message) return;
    els.sendBtn.disabled = true;
    try {
      const built = await syncModelContext();
      const prompt = built?.quickSendPrompt || lastQuickSendPrompt;
      if (!prompt) return;
      await bridge.sendMessage(prompt);
      setStatus('synced', `已发送触发指令（${selectedIds.length} 个 Skill）`);
    } catch (err) {
      setStatus('error', '触发发送失败');
      showBanner(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      els.sendBtn.disabled = selectedIds.length === 0;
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
  });

  els.searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && searchQuery) {
      searchQuery = '';
      els.searchInput.value = '';
      els.searchClearBtn.hidden = true;
      renderSkillList();
    }
  });

  els.searchClearBtn.addEventListener('click', () => {
    searchQuery = '';
    els.searchInput.value = '';
    els.searchClearBtn.hidden = true;
    renderSkillList();
    els.searchInput.focus();
  });

  els.refreshBtn.addEventListener('click', () => {
    void refreshSkills();
  });

  els.detailCloseBtn.addEventListener('click', () => {
    els.detailDrawer.hidden = true;
  });

  els.clearBtn.addEventListener('click', () => {
    if (selectedIds.length === 0) return;
    selectedIds = [];
    renderHeaderAndTrigger();
    renderSelectedPills();
    renderSkillList();
    void syncModelContext();
  });

  els.sendBtn.addEventListener('click', () => {
    void handleQuickSend();
  });

  bridge.onToolInput((args) => {
    if (typeof args.workspacePath === 'string' && args.workspacePath) {
      workspacePath = args.workspacePath;
    }
    if (typeof args.query === 'string') {
      searchQuery = args.query;
      els.searchInput.value = args.query;
    }
    if (typeof args.source === 'string') {
      activeFilter = args.source as FilterKey;
      initializedFilter = true;
    }
    setStatus('syncing', '正在扫描本地 Skills...');
  });

  bridge.onToolResult((result) => {
    applyListResult(result);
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
        renderAll();
        // If no initial tool result arrived yet (e.g. reopened pane), proactively scan
        if (skills.length === 0 && capabilities.serverTools && !capabilities.isPreviewMode) {
          await refreshSkills();
        }
      } catch (err) {
        setStatus('error', '宿主连接失败');
        showBanner(err instanceof Error ? err.message : String(err), 'error');
      }
    },
  };
}
