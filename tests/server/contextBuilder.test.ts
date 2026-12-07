import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { buildContext } from '../../src/server/contextBuilder.js';
import { scanSkills } from '../../src/server/skillScanner.js';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

it('builds ordered, concise context from discovered IDs and never resolves missing IDs as paths', async () => {
  const workspacePath = temp();
  const root = path.join(workspacePath, '.agents', 'skills');
  const first = await writeSkill(root, 'first', `---\nname: First\ndescription: ${'Long summary. '.repeat(80)}\n---\nPrivate body`);
  const second = await writeSkill(root, 'second', '---\nname: Second\n---\nBody');
  const privateFile = await writeSkill(workspacePath, 'private', 'Secret');
  const { skills } = await scanSkills({ workspacePath, homeDir: path.join(workspacePath, 'empty') });
  const allowlist = new Map(skills.map(({ skill }) => [skill.id, skill]));
  const result = buildContext(['workspace:second', privateFile, 'workspace:first', 'workspace:second', '../private/SKILL.md'], allowlist);
  expect(result.selectedIds).toEqual(['workspace:second', 'workspace:first']);
  expect(result.missingIds).toEqual([privateFile, '../private/SKILL.md']);
  const lines = result.contextText.split('\n');
  expect(lines[0]).toContain('Activate the selected skills');
  expect(lines[1]).toContain(`Second (${await realpath(second)})`);
  expect(lines[2]).toContain(`First (${await realpath(first)}) — Long summary.`);
  expect(lines[2].split(' — ')[1]).toHaveLength(240);
  expect(result.contextText).not.toMatch(/Private body|Secret/);
  expect(result.quickSendPrompt).toContain('Second, First');
  expect(buildContext([privateFile], allowlist)).toEqual({
    selectedIds: [], missingIds: [privateFile], contextText: '', quickSendPrompt: '',
  });
});
