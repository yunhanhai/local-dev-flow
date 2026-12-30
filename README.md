# Local Dev Flow

面向已有本地代码仓库的轻量开发工作流。优先解决需求理解偏差、无关扩改和缺少验收证据造成的返工。

支持在开发中的项目使用，默认安装到项目目录。全局入口由宿主自行配置。结果和限制见 [验证记录](docs/验证记录.md)：两组完整功能结果相当，尚未证明效率提升。

流程依据见 [流程设计](docs/流程设计.md) 与 [整体审核与优化记录](docs/整体审核与优化记录.md)。`skills/local-dev-flow` 已落实修订，主入口保持简短，需求与验证细节按需读取。历史评审状态以各文档记录时间为准。

本项目以 Agent Skill 提供开发流程和本地辅助脚本，采用 MIT 许可证。

## 覆盖什么

- 读取相关代码后，用简短的需求理解、范围和验收方式开始功能改动。
- 区分只做方案、只审查和实施请求，承接已有授权与最新限制。
- 接续任务时对照上次目标和当前分支的新增提交。要求推送时逐个核对目标远端分支。
- 仅对会改变结果的关键未知项提问；已有授权的实现持续推进。
- 查看修改前的工作区状态，保留同文件和其他文件中的已有修改。
- 交付前核对验收条件与本次差异，区分通过、失败和未运行的检查。
- 跨会话继续时在项目外保留 UTF-8 验收证据与下一步引用，恢复后重新核对项目、所有者、Git 状态和文件摘要。
- 简单改动直接执行，复杂工作按需留存计划，不默认创建流程文档。
- 开发目录反复变大时，用 `storage-report.mjs --organize` 查看分类和保留建议，`--compare` 对照相同范围的旧报告。参见[目录规划与增长复查](skills/local-dev-flow/references/storage.md#目录规划与增长复查)。
- 新增 worktree/快照或大型构建前检查磁盘预算，Maven 默认避免每轮全量 `clean install` 和重复依赖仓库；提供只读盘点，详见 [Maven 磁盘管理](docs/Maven磁盘管理.md)。

## 新工作区与收尾复核

在创建工作区之前或合并后，从本仓库根目录运行只读检查。将路径改为项目指定的活跃工作区，主线换成实际分支名。

```sh
node skills/local-dev-flow/scripts/storage-report.mjs --project /path/to/project --review --base main
```

报告按工作区汇总构建产物、快照和备份目录，列出提交时间、合并状态、远端跟踪引用覆盖情况和本地改动。加 `--json` 可查看 `roots[].categoryBytes`，汇总覆盖已扫描的全部模块。先复用当前工作区，确有隔离需求时再新增。清理候选仍需确认未运行、独有成果已保全和宿主归属。临时目录清单的只读复核见[工作区与构建预算](skills/local-dev-flow/references/storage.md)。

## 项目级安装与停用

需要 Node.js 20 或以上。取得本仓库后，指定要试用的现有项目：

```sh
node scripts/install.mjs --project /path/to/project
```

Windows 路径包含空格时加引号。省略 `--project` 时使用命令当前目录。目标是项目内 `.agents/skills/local-dev-flow`，Windows 使用 junction，其他平台使用目录符号链接。来源保留在本仓库；同名普通目录、其他来源或失效链接会报告冲突。重复安装到同一来源不会创建副本。目标项目必须存在，不修改全局 Codex 配置、AGENTS.md 或其他 Skills。

需要为 Claude Code 安装时增加 `--host claude`，目标会变为项目内 `.claude/skills/local-dev-flow`。两种宿主都只做项目级安装，默认不写入全局配置。

链接引用本地源码，不是独立安装包；在试用中编辑来源会影响已链接项目。移动源码仓库前先停用链接：

```sh
node scripts/uninstall.mjs --project /path/to/project
```

Claude Code 的停用也要带上 `--host claude`。

停用只移除仍指向本仓库的链接，保留源文件与其他项目内容。失效或指向其他位置的链接会拒绝处理，需要先核实来源。脚本不自动修改目标项目的 `.gitignore`；目录链接不适合当作可移植资源提交给别人。

安装后在目标项目的新会话确认宿主是否发现 Skill。显式调用形式按宿主区分：

- Codex：`$local-dev-flow 给现有订单列表增加状态筛选，保持现有搜索和排序。`
- Claude Code：`/local-dev-flow 给现有订单列表增加状态筛选，保持现有搜索和排序。`

详见 [Claude Code 使用](docs/Claude%20Code%E4%BD%BF%E7%94%A8.md)。技能保留宿主的正常发现策略，是否自动选中取决于宿主。受限试用建议显式调用，便于判断行为；文件安装成功不等于新会话已经加载成功。

Claude Code 也可以使用同一份 `SKILL.md`，但本仓库不覆盖 `~/.claude/CLAUDE.md`、`~/.claude/rules` 或既有 Hooks。Windows 目标项目可以使用：

```powershell
node scripts/install.mjs --project "D:\path\to\project" --host claude
```

这会建立项目级 `.claude/skills/local-dev-flow` 链接。已有 `continuous-learning-v2`、`verification-loop` 等能力时，优先沿用它们，并仅在需要时显式调用 `/local-dev-flow`。Codex 仍使用默认的 `.agents/skills/local-dev-flow`。安装器目前验证了这两种项目级路径，不宣称自动修改或接管全局宿主配置。

长期在同一项目中使用时，可以用本机自适应档案记录范围、验收和环境信号：

在本仓库根目录运行源码脚本，将 `--project` 指向目标项目。

```powershell
node skills/local-dev-flow/scripts/adapt.mjs profile --project /path/to/project
node skills/local-dev-flow/scripts/adapt.mjs profile --project /path/to/project --focus storage,verification --json
```

如果已经安装到目标项目，从目标项目根目录运行对应的链接路径：

```powershell
# Claude Code
node .claude/skills/local-dev-flow/scripts/adapt.mjs profile --project .
# Codex
node .agents/skills/local-dev-flow/scripts/adapt.mjs profile --project .
```

本机档案记录任务焦点、结果、时间和 Skill 版本指纹，不采集聊天内容，不改项目文件，不联网。各焦点按近期结果排序，连续 3 次成功后解除旧提醒。用 `profile --focus` 先筛选相关焦点再排序，加 `--json` 可查看各版本同类任务的计数。记录方式见[项目自适应档案](docs/adaptive-profile.md)。

## 项目结构

```text
docs/                   设计、历史审核与验证说明
skills/local-dev-flow/   主流程、需求与证据参考
scripts/                项目级安装与停用
tests/                  安装、停用、只读磁盘盘点与自适应档案检查
evals/                  隔离案例、验收器与比较方法
```

从仓库根目录进入 `tests` 再运行全部项目测试，避免 Node.js 同时执行 `scratch/` 里留存的演练用例。

```sh
cd tests
node --test
```

测试使用独立的临时目录或已忽略的 `scratch/`，结束时只移除本次生成的测试目录。

## 如何判断它有用

对同一个任务比较“现有 Codex + 公共规则”与“再加入本 Skill”。固定仓库起点、模型和工具，记录验收是否通过、无关改动、已有修改保护、不必要提问和返工情况。使用 [试用场景](evals/scenarios.md) 保存具体证据；耗时与用量只在可观测时记录。

结构校验与安装器测试不能证明模型行为更好，自测也不能代替独立对照。本版本没有宣称成功率或 token 改善。根据真实失败做小幅修正，避免不断堆叠规则。

当前先开展隔离案例与单项目试用。npm 发布、多宿主安装、团队看板和 MCP 以实际需求决定，不是首版运行前提。

## 贡献与许可

提出改进时，给出原始任务、预期行为、实际结果与相关差异或日志，并移除个人路径、凭据和私有业务数据。流程改动需要说明它解决哪一种已观察到的返工；安装器改动运行上述测试。

本项目的指令为独立编写，调研过 spec-first、OpenSpec、Superpowers 等方案。采用 [MIT License](LICENSE)。
