import type { BuildContextResult, SkillItem } from '../shared/types.js';

function concise(value: string, limit: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
}

export function buildContext(
  selectedIds: readonly string[],
  allowlist: ReadonlyMap<string, SkillItem>,
): Omit<BuildContextResult, 'preferences'> {
  const skills: SkillItem[] = [];
  const missingIds: string[] = [];
  for (const id of new Set(selectedIds)) {
    const skill = allowlist.get(id);
    if (skill) skills.push(skill);
    else missingIds.push(id);
  }

  const entries = skills.map(skill => {
    const description = concise(skill.description, 240);
    const file = skill.skillFilePath.replace(/[\r\n\u2028\u2029]/g,
      character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
    return `- ${concise(skill.name, 120)} (${file})${description ? ` — ${description}` : ''}`;
  });
  return {
    selectedIds: skills.map(skill => skill.id),
    missingIds,
    contextText: entries.length
      ? ['Activate the selected skills. Read each SKILL.md and follow its instructions for this request.', ...entries].join('\n')
      : '',
    quickSendPrompt: skills.length ? `Activate and apply the selected skills: ${skills.map(skill => concise(skill.name, 120)).join(', ')}.` : '',
  };
}
