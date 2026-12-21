# Maven 项目的 worktree、快照与构建磁盘管理

日期：2026-11-30。依据用户此前一个工作电脑上的项目积累约 500GB 的经历制定。该电脑和项目当前未连接，本报告没有定位那 500GB 的实际组成，也没有清理、移动或修改业务项目。

## 为什么会累计到很大

Git linked worktree 共享对象库，但每个检出通常有自己的模块 `target/`。例如 15 个检出各留 20GB 构建和临时文件，就已经有 300GB；再加恢复快照、复制的 JAR/WAR、依赖仓库、日志或容器缓存，可以达到数百 GB。这只是解释增长方式的例子，不是用户旧电脑的测量结果。

| 占用来源 | 必须分清的含义 | 优先控制方式 |
|---|---|---|
| 活跃/遗留 worktree 的检出目录 | 包含源文件及该工作区生成的产物 | 同一项目通常只保留主工作区和最多 2 个并行工作区；不按聊天数量建目录 |
| Maven 模块 `target/` | classes、测试报告、生成源码、JAR/WAR、解包目录等 | 按需构建；工作区结束后核对再清理可重建内容 |
| 手工备份或工具恢复快照 | 可能包含未忽略输出，也可能在 Git 对象库内 | 生成之前确认范围；存量使用拥有者支持的保留/清理机制 |
| Maven 本地仓库 | 远程下载缓存加本地 `install` 成果 | 尽量复用，避免每个 worktree 一份；不要整体当垃圾删除 |
| `*-SNAPSHOT` 依赖 | Maven 的开发版本，不是 worktree 恢复点 | 按 Maven/Resolver 支持的方式管理，与 Codex 快照分开统计 |
| 自定义 artifacts、日志、测试录像、容器数据 | 可能不在 `target/` 或 Git 仓库范围 | 识别真实位置及用途，设置保留规则与独立预算 |

正常 `target` 内同名文件重复构建通常会覆盖，真正持续增长更常来自新增工作区、版本化输出副本、额外日志或快照保留。不要仅靠每次 `clean` 试图解决这些增长。

## 建议落地的规则

1. **工作区有数量上限。** 优先复用当前 checkout，确需隔离再创建；主工作区之外最多两个为初始建议。超过时先盘点活动任务和可归档项，不能为了达标删除仍有工作的目录。
2. **快照只装该保存的内容。** 模块 `target/`、自定义输出和临时日志应按真实项目规则忽略。对具体路径运行 `git check-ignore` 和 `git ls-files`，分别核对忽略与已追踪状态。已存在的快照不会因新增 `.gitignore` 缩小。
3. **减少重复 Maven 依赖库。** 沿用现有本地仓库，检查是否给每个工作区设置了 `-Dmaven.repo.local`。共享库可能包含不同分支以同坐标安装的 SNAPSHOT；使用 reactor、减少不必要 `install`，确需隔离时计入预算并使用工具支持的策略。
4. **按任务选择生命周期和模块。** 示例为 `mvnw -pl :module -am test` 或 `verify`；项目仍要求全量检查时执行全量。公共模块需要检查下游影响，`-am` 主要拉入依赖并不自动涵盖全部下游。需要打包或 `install` 才执行对应阶段；不无条件加 `-U`、不每轮生成发行包。
5. **保留的包要有数量。** 普通本地交付默认建议最近一个成功版 + 一个回退版；正式发行、审计资料和不能重建的成果单独固定。日志留必要的失败依据和最终结果，避免整套构建树按轮复制。
6. **空间检查前置。** 开始新增 worktree/大型构建、第一次构建完成和任务收尾时检查，不能只在磁盘满了之后处理。20 GiB 提醒、40 GiB 暂停新增大量写入作为初值；卷可用空间低于 20 GiB 或 10% 时优先处理空间。数字需按真实项目构建基线调整。

这些数字是本项目流程建议，不是 Maven、Git 或 Codex 内置默认值，也不是操作系统硬配额。已经有项目约定时沿用更适合的约定。

## 本项目新增的能力

新增 Skill 内的 [磁盘参考](../skills/local-dev-flow/references/storage.md) 与 [只读盘点脚本](../skills/local-dev-flow/scripts/storage-report.mjs)。脚本可列出：

- 指定仓库及其 Git 登记 worktree；只在仓库根目录枚举，子目录不会扩大到父仓库。
- 各模块 `target/`、artifacts、scratch、常见输出及本仓库共享 Git 存储。
- 显式传入的额外 Maven 仓库或快照目录、所在卷的可用空间、预算提醒。
- 扫描是否完整、跳过的链接、失败路径以及逻辑大小的限制。

在 PowerShell 中可从本项目执行，替换成真实项目路径：

```powershell
node .\skills\local-dev-flow\scripts\storage-report.mjs --project 'D:\Projects\your-maven-project'
```

已经核对了 Maven 仓库或快照存储的真实路径时，额外加入；不自动修改或扫描用户 settings：

```powershell
node .\skills\local-dev-flow\scripts\storage-report.mjs --project 'D:\Projects\your-maven-project' --extra 'D:\Caches\maven-repository' --json
```

所有 worktree 构建产物合计按当前 40 GiB 预算检查：

```powershell
node .\skills\local-dev-flow\scripts\storage-report.mjs --project 'D:\Projects\your-maven-project' --budget-gib 40 --max-worktrees 3 --check
```

`--check` 超预算、低空间或扫描不完整时退出 2；调用方必须检查退出码再决定是否继续下一条构建命令。只写提示词或单独运行报表无法拦截所有终端构建；全局硬限制需要把所有构建接入受控入口或使用文件系统配额。当前没有替换任何项目构建入口。

默认扫描 30 秒/50 万条目，巨大仓库可以提高 `--max-seconds` / `--max-entries`；不完整报告不能解读为“空间足够”。脚本按文件逻辑大小测量，不跟随内部 symlink/junction，硬链接可能重复计数，不能由报告直接推导可释放的物理空间。共享 Git 目录计一次，Git pack 内各快照之间的压缩和共享无法按路径准确拆分。

## 已有 500GB 如何处理

先拿到旧电脑上的实际工作区、构建目录、Maven 仓库和快照位置，生成只读统计，再按所属系统处理。

- 未使用的普通 `target/`：确认不是手工成果、没有运行构建/服务，检查 clean 插件和自定义 filesets 后，按项目方式释放。
- Codex 托管 worktree：先确认未提交/未推送内容和重要忽略文件，通过 Codex 归档。当前可调用工具的契约明确归档会保留恢复快照后移除 checkout，所以它不是“删除所有快照”。解除附件和归档聊天也不等于释放目录。
- 已保留快照或 Git 历史中的大二进制：查清真正拥有者与受支持保留机制。当前没有核实 Codex 的快照保留期限/配额设置，不承诺能自动淘汰。不要自己删 `.git`、隐藏 ref 或直接 `gc --prune=now`。
- Maven 本地仓库：先区分下载缓存与独有的本地安装包，按 Maven 支持的方式定点管理；不要直接递归删除整个 `.m2/repository`。
- 目录加 `_可删除+日期` 只能做标记，不会释放任何字节。托管或仍被引用目录先解除依赖，无法安全改名时记入待清理说明。

因此预防重在“少创建、避免快照带入大产物、预算限制、完成后回收”；存量释放必须根据真实目录制定可审查的清理清单。

## 验证和资料

本次盘点脚本对多模块输出、内部链接、额外目录去重、硬链接计量边界、扫描上限、失效路径、快照目录分类、子目录范围、Git 共享目录和预算退出码进行测试，`node --test tests/storage-report.test.mjs` 的 11 项检查全部通过。首次测试发现对子目录会错误扩大到父仓库，已修正并增加边界用例。只读统计和结构校验不证明能约束未接入的构建命令。

当前 `local-dev-flow` 很小，不具备还原旧电脑 500GB 情况的条件。本次没有删除、归档或移动任何用户工作区，也没有修改 Maven settings/POM。

已读取的官方依据：

- [Git worktree](https://git-scm.com/docs/git-worktree)：多个检出共享仓库，remove 与 prune 的职责不同。
- [Git ignore](https://git-scm.com/docs/gitignore)：忽略规则不影响已追踪文件。
- [Maven 本地仓库](https://maven.apache.org/repositories/local.html)：同时存放缓存与本地安装成果，不应绕开其锁与同步机制直接管理内容。
- [Maven 生命周期](https://maven.apache.org/guides/introduction/introduction-to-the-lifecycle.html)：test、package、verify、install 等阶段的目的。
- [Maven 多模块构建](https://maven.apache.org/guides/mini/guide-multiple-modules.html)：projects、also-make、also-make-dependents 等选项。
- [Maven Super POM](https://maven.apache.org/ref/3.9.11/maven-model-builder/super-pom.html)：默认 build.directory 为项目的 target。
- [Maven clean 的额外删除目录](https://maven.apache.org/plugins/maven-clean-plugin/examples/delete_additional_files.html)：filesets 可以扩大清理范围。

Codex 官方工作区网页本次访问返回 403，托管归档说明依据当前会话暴露的 archive_worktree 工具契约；没有将未打开的网页当作已读证据。
