import assert from 'node:assert/strict';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
