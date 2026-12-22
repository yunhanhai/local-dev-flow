import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  buildProfile,
  clearFeedback,
  formatProfile,
  parseArgs,
  recordFeedback,
  statePath,
} from '../skills/local-dev-flow/scripts/adapt.mjs';

async function fixture(t) {
  const project = await mkdtemp(join(tmpdir(), 'local-dev-flow-project-'));
  const state = await mkdtemp(join(tmpdir(), 'local-dev-flow-state-'));
  t.after(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(state, { recursive: true, force: true });
  });
  return { project, env: { ...process.env, AGENT_SKILL_STATE_DIR: state } };
}

test('adaptive profile prioritizes repeated incomplete work', async (t) => {
  const { project, env } = await fixture(t);
  await recordFeedback({ project, focus: ['verification'], outcome: 'partial', env, recordedAt: '2026-01-01T00:00:00Z' });
  await recordFeedback({ project, focus: ['验证'], outcome: 'blocked', env, recordedAt: '2026-01-02T00:00:00Z' });
  await recordFeedback({ project, focus: ['scope'], outcome: 'success', env, recordedAt: '2026-01-03T00:00:00Z' });
  const profile = await buildProfile({ project, env });
  assert.equal(profile.events, 3);
  assert.equal(profile.priorities[0].focus, 'verification');
  assert.equal(profile.priorities[0].reference, 'references/verification.md');
  assert.match(formatProfile(profile), /下一步优先关注/);
});

test('adaptive state stays outside the project and clear is explicit', async (t) => {
  const { project, env } = await fixture(t);
  const result = await recordFeedback({ project, focus: ['existing-changes', 'storage'], outcome: 'success', env });
  assert.equal((await readdir(project)).length, 0);
  assert.equal((await clearFeedback({ project, env })).status, 'cleared');
  assert.equal((await clearFeedback({ project, env })).status, 'not-found');
  assert.match(result.state_file, /local-dev-flow/);
});

test('adaptive CLI parser rejects unknown flags and preserves repeated focus', () => {
  assert.deepEqual(parseArgs(['record', '--focus', 'scope', '--focus', 'verification', '--outcome', 'success']), {
    command: 'record', project: '.', focus: ['scope', 'verification'], outcome: 'success', json: false,
  });
  assert.throws(() => parseArgs(['profile', '--unknown']), /未知选项/);
});

test('projects with the same Git origin share an adaptive profile', async (t) => {
  const { project: root, env } = await fixture(t);
  const first = join(root, 'first');
  const second = join(root, 'second');
  await mkdir(first);
  await mkdir(second);
  for (const path of [first, second]) {
    execFileSync('git', ['init', path], { stdio: 'ignore' });
    execFileSync('git', ['-C', path, 'remote', 'add', 'origin', 'https://example.invalid/team/app.git'], { stdio: 'ignore' });
  }
  await recordFeedback({ project: first, focus: ['verification'], outcome: 'partial', env });
  const profile = await buildProfile({ project: second, env });
  assert.equal(profile.events, 1);
  assert.equal(profile.state_file, (await buildProfile({ project: first, env })).state_file);
});

test('installed directory link supports CLI record, profile and clear', async (t) => {
  const { project, env } = await fixture(t);
  const source = fileURLToPath(new URL('../skills/local-dev-flow/', import.meta.url));
  const installed = join(project, 'installed-skill');
  await symlink(source, installed, process.platform === 'win32' ? 'junction' : 'dir');
  const script = join(installed, 'scripts', 'adapt.mjs');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [script, ...args, '--project', project], { env, encoding: 'utf8' }));
  assert.equal(run('record', '--focus', 'verification', '--outcome', 'partial').status, 'recorded');
  const profile = run('profile', '--json');
  assert.equal(profile.events, 1);
  assert.equal(profile.priorities[0].focus, 'verification');
  assert.equal(run('clear').status, 'cleared');
  assert.equal(run('profile', '--json').events, 0);
});

test('recent incidents decay, recover and start fresh after three consecutive successes', async (t) => {
  const options = await fixture(t);
  const record = (outcome, focus = 'verification') => recordFeedback({ ...options, focus: [focus], outcome });
  await record('blocked');
  await record('partial');
  const first = await buildProfile(options);
  assert.equal(first.priorities[0].repeated, true);
  assert.match(formatProfile(first), /重复/);
  await record('success');
  await record('success', 'scope');
  assert.ok((await buildProfile(options)).priorities[0].priority < first.priorities[0].priority);
  await record('success');
  assert.equal((await buildProfile(options)).priorities.length, 1);
  await record('success');
  const recovered = await buildProfile(options);
  assert.deepEqual(recovered.priorities, []);
  assert.equal(recovered.stable[0].success_streak, 3);
  for (let i = 0; i < 7; i++) await record('success');
  assert.equal((await buildProfile(options)).stable[0].success_streak, 10);
  await record('partial');
  const [row] = (await buildProfile(options)).priorities;
  assert.equal(row.priority, 2);
  assert.equal(row.repeated, false);
  assert.equal(row.partial, 2);
});

test('legacy version remains visible alongside current version and malformed lines are skipped', async (t) => {
  const opts = await fixture(t);
  const log = statePath(opts.project, opts.env);
  await mkdir(join(log, '..'), { recursive: true });
  const old = { version: 1, skill: 'local-dev-flow', focus: ['verification'], outcome: 'partial' };
  await writeFile(log, JSON.stringify(old) + '\ninvalid\n{"focus":[{}],"outcome":"success"}\n');
  const { event } = await recordFeedback({ ...opts, focus: ['verification'], outcome: 'success' });
  assert.match(event.skill_version, /^[0-9a-f]{12}$/);
  const profile = await buildProfile(opts);
  assert.equal(profile.events, 2);
  assert.equal(profile.ignored_lines, 2);
  assert.deepEqual(profile.versions.map(row => row.skill_version), ['legacy', event.skill_version]);
  assert.deepEqual(profile.versions.map(row => row.success), [0, 1]);
  assert.match(formatProfile(profile), /版本/);
  assert.equal((await readFile(log, 'utf8')).includes(opts.project), false);
});

test('window is per focus, lifetime counts survive', async (t) => {
  const opts = await fixture(t);
  for (const outcome of ['blocked', 'partial', 'success', 'partial', 'success', 'partial', 'success']) {
    await recordFeedback({ ...opts, focus: ['verification'], outcome });
  }
  const [row] = (await buildProfile(opts)).priorities;
  assert.equal(row.blocked, 1);
  assert.equal(row.recent_blocked, 0);
  assert.equal(row.recent_partial, 3);
  assert.equal(row.events, 7);
});

test('version totals count multiple focuses once and allow like-for-like comparisons', async t => {
  const opts = await fixture(t);
  await recordFeedback({ ...opts, focus: ['verification', 'scope'], outcome: 'success' });
  await recordFeedback({ ...opts, focus: ['scope'], outcome: 'blocked' });
  const { versions } = await buildProfile(opts);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].success, 1);
  assert.equal(versions[0].by_focus.scope.blocked, 1);
  assert.equal(versions[0].by_focus.verification.blocked, 0);
  assert.equal(versions[0].by_focus.verification.success, 1);
});
