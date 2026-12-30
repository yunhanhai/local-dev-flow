import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, opendir, readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';

function inside(parent, path) {
  const rest = relative(parent, path);
  return !isAbsolute(rest) && rest !== '..' && !rest.startsWith('..' + sep);
}

function overlaps(a, b) {
  return inside(a, b) || inside(b, a);
}

// Observe the exact tree, including empty directories. Never follow aliases or
// derive a delete command from a manifest. The owner controls the lifecycle.
async function snapshot(root, limits) {
  const rows = [];
  const dirs = [root];
  let bytes = 0;
  let files = 0;
  while (dirs.length) {
    const directory = dirs.pop();
    const beforeDirectory = await lstat(directory);
    if (!beforeDirectory.isDirectory() || beforeDirectory.isSymbolicLink()) throw new Error('目录缺失或重定向');
    if (relative(directory, await realpath(directory))) throw new Error('目录重定向');
    for await (const entry of await opendir(directory)) {
      if (--limits.entries < 0 || performance.now() > limits.deadline) throw new Error('盘点预算不足');
      const path = join(directory, entry.name);
      const name = relative(root, path);
      const info = await lstat(path);
      if (info.isSymbolicLink() || entry.name.toLowerCase() === '.git') throw new Error('含链接或仓库');
      if (info.isDirectory()) {
        dirs.push(path);
        rows.push(JSON.stringify([name, 'directory']));
        continue;
      }
      if (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path))) {
        throw new Error('特殊文件、重定向或共享硬链接');
      }
      const hash = createHash('sha256');
      for await (const block of createReadStream(path)) {
        if (performance.now() > limits.deadline) throw new Error('盘点超时');
        hash.update(block);
      }
      const after = await lstat(path);
      if (after.ino !== info.ino || after.ctimeMs !== info.ctimeMs || after.size !== info.size) {
        throw new Error('盘点期间有写入');
      }
      rows.push(JSON.stringify([name, info.size, hash.digest('hex')]));
      bytes += info.size;
      files++;
    }
    const afterDirectory = await lstat(directory);
    if (afterDirectory.ino !== beforeDirectory.ino ||
        afterDirectory.ctimeMs !== beforeDirectory.ctimeMs ||
        afterDirectory.mtimeMs !== beforeDirectory.mtimeMs) {
      throw new Error('盘点期间有目录变化');
    }
  }
  return { files, bytes, digest: createHash('sha256').update(rows.sort().join('\n')).digest('hex') };
}

export async function reviewManifest(file, project, options, git = { worktrees: [] }) {
  const protectedRoots = [project, ...git.worktrees.map(tree => tree.path)];
  if (git.commonDirectory) protectedRoots.push(git.commonDirectory);
  const location = await realpath(file);
  if (protectedRoots.some(root => inside(root, location))) throw new Error('临时清单须保存在项目所有工作区及共享 Git 目录外');
  const manifest = JSON.parse((await readFile(location, 'utf8')).replace(/^\uFEFF/, ''));
  if (manifest.version !== 1 || !isAbsolute(manifest.project) ||
      relative(project, await realpath(manifest.project)) || !Array.isArray(manifest.entries)) {
    throw new Error('清单版本、项目或 entries 无效');
  }
  const limits = { entries: options.maxEntries, deadline: performance.now() + options.maxSeconds * 1000 };
  const result = [];
  for (const entry of manifest.entries) {
    if (!isAbsolute(entry.path) || !entry.creator || !entry.purpose) throw new Error('缺少绝对路径、创建者或用途');
    const path = resolve(entry.path);
    const row = { path, creator: entry.creator, purpose: entry.purpose, status: 'review' };
    result.push(row);
    if (entry.protected || dirname(path) === path || inside(path, location) ||
        protectedRoots.some(root => overlaps(root, path)) ||
        manifest.entries.some(other => other !== entry && overlaps(other.path, path))) {
      Object.assign(row, { status: 'protected', reason: '保留项或与其他目录重叠' });
    } else if (entry.active === true) {
      Object.assign(row, { status: 'active', reason: '任务仍在使用' });
    } else if (entry.active !== false || entry.inUse === true) {
      row.reason = '尚未确认停写或仍有占用';
    }
    if (entry.refusal) row.reason = [row.reason, `保留拒绝记录 ${entry.refusal}`].filter(Boolean).join('，');
    if (row.reason) continue;
    try {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('目录缺失或重定向');
      Object.assign(row, await snapshot(path, limits));
    } catch (error) {
      row.reason = error.code || error.message;
      continue;
    }
    if (entry.inUse !== false) row.reason = '占用尚未核实';
    else if (entry.rebuildable !== true || !['saved', 'none'].includes(entry.evidence)) row.reason = '需核实重建和证据保全';
    else if (entry.digest !== row.digest) row.reason = entry.digest ? '内容已变化' : '等待核对初始清单';
    else Object.assign(row, { status: 'deletable', reason: '清单匹配，执行前由创建者复核路径、权限与占用' });
  }
  return result;
}
