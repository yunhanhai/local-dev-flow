import { lstat, realpath, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { projectTarget, source } from './install.mjs';

export async function uninstallSkill(sourcePath, targetPath) {
  let entry;
  try {
    entry = await lstat(targetPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { status: 'not-installed', target: targetPath };
  }
  if (!entry.isSymbolicLink()) throw new Error(`安装位置不是目录链接，未移除：${targetPath}`);
  if (await realpath(targetPath) !== await realpath(sourcePath)) {
    throw new Error(`链接不指向本仓库，未移除：${targetPath}`);
  }
  // unlink removes only this verified symlink/junction, never its source directory.
  await unlink(targetPath);
  return { status: 'uninstalled', target: targetPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.slice(2).includes('--help')) {
      console.log('用法：node scripts/uninstall.mjs [--project <项目目录>] [--host codex|claude]\n仅移除指向本仓库 Skill 的项目目录链接，保留源文件。');
      process.exit(0);
    }
    console.log(JSON.stringify(await uninstallSkill(source, projectTarget(process.argv.slice(2))), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
