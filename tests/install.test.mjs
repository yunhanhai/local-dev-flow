import assert from 'node:assert/strict';
import { lstat, rm, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { installSkill, projectTarget } from '../scripts/install.mjs';
import { uninstallSkill } from '../scripts/uninstall.mjs';

const scratch = fileURLToPath(new URL('../scratch/', import.meta.url));
await mkdir(scratch, { recursive: true });
const workspace = await mkdtemp(join(scratch, 'install-tests-'));
test.after(() => rm(workspace, { recursive: true, force: true }));

async function fixture(name) {
  const root = join(workspace, name);
  const source = join(root, 'source');
  const target = join(root, 'codex', 'skills', 'local-dev-flow');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'SKILL.md'), '---\nname: local-dev-flow\ndescription: fixture\n---\n');
  return { root, source, target };
}

test('links source files and repeated install preserves existing content', async () => {
  const { source, target } = await fixture('install');
  assert.equal((await installSkill(source, target)).status, 'installed');
  assert.equal((await lstat(target)).isSymbolicLink(), true);
  assert.equal(await realpath(target), await realpath(source));
  await writeFile(join(source, 'user-note.txt'), 'keep');
  assert.equal((await installSkill(source, target)).status, 'already-installed');
  assert.equal(await readFile(join(target, 'user-note.txt'), 'utf8'), 'keep');
});

test('refuses an existing directory without overwriting files', async () => {
  const { source, target } = await fixture('directory-conflict');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'SKILL.md'), 'user content');
  await assert.rejects(installSkill(source, target), /安装位置已存在/);
  assert.equal(await readFile(join(target, 'SKILL.md'), 'utf8'), 'user content');
});

test('refuses a link to a different source', async () => {
  const { root, source, target } = await fixture('link-conflict');
  const other = join(root, 'other');
  await mkdir(other);
  await mkdir(join(root, 'codex', 'skills'), { recursive: true });
  await symlink(other, target, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(installSkill(source, target), /安装位置已存在/);
  assert.equal(await realpath(target), await realpath(other));
});

test('refuses a broken link rather than replacing it', async () => {
  const { root, source, target } = await fixture('broken-link');
  const missing = join(root, 'missing');
  await mkdir(join(root, 'codex', 'skills'), { recursive: true });
  await symlink(missing, target, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(installSkill(source, target), /安装位置已存在/);
  assert.equal((await lstat(target)).isSymbolicLink(), true);
});

test('missing source does not create an installation directory', async () => {
  const { root, target } = await fixture('missing-source');
  await assert.rejects(installSkill(join(root, 'absent'), target), { code: 'ENOENT' });
  await assert.rejects(lstat(join(root, 'codex')), { code: 'ENOENT' });
});

test('project targeting defaults to cwd and rejects ambiguous options', () => {
  const root = join(workspace, 'target');
  assert.equal(projectTarget([], root), join(root, '.agents', 'skills', 'local-dev-flow'));
  assert.equal(projectTarget(['--project', 'nested project'], root), join(root, 'nested project', '.agents', 'skills', 'local-dev-flow'));
  assert.equal(projectTarget(['--host', 'claude'], root), join(root, '.claude', 'skills', 'local-dev-flow'));
  assert.equal(projectTarget(['--host', 'claude-code'], root), join(root, '.claude', 'skills', 'local-dev-flow'));
  assert.throws(() => projectTarget(['--global'], root), /用法/);
  assert.throws(() => projectTarget(['--project'], root), /用法/);
  assert.throws(() => projectTarget(['--project', '--global'], root), /用法/);
  assert.throws(() => projectTarget(['--host', 'unknown'], root), /宿主必须/);
});

test('uninstall removes only the matching link and can be repeated', async () => {
  const { source, target } = await fixture('uninstall');
  await installSkill(source, target);
  const original = await readFile(join(source, 'SKILL.md'), 'utf8');
  assert.equal((await uninstallSkill(source, target)).status, 'uninstalled');
  assert.equal(await readFile(join(source, 'SKILL.md'), 'utf8'), original);
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  assert.equal((await uninstallSkill(source, target)).status, 'not-installed');
});

test('uninstall preserves real directories and foreign links', async () => {
  const { root, source, target } = await fixture('uninstall-conflicts');
  await mkdir(target, { recursive: true });
  await writeFile(join(target, 'keep.txt'), 'keep');
  await assert.rejects(uninstallSkill(source, target), /不是目录链接/);
  assert.equal(await readFile(join(target, 'keep.txt'), 'utf8'), 'keep');
  const other = join(root, 'other');
  const link = join(root, 'foreign-link');
  await mkdir(other);
  await symlink(other, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(uninstallSkill(source, link), /不指向本仓库/);
  assert.equal(await realpath(link), await realpath(other));
});

test('CLI installs and uninstalls in a named project without touching configured Codex home', async () => {
  const root = join(workspace, 'cli 项目');
  const userDirectory = join(workspace, 'sentinel-codex-home');
  await mkdir(root);
  const install = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url));
  const uninstall = fileURLToPath(new URL('../scripts/uninstall.mjs', import.meta.url));
  const env = { ...process.env, CODEX_HOME: userDirectory };
  const run = (script, args) => JSON.parse(execFileSync(process.execPath, [script, ...args], { cwd: workspace, env, encoding: 'utf8' }));
  assert.equal(run(install, ['--project', root]).status, 'installed');
  const target = join(root, '.agents', 'skills', 'local-dev-flow');
  assert.equal((await lstat(target)).isSymbolicLink(), true);
  assert.equal(run(install, ['--project', root]).status, 'already-installed');
  assert.equal(run(uninstall, ['--project', root]).status, 'uninstalled');
  await assert.rejects(lstat(target), { code: 'ENOENT' });
  await assert.rejects(lstat(userDirectory), { code: 'ENOENT' });
});

test('CLI can install and uninstall a project-scoped Claude Code link', async () => {
  const root = join(workspace, 'claude 项目');
  await mkdir(root);
  const install = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url));
  const uninstall = fileURLToPath(new URL('../scripts/uninstall.mjs', import.meta.url));
  const run = (script, args) => JSON.parse(execFileSync(process.execPath, [script, ...args], { cwd: workspace, encoding: 'utf8' }));
  assert.equal(run(install, ['--project', root, '--host', 'claude']).status, 'installed');
  const target = join(root, '.claude', 'skills', 'local-dev-flow');
  assert.equal((await lstat(target)).isSymbolicLink(), true);
  assert.equal(run(uninstall, ['--project', root, '--host', 'claude']).status, 'uninstalled');
  await assert.rejects(lstat(target), { code: 'ENOENT' });
});

test('CLI refuses a missing project without creating its tree', async () => {
  const root = join(workspace, 'missing project');
  const install = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [install, '--project', root], {
    cwd: workspace, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }), error => error.status === 1);
  await assert.rejects(lstat(root), { code: 'ENOENT' });
});

test('uninstall refuses a broken link and leaves it for explicit repair', async () => {
  const { root, source, target } = await fixture('uninstall-broken');
  await mkdir(join(root, 'codex', 'skills'), { recursive: true });
  await symlink(join(root, 'missing'), target, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(uninstallSkill(source, target), { code: 'ENOENT' });
  assert.equal((await lstat(target)).isSymbolicLink(), true);
});
