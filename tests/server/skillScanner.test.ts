import { mkdir, realpath, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { scanSkills } from '../../src/server/skillScanner.js';
import { useTempDirectory, writeSkill } from './fixture.js';

const temp = useTempDirectory();

it('discovers all sources, walks to the nearest git marker and orders duplicates deterministically', async () => {
  const repo = path.join(temp(), 'repo');
  const nested = path.join(repo, 'packages', 'app');
  const homeDir = path.join(temp(), 'home');
  const config = path.join(homeDir, '.gemini', 'config');
  const builtin = path.join(homeDir, '.gemini', 'antigravity', 'builtin', 'skills');
  const metadata = (name: string) => `---\nname: "${name}"\ndescription: |-\n  one\n  two\n---\n# Body`;
  await mkdir(nested, { recursive: true });
  await writeFile(path.join(repo, '.git'), 'gitdir: ../actual-git-dir');
  await writeSkill(path.join(temp(), '.agents', 'skills'), 'outside-repo', metadata('outside'));
  await writeSkill(path.join(nested, '.agents', 'skills'), 'z-winner', metadata('Ｒeview'));
  await writeSkill(path.join(nested, '.agent', 'skills'), 'shadow', metadata('review'));
  await writeSkill(path.join(repo, '_agents', 'skills'), 'legacy', '# Missing metadata');
  await writeSkill(path.join(repo, '_agent', 'skills'), 'ancestor', metadata('ancestor'));
  await writeSkill(path.join(config, 'skills'), 'duplicate', metadata('REVIEW'));
  await writeSkill(path.join(config, 'skills'), 'global', metadata('global'));
  await writeSkill(path.join(config, 'plugins', 'z-plugin', 'skills'), 'duplicate', metadata('review'));
  await writeSkill(path.join(config, 'plugins', 'z-plugin', 'skills'), 'tie', metadata('plug'));
  await writeSkill(path.join(config, 'plugins', 'a-plugin', 'skills'), 'winner', metadata('plug'));
  await writeSkill(builtin, 'duplicate', metadata('review'));
  await writeSkill(builtin, 'standard', metadata('standard'));
  await writeSkill(builtin, 'plugin-duplicate', metadata('plug'));
  await writeSkill(builtin, 'global-duplicate', metadata('global'));

  const visible = (await scanSkills({ workspacePath: nested, homeDir })).skills.map(entry => entry.skill);
  expect(visible.map(skill => skill.id)).toEqual([
    'workspace:review', 'workspace:legacy', 'workspace:ancestor', 'global:global',
    'plugin:a-plugin/plug', 'builtin:standard',
  ]);
  expect(visible[0]).toMatchObject({ description: 'one two', source: 'workspace' });
  expect(visible[4].pluginName).toBe('a-plugin');

  const all = await scanSkills({ workspacePath: nested, homeDir, includeShadowed: true });
  expect(all.workspacePath).toBe(await realpath(nested));
  expect(all.warnings).toEqual([]);
  const shadowed = all.skills.map(entry => entry.skill).filter(skill => skill.shadowed);
  expect(shadowed.map(skill => [skill.source, skill.shadowedBy])).toEqual([
    ['workspace', 'workspace'], ['global', 'workspace'], ['plugin', 'workspace'], ['plugin', 'plugin'],
    ['builtin', 'workspace'], ['builtin', 'global'], ['builtin', 'plugin'],
  ]);
  expect(new Set(all.skills.map(entry => entry.skill.id)).size).toBe(all.skills.length);
  expect((await scanSkills({ workspacePath: nested, homeDir, includeShadowed: true })).skills).toEqual(all.skills);
});

it('deduplicates realpath aliases and rejects links to files outside skill roots', async () => {
  const workspacePath = path.join(temp(), 'workspace');
  const homeDir = path.join(temp(), 'home');
  const roots = path.join(workspacePath, '.agents', 'skills');
  const global = path.join(homeDir, '.gemini', 'config', 'skills');
  const approved = await writeSkill(global, 'original', '# Allowed');
  const outside = await writeSkill(temp(), 'private', '# Secret');
  await mkdir(roots, { recursive: true });
  await symlink(path.dirname(approved), path.join(roots, 'alias'), 'junction');
  await symlink(path.dirname(outside), path.join(roots, 'escape'), 'junction');
  await symlink(path.dirname(approved), path.join(global, 'same-root-alias'), 'junction');
  await symlink(temp(), path.join(workspacePath, '_agents'), 'junction');
  const result = await scanSkills({ workspacePath, homeDir, includeShadowed: true });
  expect(result.skills.map(({ skill }) => [skill.source, skill.skillFilePath])).toEqual([['workspace', await realpath(approved)]]);
  expect(result.warnings.join('\n')).toContain('escape');
  expect(result.skills[0].body).toBe('# Allowed');
});

it('keeps a non-git workspace local and reports missing explicit workspaces', async () => {
  const workspacePath = path.join(temp(), 'parent', 'cwd');
  const homeDir = path.join(temp(), 'missing-home');
  await mkdir(workspacePath, { recursive: true });
  await writeSkill(path.join(temp(), 'parent', '.agents', 'skills'), 'excluded', 'hi');
  await writeSkill(path.join(workspacePath, '.agents', 'skills'), 'local', 'hi');
  expect((await scanSkills({ workspacePath, homeDir })).skills.map(entry => entry.skill.name)).toEqual(['local']);
  const invalid = await scanSkills({ workspacePath: path.join(workspacePath, 'missing'), homeDir });
  expect(invalid).toMatchObject({ skills: [], workspacePath: null });
  expect(invalid.warnings).toHaveLength(1);
});
