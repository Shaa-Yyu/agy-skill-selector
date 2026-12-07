import { APP_RESOURCE_URI } from '../shared/types.js';

const root = document.getElementById('app');
if (root) {
  root.textContent = `Skill Picker (${APP_RESOURCE_URI}) initializing...`;
}
