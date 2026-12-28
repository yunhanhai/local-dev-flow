import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectStorage, parseArgs, renderReport } from '../skills/local-dev-flow/scripts/storage-report.mjs';

function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

async function fixture(t) {
  const scratch = fileURLToPath(new URL('../scratch/', import.meta.url));
  await mkdir(scratch, { recursive: true });
  const root = await mkdtemp(join(scratch, 'review-tests-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'main');
  git(root, 'init', '--initial-branch=main', project);
  await writeFile(join(project, 'source'), 'hello');
  await writeFile(join(project, '.gitignore'), '*.tmp\n');
  git(project, 'add', '.');
  git(project, 'commit', '-m', 'initial');
  git(project, 'remote', 'add', 'origin', 'https://example.invalid/repo.git');
  git(project, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  const add = (name, ...args) => {
    const path = join(root, name);
    git(project, 'worktree', 'add', ...args, path, 'HEAD');
    return path;
  };
  return { project, add, root, review: opts => inspectStorage({ project, review: true, ...opts }) };
}

function entry(report, path) {
  return report.review.worktrees.find(row => resolve(row.path) === resolve(path));
}

test('review distinguishes the selected tree, primary checkout, managed paths and merged candidates', async t => {
  const { project, add, root, review } = await fixture(t);
  const active = add('active', '-b', 'active');
  const clean = add('已合并 分支', '-b', 'topic');
  const host = add('.codex/worktrees/task/project', '--detach');
  const locked = add('locked', '--detach');
  git(project, 'worktree', 'lock', locked);
  const report = await review({ project: active });
  assert.equal(report.review.base, 'main');
  assert.equal(entry(report, project).decision, 'keep');
  assert.equal(entry(report, active).decision, 'keep');
  assert.equal(entry(report, clean).decision, 'candidate');
  assert.equal(entry(report, clean).branch, 'topic');
  assert.equal(entry(report, clean).outsideOrigin, 0);
  assert.equal(entry(report, clean).merged, true);
  assert.ok(entry(report, clean).logicalBytes >= 5);
  assert.equal(entry(report, locked).decision, 'keep');
  assert.equal(entry(report, host).decision, 'review');
  assert.equal(entry(report, host).managedHint, true);
  assert.match(renderReport(report), /复用/);
  assert.match(renderReport(report), /候选/);
  assert.equal(await readFile(join(clean, 'source'), 'utf8'), 'hello');
  const installed = join(root, 'linked');
  await symlink(fileURLToPath(new URL('../skills/local-dev-flow/', import.meta.url)), installed,
    process.platform === 'win32' ? 'junction' : 'dir');
  const cli = execFileSync(process.execPath, [join(installed, 'scripts', 'storage-report.mjs'),
    '--project', project, '--review', '--base', 'main', '--json'], { encoding: 'utf8' });
  assert.equal(entry(JSON.parse(cli), clean).decision, 'candidate');
  // Only remove a known idle, ordinary fixture after reviewing the exact checkout.
  git(project, 'worktree', 'remove', '--', clean);
  await assert.rejects(lstat(clean), { code: 'ENOENT' });
  assert.ok(!git(project, 'worktree', 'list', '--porcelain').includes('refs/heads/topic'));
  assert.equal(git(project, 'rev-parse', 'topic'), git(project, 'rev-parse', 'main'));
  assert.equal(await readFile(join(active, 'source'), 'utf8'), 'hello');
});

test('changes, ignored data, unpublished and unmerged commits prevent a candidate label', async t => {
  const { project, add, review } = await fixture(t);
  const dirty = add('dirty', '-b', 'dirty');
  await writeFile(join(dirty, 'source'), 'staged');
  git(dirty, 'add', 'source');
  await writeFile(join(dirty, 'source'), 'unstaged');
  await writeFile(join(dirty, 'new'), 'private');
  const ignored = add('ignored', '--detach');
  await writeFile(join(ignored, 'unique.tmp'), 'keep');
  const ahead = add('ahead', '-b', 'ahead');
  git(ahead, 'commit', '--allow-empty', '-m', 'pending');
  const report = await review();
  assert.deepEqual(entry(report, dirty).changes, { staged: 1, unstaged: 1, untracked: 1, ignored: 0 });
  assert.equal(entry(report, dirty).decision, 'keep');
  assert.equal(entry(report, ignored).decision, 'review');
  assert.equal(entry(report, ignored).changes.ignored, 1);
  assert.equal(entry(report, ahead).decision, 'keep');
  assert.equal(entry(report, ahead).merged, false);
  assert.equal(entry(report, ahead).outsideOrigin, 1);
  git(project, 'merge', '--ff-only', 'ahead');
  const merged = await review();
  assert.equal(entry(merged, ahead).merged, true);
  assert.equal(entry(merged, ahead).decision, 'keep');
  assert.equal(await readFile(join(ignored, 'unique.tmp'), 'utf8'), 'keep');
});

test('unknown base, missing origin, missing paths and truncated scans fail closed', async t => {
  const { project, add, review } = await fixture(t);
  const other = add('other', '--detach');
  const limited = await review({ maxEntries: 1 });
  assert.equal(limited.complete, false);
  assert.notEqual(entry(limited, other).decision, 'candidate');
  const absentBase = await review({ base: 'absent' });
  assert.equal(entry(absentBase, other).merged, null);
  assert.equal(entry(absentBase, other).decision, 'review');
  assert.ok(absentBase.stopReasons.includes('incomplete-review'));
  git(project, 'remote', 'remove', 'origin');
  const offline = await review();
  assert.equal(entry(offline, other).outsideOrigin, null);
  assert.equal(entry(offline, other).decision, 'review');
  await rm(other, { recursive: true, force: true });
  const missing = await review();
  assert.equal(entry(missing, other).decision, 'review');
  assert.equal(entry(missing, other).logicalBytes, null);
  assert.throws(() => parseArgs(['--base', '--force']));
  assert.throws(() => parseArgs(['--base', 'main..HEAD']));
  assert.throws(() => parseArgs(['--review', '--delete']));
});

test('review of a non-repository cannot silently pass a check', async t => {
  const { root, review } = await fixture(t);
  const selected = join(root, 'plain');
  await mkdir(selected);
  const report = await review({ project: selected });
  assert.ok(report.stopReasons.includes('incomplete-review'));
  assert.deepEqual(report.review.worktrees, []);
});

test('temporary review protects the other worktrees and their contents from a linked checkout', async t => {
  const { project, add, root } = await fixture(t);
  const active = add('active', '--detach');
  const other = add('other', '--detach');
  const target = join(other, 'target');
  await mkdir(target);
  await writeFile(join(target, 'app.jar'), 'keep');
  const entries = [join(project, '.git', 'objects'), target].map(path => ({
    path, creator: 'suite', purpose: 'fixture', active: false, inUse: false, rebuildable: true, evidence: 'none',
  }));
  const inspect = async manifest => {
    await writeFile(manifest, JSON.stringify({ version: 1, project: active, entries }));
    return inspectStorage({ project: active, manifest });
  };
  const report = await inspect(join(root, 'manifest.json'));
  assert.deepEqual(report.temporary.map(row => row.status), ['protected', 'protected']);
  assert.ok(report.temporary.every(row => row.digest === undefined));
  assert.equal(await readFile(join(target, 'app.jar'), 'utf8'), 'keep');
  await assert.rejects(inspect(join(project, 'manifest.json')), /清单/);
});

test('ambiguous baselines and Git operations do not yield cleanup candidates', async t => {
  const { project, add, review } = await fixture(t);
  const clean = add('topic', '-b', 'topic');
  git(project, 'branch', 'master');
  const ambiguous = await review();
  assert.equal(ambiguous.review.base, null);
  assert.equal(entry(ambiguous, clean).decision, 'review');
  git(project, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  const lock = join(git(clean, 'rev-parse', '--absolute-git-dir'), 'index.lock');
  await writeFile(lock, 'in progress');
  const busy = await review();
  assert.equal(busy.review.base, 'main');
  assert.equal(entry(busy, clean).decision, 'keep');
  assert.ok(entry(busy, clean).reasons.includes('operation'));
  assert.equal(await readFile(lock, 'utf8'), 'in progress');
});
