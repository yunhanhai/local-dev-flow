import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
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
} from '../skills/local-dev-flow/scripts/adapt.mjs';

async function fixture() {
  const project = await mkdtemp(join(tmpdir(), 'local-dev-flow-project-'));
  const state = await mkdtemp(join(tmpdir(), 'local-dev-flow-state-'));
  return { project, env: { ...process.env, AGENT_SKILL_STATE_DIR: state } };
}

test('adaptive profile prioritizes repeated incomplete work', async () => {
  const { project, env } = await fixture();
  await recordFeedback({ project, focus: ['verification'], outcome: 'partial', env, recordedAt: '2026-01-01T00:00:00Z' });
  await recordFeedback({ project, focus: ['验证'], outcome: 'blocked', env, recordedAt: '2026-01-02T00:00:00Z' });
  await recordFeedback({ project, focus: ['scope'], outcome: 'success', env, recordedAt: '2026-01-03T00:00:00Z' });
  const profile = await buildProfile({ project, env });
  assert.equal(profile.events, 3);
  assert.equal(profile.priorities[0].focus, 'verification');
  assert.equal(profile.priorities[0].reference, 'references/verification.md');
  assert.match(formatProfile(profile), /下一步优先关注/);
});

test('adaptive state stays outside the project and clear is explicit', async () => {
  const { project, env } = await fixture();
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

test('projects with the same Git origin share an adaptive profile', async () => {
  const { project: root, env } = await fixture();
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
  const { project, env } = await fixture();
  t.after(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(env.AGENT_SKILL_STATE_DIR, { recursive: true, force: true });
  });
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
