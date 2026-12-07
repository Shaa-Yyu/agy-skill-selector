import { mkdir, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import {
  MAX_METADATA_READ_BYTES,
  readSkillDetail,
  safeReadVerifiedSkillFile,
  scanSkills,
} from '../../src/server/skillScanner.js';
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

it('SEC-01: rejects skill read if an intermediate directory is swapped to an outside junction before open', async () => {
  const trustedRoot = path.join(temp(), 'trusted-root');
  const outsideDir = path.join(temp(), 'outside-secret');
  const skillFile = await writeSkill(trustedRoot, 'victim', '# Safe');
  await writeSkill(outsideDir, 'evil', '# Stolen Secret');
  const canonicalRoot = await realpath(trustedRoot);
  const victimDir = path.dirname(skillFile);

  const read = await safeReadVerifiedSkillFile(
    skillFile,
    [canonicalRoot],
    4_096,
    {
      afterPreVerifyBeforeOpen: async () => {
        // Simulate concurrent intermediate directory swap before open()
        await rename(victimDir, path.join(temp(), 'moved-victim'));
        await symlink(path.join(outsideDir, 'evil'), victimDir, 'junction');
      },
    },
  );
  expect(read).toBeNull();
});

it('SEC-02: stops upward .git discovery at authorizedWorkspaceRoot boundary', async () => {
  const repo = path.join(temp(), 'mono-repo');
  const authorizedSubdir = path.join(repo, 'packages', 'allowed');
  const nestedCwd = path.join(authorizedSubdir, 'src');
  const homeDir = path.join(temp(), 'empty-home');
  await mkdir(nestedCwd, { recursive: true });
  await writeFile(path.join(repo, '.git'), 'gitdir: ../fake');
  await writeSkill(path.join(repo, '.agents', 'skills'), 'parent-secret', '---\nname: Parent Secret\n---\n# Parent');
  await writeSkill(path.join(authorizedSubdir, '.agents', 'skills'), 'allowed-skill', '---\nname: Allowed Skill\n---\n# Allowed');

  const scanned = await scanSkills({
    workspacePath: nestedCwd,
    authorizedWorkspaceRoot: authorizedSubdir,
    homeDir,
  });
  expect(scanned.skills.map(s => s.skill.name)).toEqual(['Allowed Skill']);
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

it('SEC-03: bounds file reads, enforces candidate and total byte budgets, and loads details on demand', async () => {
  const workspacePath = path.join(temp(), 'bounded-ws');
  const homeDir = path.join(temp(), 'empty-home');
  const skillsDir = path.join(workspacePath, '.agents', 'skills');
  const hugeBody = '# Huge\n' + 'A'.repeat(200_000);
  await writeSkill(skillsDir, 'huge-skill', `---\nname: Huge Skill\ndescription: Very large body\n---\n${hugeBody}`);
  for (let i = 0; i < 4; i++) {
    await writeSkill(skillsDir, `extra-${i}`, `---\nname: Extra ${i}\ndescription: Desc ${i}\n---\nBody ${i}`);
  }

  const cappedBySkills = await scanSkills({ workspacePath, homeDir, maxSkills: 3 });
  expect(cappedBySkills.skills).toHaveLength(3);
  expect(cappedBySkills.warnings.join('\n')).toContain('capped at 3');

  const cappedByCandidates = await scanSkills({ workspacePath, homeDir, maxCandidates: 2 });
  expect(cappedByCandidates.skills.length).toBeLessThanOrEqual(2);
  expect(cappedByCandidates.warnings.join('\n')).toContain('candidate budget reached');

  const cappedByBytes = await scanSkills({ workspacePath, homeDir, maxTotalReadBytes: 1_024 });
  expect(cappedByBytes.warnings.join('\n')).toContain('read budget reached');

  const full = await scanSkills({ workspacePath, homeDir });
  const hugeEntry = full.skills.find(s => s.skill.name === 'Huge Skill');
  expect(hugeEntry).toBeDefined();
  expect(hugeEntry!.body.length).toBeLessThanOrEqual(MAX_METADATA_READ_BYTES);

  const detail = await readSkillDetail(hugeEntry!.skill, full.trustedRoots, 4_000);
  expect(detail).not.toBeNull();
  expect(detail!.excerpt).toBe(hugeBody.slice(0, 4_000));
  expect(detail!.truncated).toBe(true);
  expect(detail!.bodyLength).toBeGreaterThan(100_000);
});
