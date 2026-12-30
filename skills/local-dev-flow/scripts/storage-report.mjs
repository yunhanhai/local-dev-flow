import { existsSync, realpathSync } from 'node:fs';
import { lstat, opendir, realpath, statfs } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { reviewWorktrees, renderReview } from './worktree-review.mjs';
import { reviewManifest } from './temporary-review.mjs';
import { organizeStorage } from './storage-layout.mjs';

const GiB = 1024 ** 3;
const defaults = { budgetGiB: 40, maxWorktrees: 3, maxSeconds: 30, maxEntries: 500000 };
const categories = new Map([
  ['target', 'build-output'], ['dist', 'build-output'], ['build', 'build-output'],
  ['artifacts', 'saved-artifacts'], ['scratch', 'task-temporary'],
  ['logs', 'logs'], ['coverage', 'reports'], ['node_modules', 'dependencies'],
  ['.m2', 'maven-repository'],
  ['snapshots', 'saved-snapshots'], ['backups', 'saved-snapshots'],
  ['.local-runs', 'task-temporary'], ['.venv', 'dependencies'],
  ['.next', 'build-output'], ['test-results', 'reports'], ['playwright-report', 'reports'],
  ['__pycache__', 'tool-cache'], ['.pytest_cache', 'tool-cache'], ['.ruff_cache', 'tool-cache'],
  ['.mypy_cache', 'tool-cache'], ['.cache', 'tool-cache'],
]);

export function parseArgs(args) {
  const options = { ...defaults, project: process.cwd(), extra: [], json: false, check: false };
  const numeric = new Map([['--budget-gib', 'budgetGiB'], ['--max-worktrees', 'maxWorktrees'], ['--max-seconds', 'maxSeconds'], ['--max-entries', 'maxEntries']]);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (['--json', '--check', '--review', '--organize'].includes(flag)) { options[flag.slice(2)] = true; continue; }
    if (!['--project', '--extra', '--base', '--manifest', '--compare', ...numeric.keys()].includes(flag)) throw new Error(`未知参数：${flag}`);
    const value = args[++i];
    if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少参数`);
    if (flag === '--base') {
      if (value.startsWith('-') || value.includes('..') || /[\s~^:?*[\]\\]/.test(value)) throw new Error('--base 需要本地分支名');
      options.base = value;
      options.review = true;
    } else if (numeric.has(flag)) {
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0 || (['--max-worktrees', '--max-entries'].includes(flag) && !Number.isInteger(number))) throw new Error(`${flag} 必须是有效正数（计数需为整数）`);
      options[numeric.get(flag)] = number;
    } else if (flag === '--compare') options.compare = resolve(value);
    else if (flag === '--manifest') options.manifest = resolve(value);
    else if (flag === '--extra') options.extra.push(resolve(value));
    else options.project = resolve(value);
  }
  return options;
}

export function discoverGit(project) {
  const git = (...args) => execFileSync('git', ['--no-optional-locks', '-C', project, ...args], { encoding: 'utf8', timeout: 5000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const topLevel = resolve(git('rev-parse', '--show-toplevel').trim());
    const sameRoot = process.platform === 'win32' ? topLevel.toLowerCase() === project.toLowerCase() : topLevel === project;
    if (!sameRoot) return { available: false, worktrees: [], reason: '指定目录不是 Git 仓库根目录；未扩大扫描到父仓库。' };
    const commonDirectory = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
    const worktrees = [];
    let current;
    for (const line of git('worktree', 'list', '--porcelain', '-z').split('\0')) {
      if (line.startsWith('worktree ')) { current = { path: line.slice(9) }; worktrees.push(current); }
      else if (current && line.startsWith('HEAD ')) current.head = line.slice(5);
      else if (current && line.startsWith('branch refs/heads/')) current.branch = line.slice('branch refs/heads/'.length);
      else if (current && line === 'bare') current.bare = true;
      else if (current && line.startsWith('prunable')) current.prunable = true;
      else if (current && line.startsWith('locked')) current.locked = true;
    }
    return { available: true, commonDirectory, worktrees };
  } catch (error) {
    return { available: false, worktrees: [], error: String(error.stderr || error.message).trim().slice(0, 500) };
  }
}

// Logical file sizes only: hard links may be counted more than once. No deletion APIs.
export async function inspectStorage(input = {}) {
  const options = { ...defaults, project: process.cwd(), extra: [], ...input };
  const project = await realpath(options.project);
  if (!(await lstat(project)).isDirectory()) throw new Error('项目路径必须是目录');
  const git = discoverGit(project);
  const planned = [
    { path: project, role: 'workspace' },
    ...git.worktrees.filter(x => !x.bare && !x.prunable).map(x => ({ path: x.path, role: 'workspace' })),
    ...(git.commonDirectory ? [{ path: git.commonDirectory, role: 'git-storage' }] : []),
    ...options.extra.map(path => ({ path, role: 'extra' })),
  ];
  const roots = [];
  const issues = [];
  const keys = new Set();
  for (const candidate of planned) {
    try {
      const path = await realpath(candidate.path);
      if (!(await lstat(path)).isDirectory()) throw new Error('不是目录');
      if (!keys.has(path)) {
        keys.add(path);
        roots.push({ path, role: candidate.role, logicalBytes: null, categoryBytes: null, complete: false });
      }
    } catch (error) { issues.push({ path: candidate.path, error: error.code || error.message }); }
  }
  const freeSpace = [];
  for (const root of roots) {
    try {
      const volume = await statfs(root.path);
      freeSpace.push({ path: root.path, availableBytes: volume.bavail * volume.bsize, totalBytes: volume.blocks * volume.bsize });
    } catch (error) { issues.push({ path: root.path, error: `free-space: ${error.code || error.message}` }); }
  }
  const rootPaths = new Set(roots.map(x => x.path));
  const buckets = new Map();
  const counts = { files: 0, entries: 0, skippedLinks: 0, skippedGitEntries: 0 };
  const started = performance.now();
  let limited = false;
  const overLimit = () => counts.entries >= options.maxEntries || (performance.now() - started) / 1000 >= options.maxSeconds;
  for (const root of roots) {
    const initialIssues = issues.length;
    root.logicalBytes = 0;
    root.categoryBytes = {};
    const stack = [{ path: root.path, category: root.role === 'workspace' ? 'source-and-other' : root.role, bucket: root.path }];
    while (stack.length && !limited) {
      const current = stack.pop();
      try {
        const directory = await opendir(current.path);
        for await (const entry of directory) {
          if (overLimit()) { limited = true; break; }
          counts.entries++;
          const path = join(current.path, entry.name);
          const info = await lstat(path);
          if (info.isSymbolicLink()) { counts.skippedLinks++; continue; }
          if (root.role === 'workspace' && entry.name === '.git') { counts.skippedGitEntries++; continue; }
          if (info.isDirectory()) {
            if (rootPaths.has(path)) continue; // Nested roots are measured in their own pass.
            const category = current.category === 'source-and-other' ? categories.get(entry.name) : null;
            stack.push({ path, category: category || current.category, bucket: category ? path : current.bucket });
          } else if (info.isFile()) {
            counts.files++;
            root.logicalBytes += info.size;
            root.categoryBytes[current.category] = (root.categoryBytes[current.category] ?? 0) + info.size;
            const key = `${current.category}\0${current.bucket}`;
            const bucket = buckets.get(key) || { path: current.bucket, category: current.category, logicalBytes: 0, files: 0 };
            bucket.logicalBytes += info.size;
            bucket.files++;
            buckets.set(key, bucket);
          }
        }
      } catch (error) { issues.push({ path: current.path, error: error.code || error.message }); }
    }
    root.complete = !limited && issues.length === initialIssues;
    if (limited) break;
  }
  const allBuckets = [...buckets.values()].sort((a, b) => b.logicalBytes - a.logicalBytes);
  const logicalBytes = allBuckets.reduce((n, x) => n + x.logicalBytes, 0);
  const budgetedBytes = allBuckets.filter(x => x.category !== 'source-and-other').reduce((n, x) => n + x.logicalBytes, 0);
  const warnings = [];
  const stopReasons = [];
  const count = git.worktrees.filter(x => !x.bare && !x.prunable).length;
  if (count >= options.maxWorktrees) warnings.push('已达到登记工作区数量建议值；先复用工作区，再考虑新增。');
  if (count > options.maxWorktrees) stopReasons.push('worktree-count');
  if (budgetedBytes >= options.budgetGiB * GiB / 2) warnings.push('构建、临时产物、Git 存储与额外目录合计已达到磁盘预算的一半。');
  if (budgetedBytes >= options.budgetGiB * GiB) stopReasons.push('storage-budget');
  if (freeSpace.some(x => x.availableBytes < Math.max(20 * GiB, x.totalBytes * 0.1))) stopReasons.push('low-free-space');
  if (limited || issues.length) stopReasons.push('incomplete-scan');
  const report = {
    project, readOnly: true, measure: 'logical-file-bytes; not allocated or reclaimable bytes',
    complete: !limited && issues.length === 0, limited, counts, logicalBytes, budgetedBytes,
    policy: { budgetGiB: options.budgetGiB, maxWorktrees: options.maxWorktrees, minFreeGiB: 20, minFreeFraction: 0.1 },
    limits: { maxEntries: options.maxEntries, maxSeconds: options.maxSeconds },
    registeredWorktrees: git, roots, freeSpace, warnings, stopReasons, issues,
    largestBuckets: allBuckets.slice(0, 20),
    limitations: [
      '目录分类按名称提示，不代表内容可删除；custom Maven build.directory 需显式核对。',
      '不跟随目录链接/junction；显式 --extra 指定的根路径会解析。硬链接可能重复计算。',
      'Git common directory 只测一次；无法从 pack 大小推断单个恢复快照的大小。',
      '未自动读取 Maven settings 或扫描机器其他位置；外部 Maven 仓库/快照存储需显式传入。',
      '只有指定仓库根目录才枚举已登记 worktree；子目录不扩大到父仓库，内部未登记仓库的 .git 不在默认统计内。',
      options.review ? '清理复核仅按 Git 条目计数，目录可能折叠。托管路径仅为提示，无法据此确认宿主或进程是否占用。'
        : '使用 --review 复核变更、合并和远端跟踪引用。普通盘点不判断可清理性。',
    ],
  };
  if (options.review) {
    report.review = reviewWorktrees(report, options.base);
    if (!report.review.complete) stopReasons.push('incomplete-review');
  }
  if (options.manifest) {
    report.temporary = await reviewManifest(options.manifest, project, options, git);
    if (report.temporary.some(item => item.status === 'review')) stopReasons.push('temporary-review');
  }
  if (options.organize || options.compare) {
    report.layout = await organizeStorage(report, allBuckets, options.compare);
  }
  return report;
}

export function renderReport(report) {
  const size = bytes => {
    if (bytes < 0) return '-' + size(-bytes);
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(2)} KiB`;
    if (bytes < GiB) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
    return `${(bytes / GiB).toFixed(2)} GiB`;
  };
  const summaries = [];
  for (const root of report.roots) {
    if (root.role !== 'workspace' || !root.categoryBytes) continue;
    const builds = root.categoryBytes['build-output'] ?? 0;
    const snapshots = root.categoryBytes['saved-snapshots'] ?? 0;
    if (builds || snapshots) {
      summaries.push(`${root.complete ? '工作区合计' : '已扫描部分'}  构建产物 ${size(builds)}，快照与备份目录 ${size(snapshots)}  ${root.path}`);
    }
  }
  return [
    `只读磁盘盘点：${report.project}`,
    `扫描${report.complete ? '完整（在已说明的排除范围内）' : '不完整'}；逻辑大小 ${size(report.logicalBytes)}；预算项 ${size(report.budgetedBytes)}`,
    `Git 登记工作区：${report.registeredWorktrees.available ? report.registeredWorktrees.worktrees.length : '未知/非 Git'}；跳过链接 ${report.counts.skippedLinks}`,
    ...(report.review ? renderReview(report.review, size) : []),
    ...summaries,
    ...(report.layout ? [
      '目录规划仅供复核，保持原位。文件去留由操作人逐项决定。',
      ...report.layout.groups.map(g => `[${g.category}] ${size(g.logicalBytes)}${g.deltaBytes == null ? '' : ' 变化 ' + (g.deltaBytes > 0 ? '+' : '') + size(g.deltaBytes)}  ${g.advice}`),
      ...report.layout.notes,
    ] : []),
    ...(report.temporary || []).map(item => `[${item.status}] ${item.path}  ${item.reason}`),
    ...report.largestBuckets.map(x => `${size(x.logicalBytes)}  [${x.category}] ${x.path}`),
    ...report.warnings.map(x => `提示：${x}`),
    `新增大量写入前检查：${report.stopReasons.length ? report.stopReasons.join(', ') : '未触及所设阈值'}`,
    ...report.limitations.map(x => `说明：${x}`),
  ].join('\n');
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    if (process.argv.includes('--help')) {
      console.log('--organize 按用途汇总目录与保留建议。--compare <同范围旧报告.json> 同时比较变化，需旧报告也已启用 --organize。');
      console.log('--manifest <项目外清单.json> 只读复核本次任务登记的临时目录，文件变化或占用不明时保留。');
      console.log('用法：node storage-report.mjs --project <目录> [--extra <Maven仓库或快照目录>] [--json] [--check] [--review] [--base 本地主线]\n可选阈值：--budget-gib 40 --max-worktrees 3 --max-seconds 30 --max-entries 500000\n只读，不清理。--review 按工作区检查复用与清理条件。--base 指定本地主线并启用复核。--check 在超阈值、低空间或扫描不完整时退出 2；否则 0。参数/执行错误退出 1。');
    } else {
      const options = parseArgs(process.argv.slice(2));
      const report = await inspectStorage(options);
      console.log(options.json ? JSON.stringify(report, null, 2) : renderReport(report));
      if (options.check && report.stopReasons.length) process.exitCode = 2;
    }
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
