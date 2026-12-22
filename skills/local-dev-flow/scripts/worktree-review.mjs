import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

function git(dir, ...args) {
  return execFileSync('git', ['--no-optional-locks', '-C', dir, ...args], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' },
  });
}

function within(parent, child) {
  const part = relative(parent, child);
  return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
}

function managedHint(path) {
  const home = process.env.CODEX_HOME || join(homedir(), '.codex');
  return within(home, path) || /(?:^|[\\/])(?:\.codex[\\/](?:worktrees|scratch)|codex-worktrees)(?:[\\/]|$)/i.test(path);
}

// Only compare exact local branch names, never user-supplied Git revision expressions.
function baseline(project, requested) {
  const refs = git(project, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)',
    'refs/heads', 'refs/remotes/origin').trimEnd().split('\n');
  const local = new Map();
  let originDefault;
  let origin = false;
  for (const line of refs) {
    const [ref, hash, target] = line.split(' ');
    if (ref.startsWith('refs/heads/')) local.set(ref.slice(11), hash);
    if (ref === 'refs/remotes/origin/HEAD') originDefault = target?.slice('refs/remotes/origin/'.length);
    else if (ref.startsWith('refs/remotes/origin/')) origin = true;
  }
  const defaults = ['main', 'master'].filter(name => local.has(name));
  const name = requested || originDefault || (defaults.length === 1 ? defaults[0] : null);
  return { base: name, baseHead: local.get(name) || null, origin };
}

function changesAt(dir) {
  const data = git(dir, 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal',
    '--ignored=matching', '--ignore-submodules=none');
  const result = { staged: 0, unstaged: 0, untracked: 0, ignored: 0 };
  for (const record of data.split('\0')) {
    if (!record) continue;
    if (record.startsWith('??')) result.untracked++;
    else if (record.startsWith('!!')) result.ignored++;
    else {
      if (record[0] !== ' ') result.staged++;
      if (record[1] !== ' ') result.unstaged++;
    }
  }
  return result;
}

function inspectTree(tree, index, report, context) {
  const path = resolve(tree.path);
  const root = report.roots.find(item => !relative(item.path, path));
  const row = {
    path, branch: tree.branch || null, head: tree.head || null, managedHint: managedHint(path),
    logicalBytes: root?.logicalBytes ?? null, sizeComplete: root?.complete ?? false,
    merged: null, outsideOrigin: null, committedAt: null, changes: null,
    decision: 'candidate', reasons: [],
  };
  function mark(reason, keep = false) {
    row.reasons.push(reason);
    if (keep) row.decision = 'keep';
    else if (row.decision !== 'keep') row.decision = 'review';
  }
  if (index === 0 || tree.bare) mark('primary', true);
  if (!relative(path, report.project) || within(path, process.cwd())) mark('active', true);
  if (tree.locked) mark('locked', true);
  if (report.registeredWorktrees.worktrees.some(other => other !== tree && within(path, other.path))) {
    mark('nested-worktree', true);
  }
  if (row.managedHint) mark('check-host');
  if (!report.complete || !row.sizeComplete) mark('size-incomplete');
  if (tree.bare) return row;
  if (tree.prunable || !root) {
    mark('missing-or-prunable');
    context.complete = false;
    return row;
  }

  try {
    const common = git(path, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim();
    if (relative(realpathSync(common), realpathSync(report.registeredWorktrees.commonDirectory)) ||
        relative(realpathSync(path), path) || relative(git(path, 'rev-parse', '--show-toplevel').trim(), path)) {
      throw new Error('worktree identity changed');
    }
    const gitDir = git(path, 'rev-parse', '--absolute-git-dir').trim();
    if (['index.lock', 'MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_START',
      'rebase-apply', 'rebase-merge', 'sequencer'].some(file => existsSync(join(gitDir, file)))) mark('operation', true);
    if (existsSync(join(path, '.gitmodules'))) mark('check-submodules');
    const changes = row.changes = changesAt(path);
    if (changes.staged || changes.unstaged || changes.untracked) mark('changes', true);
    if (changes.ignored) mark('ignored');
    const [head, date] = git(path, 'log', '-1', '--format=%H %cI', 'HEAD').trim().split(' ');
    if (!head || head !== tree.head) throw new Error('HEAD changed');
    row.committedAt = date;
    if (context.baseHead) {
      row.merged = git(path, 'rev-list', '--count', context.baseHead + '..' + head).trim() === '0';
      if (!row.merged) mark('unmerged', true);
    } else mark('base-unknown');
    if (context.origin) {
      row.outsideOrigin = Number(git(path, 'rev-list', '--count', head, '--not', '--remotes=origin').trim());
      if (row.outsideOrigin > 0) mark('outside-origin', true);
    } else mark('origin-unknown');
  } catch {
    mark('git-check-failed');
    context.complete = false;
  }
  return row;
}

export function reviewWorktrees(report, requestedBase) {
  const { project, registeredWorktrees: info } = report;
  const review = { base: requestedBase || null, baseHead: null, origin: false, complete: false, worktrees: [] };
  if (!info.available) return review;
  try {
    Object.assign(review, baseline(project, requestedBase));
    review.complete = Boolean(review.baseHead && review.origin && report.complete);
  } catch {
    // Missing comparisons remain unknown, even when status itself is readable.
  }
  review.worktrees = info.worktrees.map((tree, index) => inspectTree(tree, index, report, review));
  if (!review.complete) {
    for (const row of review.worktrees) {
      if (row.decision === 'candidate') {
        row.decision = 'review';
        row.reasons.push('incomplete-review');
      }
    }
  }
  return review;
}

export function renderReview(review, size) {
  const labels = { keep: '保留', review: '复核', candidate: '清理候选' };
  const reasons = {
    primary: '主工作区', active: '当前工作区', locked: '已锁定', operation: 'Git 操作进行中',
    'nested-worktree': '包含其他工作区', 'check-submodules': '检查子模块', 'check-host': '核对托管归属',
    'size-incomplete': '大小不完整', 'missing-or-prunable': '路径失效或可修剪', changes: '有改动',
    ignored: '有忽略项', unmerged: '未合入', 'base-unknown': '主线未知', 'outside-origin': '有本地提交待核',
    'origin-unknown': '远端引用未知', 'git-check-failed': 'Git 复核失败', 'incomplete-review': '复核不完整',
  };
  return [
    '优先复用项目指定的活跃工作区。对照本地主线 ' + (review.baseHead ? review.base : '未知') +
      ' 和本机 origin 跟踪引用，未联网刷新。',
    ...review.worktrees.map(row => {
      const bytes = row.logicalBytes === null ? '未知' : size(row.logicalBytes) + (row.sizeComplete ? '' : '+');
      const state = row.changes;
      const changes = state ? [state.staged, state.unstaged, state.untracked, state.ignored].join('/') : '未知';
      return '[' + labels[row.decision] + '] ' + bytes + ' ' + row.path + ' (' + (row.branch || 'detached') + ')' +
        '\n  合入主线 ' + (row.merged === null ? '未知' : row.merged ? '是' : '否') +
        '，origin 未覆盖 ' + (row.outsideOrigin ?? '未知') + '，暂存/未暂存/未跟踪/忽略 ' + changes +
        '，提交时间 ' + (row.committedAt || '未知') + '  ' + row.reasons.map(reason => reasons[reason]).join('、');
    }),
    '候选仍需核实运行任务、独有文件、共享依赖和宿主归属。托管工作区使用宿主归档。报告不会删除文件。',
  ];
}
