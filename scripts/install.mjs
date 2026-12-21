import { lstat, mkdir, readFile, realpath, symlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const source = fileURLToPath(new URL('../skills/local-dev-flow', import.meta.url));

export function parseInstallArgs(args) {
  let project = '.';
  let host = 'codex';
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--project') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) {
        throw new Error('用法：node scripts/install.mjs [--project <项目目录>] [--host codex|claude]；停用使用 scripts/uninstall.mjs。');
      }
      project = args[++index];
    } else if (arg === '--host') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) {
        throw new Error('用法：node scripts/install.mjs [--project <项目目录>] [--host codex|claude]；停用使用 scripts/uninstall.mjs。');
      }
      const value = args[++index].toLowerCase();
      if (value === 'codex') host = 'codex';
      else if (value === 'claude' || value === 'claude-code') host = 'claude';
      else throw new Error('宿主必须是 codex 或 claude。');
    } else {
      throw new Error('用法：node scripts/install.mjs [--project <项目目录>] [--host codex|claude]；停用使用 scripts/uninstall.mjs。');
    }
  }
  return { project, host };
}

export function projectTarget(args, cwd = process.cwd()) {
  const { project, host } = parseInstallArgs(args);
  return join(resolve(cwd, project), host === 'claude' ? '.claude' : '.agents', 'skills', 'local-dev-flow');
}

export async function installSkill(sourcePath, targetPath) {
  const resolvedSource = await realpath(sourcePath);
  await readFile(join(resolvedSource, 'SKILL.md'), 'utf8');

  let existing;
  try {
    existing = await lstat(targetPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  if (existing) {
    if (existing.isSymbolicLink()) {
      let linkedSource;
      try {
        linkedSource = await realpath(targetPath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (linkedSource === resolvedSource) {
        return { status: 'already-installed', source: resolvedSource, target: targetPath };
      }
    }
    throw new Error(`安装位置已存在，未覆盖任何内容：${targetPath}`);
  }

  await mkdir(dirname(targetPath), { recursive: true });
  await symlink(resolvedSource, targetPath, process.platform === 'win32' ? 'junction' : 'dir');
  return { status: 'installed', source: resolvedSource, target: targetPath };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.slice(2).includes('--help')) {
      console.log('用法：node scripts/install.mjs [--project <项目目录>] [--host codex|claude]\n默认安装到当前项目 .agents/skills/local-dev-flow；Claude Code 使用 .claude/skills/local-dev-flow；不会修改全局配置。');
      process.exit(0);
    }
    const target = projectTarget(process.argv.slice(2));
    const project = resolve(target, '..', '..', '..');
    if (!(await lstat(project)).isDirectory()) throw new Error(`项目目录不存在或不是目录：${project}`);
    const result = await installSkill(source, target);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
