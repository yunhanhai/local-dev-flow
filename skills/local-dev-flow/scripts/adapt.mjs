import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, readdir, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SKILL_NAME = 'local-dev-flow';
export const STATE_VERSION = 1;
const WINDOW = 6;
const RECOVERY_STREAK = 3;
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
    text = (await readFile(log, 'utf8')).replace(/^\uFEFF/, '');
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
      if ((event.skill !== undefined && event.skill !== SKILL_NAME) || !event.focus.length ||
          !event.focus.every(f => typeof f === 'string' && Object.hasOwn(FOCUS_RULES, f)) ||
          (event.skill_version !== undefined && (typeof event.skill_version !== 'string' ||
            !/^[a-z0-9]{1,32}$/i.test(event.skill_version)))) throw new Error('invalid record');
      events.push(event);
    } catch {
      ignoredLines += 1;
    }
  }
  return { events, ignoredLines };
}

async function appendEvent(log, event) {
  const file = await open(log, 'a+');
  try {
    const { size } = await file.stat();
    let separator = '';
    if (size) {
      // An edited or imported JSONL file can end directly after a record.
      const last = Buffer.alloc(1);
      await file.read(last, 0, 1, size - 1);
      if (last[0] !== 0x0a) separator = '\n';
    }
    await file.appendFile(separator + JSON.stringify(event) + '\n', 'utf8');
  } finally {
    await file.close();
  }
}

// Fingerprint the installed skill, including copies without Git metadata.
async function skillVersion() {
  const root = dirname(dirname(fileURLToPath(import.meta.url)));
  const digest = createHash('sha256');
  const files = ['SKILL.md'];
  for (const [dir, ext] of [['scripts', '.mjs'], ['references', '.md'], ['agents', '.yaml']]) {
    const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of entries) {
      if (entry.isFile() && entry.name.endsWith(ext)) files.push(dir + '/' + entry.name);
    }
  }
  for (const file of files.sort()) {
    const text = await readFile(join(root, file), 'utf8');
    digest.update(file + '\0').update(text.replace(/\r\n/g, '\n') + '\0');
  }
  return digest.digest('hex').slice(0, 12);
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
    skill_version: await skillVersion(),
    recorded_at: recordedAt || now(),
    focus: focuses,
    outcome,
  };
  await appendEvent(log, event);
  return { status: 'recorded', event, state_file: log };
}

export async function buildProfile({ project = '.', focus: requested = [], env = process.env } = {}) {
  const selected = requested.length ? normaliseFocus(requested) : Object.keys(FOCUS_RULES);
  const path = await ensureProject(project);
  const log = statePath(path, env);
  const { events, ignoredLines } = await readEvents(log);
  const stats = new Map(selected.map(focus => [focus, []]));
  const versions = new Map();
  let matched = 0;
  for (const event of events) {
    const focuses = selected.filter(focus => event.focus.includes(focus));
    if (!focuses.length) continue;
    matched++;
    const key = event.skill_version ?? 'legacy';
    if (!versions.has(key)) versions.set(key, { skill_version: key, success: 0, partial: 0, blocked: 0, by_focus: {} });
    const counts = versions.get(key);
    counts[event.outcome]++; // Count each task once, even with multiple focuses.
    for (const focus of focuses) {
      stats.get(focus).push(event.outcome);
      counts.by_focus[focus] ??= { success: 0, partial: 0, blocked: 0 };
      counts.by_focus[focus][event.outcome]++;
    }
  }

  const priorities = [];
  const stable = [];
  const weights = { success: 0, partial: 2, blocked: 4 };
  for (const [focus, history] of stats) {
    if (!history.length) continue;
    const totals = { success: 0, partial: 0, blocked: 0 };
    let streak = 0;
    const recent = [];
    for (const outcome of history) {
      totals[outcome]++;
      streak = outcome === 'success' ? streak + 1 : 0;
      recent.push(outcome);
      if (streak >= RECOVERY_STREAK) recent.length = 0; // A later regression starts fresh.
      else if (recent.length > WINDOW) recent.shift();
    }
    const score = recent.reverse().reduce((sum, value, age) => sum + weights[value] * (WINDOW - age), 0);
    const partial = recent.filter(value => value === 'partial').length;
    const blocked = recent.filter(value => value === 'blocked').length;
    const row = {
      focus, events: history.length, ...totals, success_streak: streak,
      recent_partial: partial, recent_blocked: blocked, repeated: partial + blocked >= 2,
      priority: Math.round(score * 100 / WINDOW) / 100,
      next_step: FOCUS_RULES[focus][0],
      reference: FOCUS_RULES[focus][1],
    };
    if (score) priorities.push(row);
    else if (streak >= 2) stable.push(row);
  }
  priorities.sort((a, b) => b.priority - a.priority || b.repeated - a.repeated || a.focus.localeCompare(b.focus));
  stable.sort((a, b) => b.success_streak - a.success_streak || a.focus.localeCompare(b.focus));
  return {
    version: STATE_VERSION,
    skill: SKILL_NAME,
    project: path,
    state_file: log,
    ...(requested.length ? { focus: selected } : {}),
    events: matched,
    ignored_lines: ignoredLines,
    versions: [...versions.values()],
    priorities: priorities.slice(0, 3),
    stable: stable.slice(0, 3),
  };
}

export function formatProfile(profile) {
  const lines = [
    '# Local Dev Flow project profile',
    `项目：${profile.project}`,
    ...(profile.focus ? [`筛选焦点：${profile.focus.join('、')}`] : []),
    `已记录任务：${profile.events}`,
    '',
  ];
  if (profile.ignored_lines) lines.push(`忽略了 ${profile.ignored_lines} 行无效记录，请先检查档案。`);
  if (!profile.events) {
    lines.push(profile.focus ? '所选焦点还没有记录。' : '还没有本地反馈。完成一次有明确证据的任务后，再记录 focus 和 outcome。');
    return lines.join('\n');
  }
  lines.push('## 下一步优先关注');
  if (profile.priorities.length) {
    for (const item of profile.priorities) {
      lines.push(`- **${item.focus}** ${item.repeated ? '重复出现' : '近期'} ${item.recent_blocked} 次受阻，${item.recent_partial} 次部分完成。${item.next_step}。阅读 \`${item.reference}\`。`);
    }
  } else {
    lines.push('目前没有重复的部分完成或受阻信号，继续按任务证据验证。');
  }
  if (profile.stable.length) {
    lines.push('', '## 已稳定信号');
    for (const item of profile.stable) lines.push(`- **${item.focus}**：连续记录 ${item.success_streak} 次成功，仍需按当前任务复核。`);
  }
  if (profile.versions.length > 1) {
    lines.push('', '## 各版本记录（成功 / 部分完成 / 受阻）');
    for (const row of profile.versions) {
      lines.push(`- ${row.skill_version}  ${row.success} / ${row.partial} / ${row.blocked}`);
    }
  }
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
    } else if (arg === '--focus' && command !== 'clear') {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('--focus 需要值');
      result.focus.push(rest[++i]);
    } else if (arg === '--outcome' && command === 'record') {
      if (!rest[i + 1] || rest[i + 1].startsWith('--')) throw new Error('--outcome 需要值');
      result.outcome = rest[++i];
    } else if (arg === '--json') {
      result.json = true;
    } else {
      throw new Error(`${command} 未知选项：${arg}`);
    }
  }
  return result;
}

async function cli(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.length === 0) {
    console.log('node adapt.mjs profile [--project <项目目录>] [--focus <类别,...>] [--json]');
    console.log('node adapt.mjs record [--project <项目目录>] --focus <类别,...> --outcome success|partial|blocked');
    console.log('node adapt.mjs clear [--project <项目目录>]  清空整个项目的本机档案');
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

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await cli();
}
