import './styles.css';
import { createHostBridge } from './hostBridge.js';
import { createSkillPickerController, type SkillPickerElements } from './ui.js';

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) {
    throw new Error(`Missing required Skill Picker DOM element: #${id}`);
  }
  return node as T;
}

const elements: SkillPickerElements = {
  countBadge: getRequiredElement('sp-count-badge'),
  refreshBtn: getRequiredElement<HTMLButtonElement>('sp-refresh-btn'),
  triggerBtn: getRequiredElement<HTMLButtonElement>('sp-trigger-btn'),
  triggerLabel: getRequiredElement('sp-trigger-label'),
  selectedPills: getRequiredElement('sp-selected-pills'),
  popover: getRequiredElement('sp-popover'),
  searchInput: getRequiredElement<HTMLInputElement>('sp-search-input'),
  searchClearBtn: getRequiredElement<HTMLButtonElement>('sp-search-clear'),
  filtersBar: getRequiredElement('sp-filters-bar'),
  skillList: getRequiredElement('sp-skill-list'),
  detailDrawer: getRequiredElement('sp-detail-drawer'),
  detailTitle: getRequiredElement('sp-detail-title'),
  detailPath: getRequiredElement('sp-detail-path'),
  detailExcerpt: getRequiredElement('sp-detail-excerpt'),
  detailCloseBtn: getRequiredElement<HTMLButtonElement>('sp-detail-close'),
  banner: getRequiredElement('sp-banner'),
  previewInspector: getRequiredElement('sp-preview-inspector'),
  previewContextPre: getRequiredElement('sp-preview-context'),
  previewMessagePre: getRequiredElement('sp-preview-message'),
  statusDot: getRequiredElement('sp-status-dot'),
  statusText: getRequiredElement('sp-status-text'),
  clearBtn: getRequiredElement<HTMLButtonElement>('sp-clear-btn'),
  sendBtn: getRequiredElement<HTMLButtonElement>('sp-send-btn'),
};

const bridge = createHostBridge();
const controller = createSkillPickerController(bridge, elements);
void controller.start();
