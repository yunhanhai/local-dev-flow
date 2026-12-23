# Claude Code 使用

本项目以 Claude Code 的项目级 Skill 方式安装，不修改全局 `CLAUDE.md`、`~/.claude/rules` 或 Hooks。项目 Skill 目录是 `.claude/skills/<skill-name>/SKILL.md`；显式调用名通常来自目录名或 `SKILL.md` 的 `name` 字段。本 Skill 的调用名是 `/local-dev-flow`。

## 安装当前本地源码版本

在本仓库根目录执行：

### Windows PowerShell

```powershell
node scripts/install.mjs --project "D:\path\to\your-project" --host claude
```

### macOS/Linux

```sh
node scripts/install.mjs --project /path/to/your-project --host claude
```

安装器创建：

```text
<your-project>/.claude/skills/local-dev-flow
  -> 本仓库的 skills/local-dev-flow
```

Windows 使用 junction，其他平台使用目录符号链接。它引用本地源码，因此本仓库更新后，链接项目使用的内容也会更新；链接不是可移植的项目文件。安装器不会覆盖同名普通目录、失效链接或指向其他来源的链接。

## 在 Claude Code 中使用

在目标项目目录启动 Claude Code，然后显式调用：

```text
/local-dev-flow 请给现有订单列表增加状态筛选，保持现有搜索和排序。
```

也可以让 Claude Code 根据 Skill 描述在相关任务中自动采用它。受限试用时建议先显式调用，便于判断它是否被正确发现以及是否遵守范围和验收约束。

Claude Code 会从项目的 `.claude/skills/` 发现 Skill。项目级 Skill 在项目会话中可用；不要把项目级链接误当成全局安装。Skill 只提供工作流指引，仍须服从用户当前要求、项目的 `CLAUDE.md`、仓库规则和既有 Hooks。

## 更新、检查与停用

更新本 Skill 源码后，重新打开目标项目会话，或在当前会话使用：

```text
/reload-skills
```

若当前 Claude Code 版本不识别 `/reload-skills`，关闭并重启 Claude Code，再用 `/skills` 检查。

```text
/skills
```

检查链接目标（PowerShell）：

```powershell
(Get-Item "D:\path\to\your-project\.claude\skills\local-dev-flow" -Force).Target
```

停用只移除指向本仓库的项目链接：

```powershell
node scripts/uninstall.mjs --project "D:\path\to\your-project" --host claude
```

```sh
node scripts/uninstall.mjs --project /path/to/your-project --host claude
```

源文件和目标项目的其他内容会保留。若链接指向其他位置，卸载器会拒绝操作。

## 自适应档案

自适应档案是本机的显式反馈记录，不是会话采集器，也不会自动改写 Skill 或项目规则。任务完成并有证据后，可以在安装后的链接目录运行：

```powershell
node .claude/skills/local-dev-flow/scripts/adapt.mjs profile --project .
node .claude/skills/local-dev-flow/scripts/adapt.mjs record --project . --focus verification --outcome success
```

可记录的结果是 `success`、`partial`、`blocked`；只在本轮有相应证据时记录，关键检查未运行或失败时不要记录 `success`。下次任务先查看 `profile`，把重复的 `partial` 或 `blocked` 当作调查和验收提醒。档案保存在用户本机状态目录，不进入 Git、不联网，也不读取聊天记录。

若本机另有学习 Skill 或验证流程，继续按它们各自的规则运行；本档案只补充项目开发焦点的信号。

## 发现失败时

1. 确认 Claude Code 的当前工作目录是目标仓库。
2. 确认链接存在且目标是本仓库的 `skills/local-dev-flow`。
3. 在当前会话运行 `/reload-skills`，必要时重启 Claude Code。
4. 用 `/skills` 查看 Skill 是否列出；若仍未发现，检查 Claude Code 版本和项目工作区信任状态。
5. 不要为绕过发现问题而复制到全局配置；先保留项目级安装的范围边界。

本说明针对本仓库当前的项目级安装器。Claude Code 本身的 Skill 发现和命令行为以所安装版本的官方文档为准。
