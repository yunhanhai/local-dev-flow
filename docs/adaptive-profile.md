# 项目自适应档案

`skills/local-dev-flow/scripts/adapt.mjs` 为重复使用开发流程的项目保留一份本机档案。它只统计明确记录的任务焦点和结果，给下一次任务提示重复出现的范围、验收或环境问题。档案不进入项目 Git，也不联网。Git 项目按 `origin` 远端地址的哈希定位档案，因此不同 worktree 会共享记录；没有远端时按本机项目路径定位。

## 与 Claude Code 规则的关系

用户当前要求、宿主约束、适用的 `CLAUDE.md`、项目规则与既有 Hooks 按各自优先级生效，本档案只是补充信号：

- 如果安装了 `continuous-learning-v2` 等学习能力，由它负责原有的会话观察与经验演化，本档案不重复安装观察 Hook；不假设每台机器都有这些能力。
- 已有验证 Skill 或项目测试流程继续负责实际验证，本档案不把记录结果当成测试通过证明。
- 本档案只补充“这个项目在哪个开发焦点上出现 partial/blocked”这一层信号。

Claude Code 推荐使用项目级安装并显式调用 `/local-dev-flow`，避免改写全局 `CLAUDE.md`、`~/.claude/rules`、Hook 或已有同名能力。完整安装、更新与检查步骤见 [Claude Code 使用](Claude%20Code%E4%BD%BF%E7%94%A8.md)。Codex 使用 `$local-dev-flow`，项目级安装保持原有默认路径。

## 安装宿主

默认安装到 Codex 项目的 `.agents/skills/local-dev-flow`：

```powershell
node scripts/install.mjs --project "D:\path\to\project"
```

Claude Code 使用同一份 Skill，但目标目录改为 `.claude/skills/local-dev-flow`：

```powershell
node scripts/install.mjs --project "D:\path\to\project" --host claude
```

停用时使用相同的 `--project` 和 `--host`。脚本只创建或移除指向本仓库的项目级目录链接，不修改全局配置。已有普通目录或其他来源的链接会拒绝覆盖。

## 命令

在目标项目根目录运行。以下示例使用 Codex 的安装路径，Claude Code 将 `.agents` 换成 `.claude`。从源码仓库运行时，用 `skills/local-dev-flow/scripts/adapt.mjs` 并将 `--project` 指向要查询的项目。

```powershell
node .agents/skills/local-dev-flow/scripts/adapt.mjs profile --project .
node .agents/skills/local-dev-flow/scripts/adapt.mjs profile --project . --focus storage,verification --json
```

`profile --focus` 先筛选再排序，适合检查全项目前三项以外的焦点。逗号分隔与重复传入均可。`events` 和各版本计数只包含至少命中一项的任务，同一任务计一次。`by_focus`、`priorities` 和 `stable` 只显示所选焦点。`ignored_lines` 仍统计整个档案里的无效行。

按本次任务的实际结果记录一次。下面的命令适用于关键验证仅完成一部分的情况。

```powershell
node .agents/skills/local-dev-flow/scripts/adapt.mjs record --project . --focus verification --outcome partial
```

`clear --project <项目目录>` 会清空该项目共享的整份本机档案。`clear` 拒绝 `--focus` 和 `--outcome`，传入时退出码为 2，保留原档。

可用 focus 为 `scope`、`verification`、`existing-changes`、`ambiguity`、`environment` 和 `storage`。脚本只写入用户状态目录：Windows 默认是 `%LOCALAPPDATA%\agent-skills\local-dev-flow\projects\`，其他平台使用 `$XDG_STATE_HOME/agent-skills/local-dev-flow/projects/`，未设置时为 `~/.local/state/...`。Codex 可在 `config.toml` 的 `[shell_environment_policy.set]` 中将 `AGENT_SKILL_STATE_DIR` 指向集中状态根目录，例如 `D:\myTool\agent-skills\state`。脚本会在其下按 Skill 名和项目哈希分开保存。

## 如何理解近期建议和版本对比

每个关注点按写入顺序独立计算，其他任务的成功不会抵消该项风险。保留历史计数，取最近 6 次参与排序。`partial` 计 2 分，`blocked` 计 4 分，`success` 计 0 分。由近到远依次乘以 6/6 到 1/6。窗口内至少两次未完成会提示重复出现。连续 3 次成功清除该项旧提醒，再次出现问题时重新计分。没有未解决提醒且连续成功至少 2 次时显示为稳定。阈值是可复核的默认选择，仍需按当前任务验收。

`profile --json` 的 `priorities` 和 `stable` 各列前三项。`recent_partial`、`recent_blocked` 和 `success_streak` 反映近期表现，原有累计字段不变。`versions` 按安装内容指纹分组，每条任务只计一次，`by_focus` 可比较不同版本的同类任务。旧记录归入 `legacy`，不会改写。`version` 是记录格式版本，`skill_version` 是 Skill 内容指纹。比较时同时看样本数、任务难度和外部阻塞，不能单凭成功率认定改进有效。

不同终端和宿主应使用相同的 `AGENT_SKILL_STATE_DIR`。迁移前备份源和目标，核对同项目的记录与顺序，避免覆盖或重复导入。用 `profile --json` 核对路径、总数和 `ignored_lines`。出现无效行时保留原档，暂停追加并继续业务任务。不要把含本机路径的报告或原始档案提交到仓库。

## 如何把反馈用于改进

重复提醒用于定位问题。先用脱敏的最小案例复现，区分项目约束、外部环境和可复用的工具缺口。仅修改能解决该问题的指南或脚本，行为变化补回归用例。运行完整测试，复核最终差异和原有暂存内容。只有用户或宿主已有授权时才提交、推送，随后核对远端提交。脚本本身不会执行这些操作。

## 适用边界

它是显式反馈驱动的提醒器，不能自动证明模型更快、改动更少或业务正确。连续出现同一类 `partial` 或 `blocked` 后，再把已经验证的做法沉淀到项目规则或本机 Claude Code 学习系统。一次失败不自动变成所有项目的全局规则。
