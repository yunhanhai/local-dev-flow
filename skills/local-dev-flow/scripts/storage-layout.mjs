import { lstat, readFile } from 'node:fs/promises';

const advice = {
  'source-and-other': '保留源码与尚未分类的文件，先核对版本控制和独有内容。',
  'git-storage': '保留共享 Git 对象和恢复点，通过 Git 或托管宿主管理。',
  'saved-artifacts': '核对交付版本和必要回退，单独保全正式产物。',
  'saved-snapshots': '核实快照所有者与恢复用途，按宿主保留策略管理。',
  'task-temporary': '核实创建任务、停写、占用和证据，按任务隔离临时输出。',
  'build-output': '复用模块输出，核实构建入口和可重建性。',
  dependencies: '复用依赖，核实虚拟环境和锁文件，避免多份安装。',
  'maven-repository': '复用本地仓库，保留本地安装的独有版本。',
  'tool-cache': '核实缓存所有者、可再生成性和正在使用的进程。',
  reports: '按验收任务保留所需报告，避免每轮复制完整结果。',
  logs: '保留关键失败证据，按项目规则轮转日志。',
  extra: '额外根可能由多个项目共享，先核实归属。',
};

// Compare only like-for-like inventories. Prior paths are data, never traversal inputs.
async function baseline(file, signature) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 16 * 1024 * 1024) throw new Error('请使用本机普通 JSON 报告（最大 16 MiB）');
  const old = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  if (old?.layout?.version !== 1 || old.layout.comparable !== true ||
      JSON.stringify(old.layout.scope) !== JSON.stringify(signature) ||
      old.complete !== true || old.readOnly !== true || !Array.isArray(old.roots)) {
    throw new Error('旧报告不完整、版本或扫描范围不匹配，请用 --organize --json 重建基线');
  }
  const prior = new Map();
  for (const root of old.roots) {
    if (!root.complete || !root.categoryBytes) throw new Error('旧报告缺少完整目录统计');
    for (const [key, bytes] of Object.entries(root.categoryBytes)) {
      if (!Object.hasOwn(advice, key) || !Number.isSafeInteger(bytes) || bytes < 0) {
        throw new Error('旧报告分类或大小无效');
      }
      prior.set(key, (prior.get(key) ?? 0) + bytes);
    }
  }
  if ([...prior.values()].reduce((a, b) => a + b, 0) !== old.logicalBytes) {
    throw new Error('旧报告分类合计不一致');
  }
  return prior;
}

export async function organizeStorage(report, buckets, compare) {
  const scope = [report.project, report.roots.map(r => [r.role, r.path]).sort()];
  const comparable = report.complete;
  const notes = [];
  if (report.counts.skippedLinks) notes.push('跳过的链接与其指向内容不在对比范围内。');
  if (!comparable) notes.push('盘点不完整，仅显示已见内容，不能作为增长基线。');
  if (compare && !comparable) throw new Error('当前报告不完整，无法对比');
  const prior = compare ? await baseline(compare, scope) : null;
  const groups = new Map();
  function group(category) {
    if (!groups.has(category)) groups.set(category, {
      category, logicalBytes: 0, files: 0, directories: 0, examples: [], advice: advice[category],
    });
    return groups.get(category);
  }
  for (const bucket of buckets) {
    const g = group(bucket.category);
    g.logicalBytes += bucket.logicalBytes;
    g.files += bucket.files;
    g.directories++;
    if (g.examples.length < 3) g.examples.push(bucket.path);
  }
  if (prior) {
    for (const key of prior.keys()) group(key);
    for (const g of groups.values()) g.deltaBytes = g.logicalBytes - (prior.get(g.category) ?? 0);
    notes.push('变化按同范围的分类逻辑字节计算，重命名和移动也会改变分类。');
  }
  return {
    version: 1, scope, comparable, notes, defaultDecision: 'keep',
    groups: [...groups.values()].sort((a, b) => (b.deltaBytes ?? b.logicalBytes) - (a.deltaBytes ?? a.logicalBytes)),
  };
}
