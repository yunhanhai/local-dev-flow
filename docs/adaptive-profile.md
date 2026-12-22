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

从 Skill 目录运行：

```powershell
node scripts/adapt.mjs profile --project .
node scripts/adapt.mjs record --project . --focus verification --outcome partial
node scripts/adapt.mjs record --project . --focus scope,existing-changes --outcome success
node scripts/adapt.mjs clear --project .
```

可用 focus 为 `scope`、`verification`、`existing-changes`、`ambiguity`、`environment` 和 `storage`。脚本只写入用户状态目录：Windows 默认是 `%LOCALAPPDATA%\agent-skills\local-dev-flow\projects\`，其他平台使用 `$XDG_STATE_HOME/agent-skills/local-dev-flow/projects/`，未设置时为 `~/.local/state/...`。Codex 可在 `config.toml` 的 `[shell_environment_policy.set]` 中将 `AGENT_SKILL_STATE_DIR` 指向集中状态根目录，例如 `D:\myTool\agent-skills\state`。脚本会在其下按 Skill 名和项目哈希分开保存。

## 适用边界

它是显式反馈驱动的提醒器，不能自动证明模型更快、改动更少或业务正确。连续出现同一类 `partial` 或 `blocked` 后，再把已经验证的做法沉淀到项目规则或本机 Claude Code 学习系统。一次失败不自动变成所有项目的全局规则。
