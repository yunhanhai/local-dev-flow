import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { appendFile, mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILL_NAME = 'local-dev-flow';
export const STATE_VERSION = 1;
export const OUTCOMES = ['success', 'partial', 'blocked'];

export const FOCUS_RULES = Object.freeze({
  scope: ['先读需求与验收参考，明确终点、范围和保留行为', 'references/requirements.md'],
  verification: ['用实际行为证据核对验收项，并标出未运行的检查', 'references/verification.md'],
  'existing-changes': ['先核对 staged、unstaged 和 untracked，保持用户已有修改', 'SKILL.md'],
  ambiguity: ['只澄清会改变结果的关键歧义，不用假设替代需求', 'references/requirements.md'],
  environment: ['把外部服务或缺失依赖的失败如实记录，继续可独立完成的检查', 'references/verification.md'],
  storage: ['大型构建或快照前先做只读磁盘盘点，避免无依据清理', 'references/storage.md'],
});

const ALIASES = Object.freeze({
  范围: 'scope',
  需求: 'scope',
  验证: 'verification',
  测试: 'verification',
  既有修改: 'existing-changes',
  工作区: 'existing-changes',
  歧义: 'ambiguity',
  环境: 'environment',
  磁盘: 'storage',
  存储: 'storage',
});

function stateRoot(env = process.env) {
  if (env.AGENT_SKILL_STATE_DIR) return resolve(env.AGENT_SKILL_STATE_DIR);
  const root = process.platform === 'win32'
    ? (env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'))
    : (env.XDG_STATE_HOME || join(homedir(), '.local', 'state'));
  return join(root, 'agent-skills');
}

export function projectPath(value = '.') {
  return resolve(value);
}

export function projectId(project) {
  const path = projectPath(project);
  let identity;
  try {
    identity = execFileSync('git', ['-C', path, 'remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 3000,
    }).trim();
  } catch {
    identity = '';
  }
  return createHash('sha256').update(identity ? `remote:${identity}` : `path:${path}`, 'utf8').digest('hex');
}

export function statePath(project = '.', env = process.env) {
  return join(stateRoot(env), SKILL_NAME, 'projects', `${projectId(project)}.jsonl`);
}

function normaliseFocus(values) {
  const result = [];
  for (const value of values || []) {
    for (const raw of String(value).split(',')) {
      const input = raw.trim().toLowerCase();
      const focus = ALIASES[input] || input;
      if (!focus) continue;
      if (!Object.hasOwn(FOCUS_RULES, focus)) {
        throw new Error(`未知 focus：${raw.trim()}；可选值：${Object.keys(FOCUS_RULES).join(', ')}`);
      }
      if (!result.includes(focus)) result.push(focus);
    }
  }
  if (!result.length) throw new Error('至少提供一个 --focus');
  return result;
}

function now() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function ensureProject(project) {
  const path = projectPath(project);
  const details = await stat(path);
  if (!details.isDirectory()) throw new Error(`项目目录不存在或不是目录：${path}`);
  return path;
}

async function readEvents(log) {
  let text;
  try {
    text = await readFile(log, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { events: [], ignoredLines: 0 };
    throw error;
  }
  const events = [];
  let ignoredLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (!event || !Array.isArray(event.focus) || !OUTCOMES.includes(event.outcome)) throw new Error('invalid event');
      events.push(event);
    } catch {
      ignoredLines += 1;
    }
  }
  return { events, ignoredLines };
}

export async function recordFeedback({ project = '.', focus = [], outcome, env = process.env, recordedAt } = {}) {
  const path = await ensureProject(project);
  if (!OUTCOMES.includes(outcome)) throw new Error(`未知 outcome：${outcome}；可选值：${OUTCOMES.join(', ')}`);
  const focuses = normaliseFocus(focus);
  const log = statePath(path, env);
  await mkdir(dirname(log), { recursive: true });
  const event = {
    version: STATE_VERSION,
    skill: SKILL_NAME,
    recorded_at: recordedAt || now(),
    focus: focuses,
    outcome,
  };
  await appendFile(log, `${JSON.stringify(event)}\n`, 'utf8');
  return { status: 'recorded', event, state_file: log };
}

export async function buildProfile({ project = '.', env = process.env } = {}) {
  const path = await ensureProject(project);
  const log = statePath(path, env);
  const { events, ignoredLines } = await readEvents(log);
  const stats = Object.fromEntries(Object.keys(FOCUS_RULES).map((focus) => [focus, {
    events: 0, success: 0, partial: 0, blocked: 0,
  }]));
  for (const event of events) {
    for (const focus of event.focus) {
      if (!Object.hasOwn(stats, focus)) continue;
      const item = stats[focus];
      item.events += 1;
      item[event.outcome] += 1;
    }
  }

  const priorities = [];
  const stable = [];
  for (const [focus, item] of Object.entries(stats)) {
    if (!item.events) continue;
    const failures = item.partial + item.blocked;
    const priority = item.blocked * 4 + item.partial * 2;
    const row = {
      focus,
      events: item.events,
      success: item.success,
      partial: item.partial,
      blocked: item.blocked,
      priority: Math.round(priority * 100) / 100,
      next_step: FOCUS_RULES[focus][0],
      reference: FOCUS_RULES[focus][1],
    };
    if (failures) priorities.push(row);
    else if (item.success >= 2) stable.push(row);
  }
  priorities.sort((a, b) => b.priority - a.priority || b.events - a.events || a.focus.localeCompare(b.focus));
  stable.sort((a, b) => b.success - a.success || a.focus.localeCompare(b.focus));
  return {
    version: STATE_VERSION,
    skill: SKILL_NAME,
    project: path,
    state_file: log,
    events: events.length,
    ignored_lines: ignoredLines,
    priorities: priorities.slice(0, 3),
    stable: stable.slice(0, 3),
  };
}

export function formatProfile(profile) {
  const lines = [
    '# Local Dev Flow project profile',
    `项目：${profile.project}`,
    `已记录任务：${profile.events}`,
    '',
  ];
  if (!profile.events) {
    lines.push('还没有本地反馈。完成一次有明确证据的任务后，再记录 focus 和 outcome。');
    return lines.join('\n');
  }
  lines.push('## 下一步优先关注');
  if (profile.priorities.length) {
    for (const item of profile.priorities) {
      lines.push(`- **${item.focus}**：${item.blocked} 次受阻，${item.partial} 次部分完成。${item.next_step}。阅读 \`${item.reference}\`。`);
    }
  } else {
    lines.push('目前没有重复的部分完成或受阻信号，继续按任务证据验证。');
  }
  if (profile.stable.length) {
    lines.push('', '## 已稳定信号');
    for (const item of profile.stable) lines.push(`- **${item.focus}**：连续记录 ${item.success} 次成功，仍需按当前任务复核。`);
  }
  if (profile.ignored_lines) lines.push('', `忽略了 ${profile.ignored_lines} 行无法解析的本地记录。`);
  lines.push('', '这份档案只来自本机显式记录，不替代源码、项目规则或实际验收。');
  return lines.join('\n');
}

export async function clearFeedback({ project = '.', env = process.env } = {}) {
  const path = await ensureProject(project);
  const log = statePath(path, env);
  try {
    await unlink(log);
    return { status: 'cleared', state_file: log };
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'not-found', state_file: log };
    throw error;
  }
}

export function parseArgs(args) {
  const [command, ...rest] = args;
  if (!['record', 'profile', 'clear'].includes(command)) throw new Error('用法：adapt.mjs <record|profile|clear> [选项]');
  const result = { command, project: '.', focus: [], json: false };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--project') {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('--project 需要目录');
      result.project = rest[++i];
    } else if (arg === '--focus') {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('--focus 需要值');
      result.focus.push(rest[++i]);
    } else if (arg === '--outcome') {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('--outcome 需要值');
      result.outcome = rest[++i];
    } else if (arg === '--json') {
      result.json = true;
    } else {
      throw new Error(`未知选项：${arg}`);
    }
  }
  return result;
}

async function cli(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.length === 0) {
    console.log('用法：node adapt.mjs <record|profile|clear> [--project <项目目录>] [--focus <类别>] [--outcome success|partial|blocked] [--json]');
    return 0;
  }
  try {
    const args = parseArgs(argv);
    let result;
    if (args.command === 'record') result = await recordFeedback(args);
    else if (args.command === 'profile') result = await buildProfile(args);
    else result = await clearFeedback(args);
    if (args.command === 'profile' && !args.json) console.log(formatProfile(result));
    else console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await cli();
}
