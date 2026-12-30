import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { link, rm, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectStorage, parseArgs, renderReport } from '../skills/local-dev-flow/scripts/storage-report.mjs';

const scratch = fileURLToPath(new URL('../scratch/', import.meta.url));
await mkdir(scratch, { recursive: true });
const run = await mkdtemp(join(scratch, 'storage-tests-'));
test.after(() => rm(run, { recursive: true, force: true }));
const fixture = async name => { const path = join(run, name); await mkdir(path); return path; };

test('temporary review requires a stable snapshot, evidence, idle owner and no refusal', async () => {
  const project = await fixture('review-project');
  const path = await fixture('review-temp');
  const manifest = join(run, 'inventory.json');
  const entry = { path, purpose: 'fixture', creator: 'suite', active: true };
  const inspect = async () => {
    await writeFile(manifest, JSON.stringify({ version: 1, project, entries: [entry] }));
    const options = parseArgs(['--project', project, '--manifest', manifest]);
    return (await inspectStorage(options)).temporary[0];
  };
  await writeFile(join(path, 'payload'), 'ab');
  assert.equal((await inspect()).status, 'active');
  Object.assign(entry, { active: false, rebuildable: true, evidence: 'none' });
  const initial = await inspect();
  assert.equal(initial.status, 'review');
  entry.digest = initial.digest;
  entry.inUse = true;
  const busy = await inspect();
  assert.equal(busy.status, 'review');
  assert.equal(busy.digest, undefined);
  entry.inUse = false;
  assert.equal((await inspect()).status, 'deletable');
  entry.refusal = 'denied';
  const refused = await inspect();
  assert.equal(refused.status, 'review');
  assert.equal(refused.digest, undefined);
  assert.ok(refused.reason.includes(entry.refusal));
  entry.path = join(run, 'missing');
  assert.ok((await inspect()).reason.includes(entry.refusal));
  entry.path = path;
  delete entry.refusal;
  await writeFile(join(path, 'payload'), 'cd');
  assert.equal((await inspect()).status, 'review');
  assert.equal(await readFile(join(path, 'payload'), 'utf8'), 'cd');
  await link(join(path, 'payload'), join(path, 'shared'));
  assert.match((await inspect()).reason, /硬链接/);
  entry.path = project;
  assert.equal((await inspect()).status, 'protected');
});

test('workspace totals include every module even when the largest directories list is truncated', async () => {
  const project = await fixture('multi-module');
  for (let i = 0; i < 24; i++) {
    const target = join(project, `module-${i}`, 'target');
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'app.jar'), '1234');
  }
  await mkdir(join(project, 'snapshots'));
  await writeFile(join(project, 'snapshots', 'backup'), 'abc');
  await writeFile(join(project, 'pom.xml'), 'source');
  const report = await inspectStorage({ project });
  assert.equal(report.largestBuckets.length, 20);
  assert.deepEqual(report.roots[0].categoryBytes, {
    'build-output': 96, 'saved-snapshots': 3, 'source-and-other': 6,
  });
  assert.equal(report.budgetedBytes, 99);
  assert.equal(report.logicalBytes, 105);
});

test('counts nested Maven targets and saved artifacts without changing files', async () => {
  const project = await fixture('maven');
  await mkdir(join(project, 'service', 'target'), { recursive: true });
  await mkdir(join(project, 'artifacts'));
  await writeFile(join(project, 'pom.xml'), 'source');
  await writeFile(join(project, 'service', 'target', 'app.jar'), '12345');
  await writeFile(join(project, 'artifacts', 'app.war'), '1234567');
  const report = await inspectStorage({ project });
  assert.equal(report.complete, true);
  assert.equal(report.logicalBytes, 18);
  assert.equal(report.budgetedBytes, 12);
  assert.equal(report.largestBuckets.find(x => x.category === 'build-output').logicalBytes, 5);
  assert.equal(await readFile(join(project, 'service', 'target', 'app.jar'), 'utf8'), '12345');
});

test('does not follow directory junctions; explicit extra root is counted only once', async () => {
  const project = await fixture('links');
  const shared = await fixture('shared');
  await writeFile(join(shared, 'dep.jar'), '123456789');
  await symlink(shared, join(project, 'linked-cache'), process.platform === 'win32' ? 'junction' : 'dir');
  const initial = await inspectStorage({ project });
  assert.equal(initial.logicalBytes, 0);
  assert.equal(initial.counts.skippedLinks, 1);
  const included = await inspectStorage({ project, extra: [shared, shared] });
  assert.equal(included.logicalBytes, 9);
});

test('does not double count explicitly included nested roots', async () => {
  const project = await fixture('nested');
  const output = join(project, 'target');
  await mkdir(output);
  await writeFile(join(output, 'app.jar'), '1234');
  const report = await inspectStorage({ project, extra: [output] });
  assert.equal(report.logicalBytes, 4);
  assert.equal(report.budgetedBytes, 4);
});

test('reports logical size for hard links without calling it reclaimable space', async () => {
  const project = await fixture('hardlinks');
  await writeFile(join(project, 'one'), '12345');
  await link(join(project, 'one'), join(project, 'two'));
  const report = await inspectStorage({ project });
  assert.equal(report.logicalBytes, 10);
  assert.equal(report.measure, 'logical-file-bytes; not allocated or reclaimable bytes');
});

test('bounded traversal reports incomplete rather than silently passing', async () => {
  const project = await fixture('bounded');
  await writeFile(join(project, 'one'), '1');
  await writeFile(join(project, 'two'), '2');
  const report = await inspectStorage({ project, maxEntries: 1 });
  assert.equal(report.complete, false);
  assert.ok(report.stopReasons.includes('incomplete-scan'));
});

test('missing explicit cache root is an incomplete report', async () => {
  const project = await fixture('missing-extra');
  const report = await inspectStorage({ project, extra: [join(project, 'absent')] });
  assert.equal(report.complete, false);
  assert.ok(report.issues.some(x => x.path.endsWith('absent')));
});

test('saved snapshot directories enter the budget without treating them as disposable', async () => {
  const project = await fixture('snapshots');
  await mkdir(join(project, 'snapshots'));
  await writeFile(join(project, 'snapshots', 'old-build.zip'), 'snapshot');
  const report = await inspectStorage({ project });
  assert.equal(report.budgetedBytes, 8);
  assert.equal(report.largestBuckets[0].category, 'saved-snapshots');
  assert.equal(await readFile(join(project, 'snapshots', 'old-build.zip'), 'utf8'), 'snapshot');
});

test('subdirectory scan never widens to its parent repository', async () => {
  const project = await fixture('parent-repo');
  const child = join(project, 'selected');
  await mkdir(child);
  await writeFile(join(project, 'outside.dat'), 'outside');
  await writeFile(join(child, 'inside.dat'), 'in');
  execFileSync('git', ['init', '--initial-branch=main', project], { stdio: 'pipe' });
  const report = await inspectStorage({ project: child });
  assert.equal(report.logicalBytes, 2);
  assert.equal(report.roots.length, 1);
  assert.equal(report.registeredWorktrees.available, false);
});

test('Git shared storage is included once and discovered from an unborn repository', async () => {
  const project = await fixture('git');
  execFileSync('git', ['init', '--initial-branch=main', project], { stdio: 'pipe' });
  const report = await inspectStorage({ project });
  assert.equal(report.registeredWorktrees.available, true);
  assert.equal(report.registeredWorktrees.worktrees.length, 1);
  assert.equal(report.roots.filter(x => x.role === 'git-storage').length, 1);
  assert.equal(report.counts.skippedGitEntries, 1);
  assert.ok(report.largestBuckets.some(x => x.category === 'git-storage'));
});

test('check mode returns 2 for storage budget and preserves the artifact', async () => {
  const project = await fixture('budget');
  await mkdir(join(project, 'target'));
  await writeFile(join(project, 'target', 'app.jar'), '123456');
  const script = fileURLToPath(new URL('../skills/local-dev-flow/scripts/storage-report.mjs', import.meta.url));
  assert.throws(() => execFileSync(process.execPath, [script, '--project', project, '--budget-gib', '0.000000001', '--json', '--check'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }), error => error.status === 2 && JSON.parse(error.stdout).stopReasons.includes('storage-budget'));
  assert.equal(await readFile(join(project, 'target', 'app.jar'), 'utf8'), '123456');
});

test('rejects unknown options, missing values and invalid bounds', () => {
  for (const args of [['--delete'], ['--extra'], ['--max-entries', '1.5'], ['--budget-gib', 'NaN'], ['--max-seconds', '0']]) {
    assert.throws(() => parseArgs(args));
  }
  assert.equal(parseArgs(['--max-worktrees', '2']).maxWorktrees, 2);
});

test('layout separates AI task output, dependencies and reports without touching project files', async () => {
  const project = await fixture('layout');
  for (const dir of ['.local-runs/trial/logs', '.venv/lib', 'playwright-report', '.next', '.pytest_cache', 'src']) {
    await mkdir(join(project, dir), { recursive: true });
    await writeFile(join(project, dir, 'sample'), 'demo');
  }
  const report = await inspectStorage(parseArgs(['--project', project, '--organize']));
  assert.equal(report.layout.defaultDecision, 'keep');
  assert.equal(report.logicalBytes, 24);
  assert.equal(report.budgetedBytes, 20);
  assert.deepEqual(report.roots[0].categoryBytes, {
    'task-temporary': 4, dependencies: 4, reports: 4, 'build-output': 4, 'tool-cache': 4, 'source-and-other': 4,
  });
  assert.equal(report.layout.groups.length, 6);
  assert.ok(report.layout.groups.every(x => x.advice && x.examples.length === 1));
  assert.match(renderReport(report), /操作人逐项决定/);
  assert.equal(await readFile(join(project, '.venv/lib/sample'), 'utf8'), 'demo');
  assert.equal((await inspectStorage({ project })).layout, undefined);
});

test('comparison covers all buckets and accounts for new and disappeared categories', async () => {
  const project = await fixture('growth');
  for (let i = 1; i <= 25; i++) {
    const path = join(project, String(i), 'target');
    await mkdir(path, { recursive: true });
    await writeFile(join(path, 'out'), 'a');
  }
  const log = join(project, 'logs');
  await mkdir(log);
  await writeFile(join(log, 'entry'), 'x'.repeat(2048));
  const before = await inspectStorage({ project, organize: true });
  const compare = join(run, 'complete.json');
  await writeFile(compare, JSON.stringify(before));
  await rm(join(log, 'entry'));
  await writeFile(join(project, '25/target/out'), 'abc');
  await writeFile(join(project, 'README.md'), 'demo');
  const now = await inspectStorage(parseArgs(['--project', project, '--compare', compare]));
  assert.deepEqual(now.layout.groups.map(g => [g.category, g.logicalBytes, g.deltaBytes]), [
    ['source-and-other', 4, 4], ['build-output', 27, 2], ['logs', 0, -2048],
  ]);
  assert.equal(now.layout.groups[1].examples.length, 3);
  assert.match(renderReport(now), /-2.00 KiB/);
  await assert.rejects(inspectStorage({ project, compare, maxEntries: 1 }), /不完整/);
  await assert.rejects(inspectStorage({ project: await fixture('other-scope'), compare }), /范围/);
  await writeFile(compare, JSON.stringify({ ...before, complete: false }));
  await assert.rejects(inspectStorage({ project, compare }), /不完整/);
  await writeFile(compare, JSON.stringify({ ...before, logicalBytes: 0 }));
  await assert.rejects(inspectStorage({ project, compare }), /合计/);
  assert.throws(() => parseArgs(['--compare']), /缺少参数/);
});
