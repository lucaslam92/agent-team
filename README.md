# auto-dev-agent

[文档导航](docs/README.md) · [总体架构](docs/Architecture.md) · [方案 A 技术设计](docs/Technical_Design.md) · [分阶段实施计划](docs/Implementation_Plan.md)

方案 A 处于设计阶段，首期计划用 Codex App Server 验证只读协作。下文的命令和验收结果适用于现有 M0～M6 宿主。

[M6 主动任务推进](reports/m6/progress/verification.md) 支持 `pnpm agentctl next --project A` 查看未结束团队工单的下一步。自动验收默认关闭，按[授权说明](docs/operations/M6_operations.md#主动任务推进)启用后可衔接有限返工与本地交付。

[M6 项目知识与历史经验](reports/m6/verification.md) 已通过本机验收。用 `pnpm demo:m6` 复现版本化索引、交付经验沉淀、重启复用和过期检测。功能默认关闭，配置及 `--knowledge`、`--learn` 的用法见 [M6 运行手册](docs/operations/M6_operations.md)。

[M5 远程工具与部署验证](reports/m5/verification.md) 已在隔离的本机 SSH 测试环境跑通制品传输、部署、健康与业务检查、异常对账及回滚。外部测试服务器尚未验收。默认不开启远程操作。配置授权、复现 `pnpm demo:m5` 和故障处理见 [M5 运行手册](docs/operations/M5_operations.md)。

[M4 独立验收、返工与本地交付](reports/m4/verification.md) 已跑通双仓库样例和真实 Codex 任务。配置、交付核查和恢复见 [M4 运行手册](docs/operations/M4_operations.md)。

[M3 任务分工与重规划](reports/m3/verification.md) 已通过本机离线验收。宿主可以按依赖派发任务，跨仓库并行，保留版本化证据，重启后继续工作。默认使用 fake，团队模式需要显式打开，自动交付关闭。此前 [M2](reports/m2/verification.md) 的 Codex 单引擎实测已通过，Claude Code 真实验收继续保留。

## 本地运行

使用 Node.js 24.22.3 与 pnpm 11.7.0。首次安装需要访问 npm 软件源或已有的本地依赖缓存。测试面向 macOS/Linux，M5 集成测试需要 Python 3 和本机回环监听权限，故障注入只终止专门创建的测试子进程。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm demo:m0
pnpm demo:m1
pnpm demo:m3
pnpm cli:m3
pnpm demo:m4
pnpm cli:m4
pnpm demo:m6
pnpm demo:progress
```

`pnpm check` 校验原始文件与导入边界，编译四个 TypeScript 项目，检查测试类型并运行 Vitest。`pnpm demo:m0` 演示核心闭环。`pnpm demo:m1` 会创建两个临时 Git 仓库，启动独立宿主并运行 CLI，演练同号 Issue、跨项目拒绝、暂停、强制重启、个人摘要、澄清及重试。演示结束自动清理临时目录。`pnpm demo:m3` 演练多端并行、两次重规划和个人资料汇总。`pnpm cli:m3` 专测独立宿主下的非法计划拒绝与强制重启。M1 演示与 M3 CLI 演练需要允许本机 Unix 套接字。无需 DSH、GitHub 或模型登录。

## 运行自己的宿主

复制[样例配置](examples/m1/projects.json)为 `projects.json`，将两项 `path` 改成受信任的本地 Git 根目录真实绝对路径，填写已有分支名，按需调整 `read_files`。只列入允许交给所选引擎的普通文件，使用相对路径，无需读文件时填空数组。项目 ID 和来源标识必须唯一。多个仓库时用 `--repo` 选择一个。状态目录必须在登记仓库之外，由当前用户独占，宿主会自动创建。

在第一个终端启动宿主，看到 `ready` 即可接单。首次启动前先运行 `pnpm build`。

```sh
pnpm host --config projects.json --state .agent
```

在同一目录的第二个终端运行以下命令。CLI 默认读取 `.agent`，也可设置 `AGENT_STATE` 或传入 `--state`。每次变更用新的请求 ID，重发原命令时沿用原 ID。

```sh
pnpm agentctl doctor
pnpm agentctl project validate A
pnpm agentctl submit --project A --issue 42 --request-id a1 "分析示例"
pnpm agentctl submit --project B --issue 42 --request-id b1 "分析另一示例"
pnpm agentctl submit --personal --request-id p1 "汇总随附文本。这里是第二句。"
pnpm agentctl inbox
```

从成功响应的 `result.ticketId` 取值填入下列变量。若提交返回 `needs_clarification`，可执行 `pnpm agentctl clarify "$INTAKE" --project A --request-id confirm1`，其中 `INTAKE` 来自 `result.intakeId`。暂停时收件返回 `bound`，恢复后通过 `inbox` 查询实际建单结果。

```sh
TICKET='替换为 A 的 ticketId'
pnpm agentctl pause --request-id hold1
pnpm agentctl send "$TICKET" --request-id a2 "补充边界条件"
pnpm agentctl resume --request-id resume1
pnpm agentctl status "$TICKET"
pnpm agentctl events "$TICKET" --after-seq 0
pnpm agentctl export "$TICKET"
pnpm agentctl cancel "$TICKET" --request-id cancel1
```

`retry` 只接受仍有授权且可重试的失败任务。人工取消后不可恢复。按 Ctrl+C 关闭宿主，使用相同状态目录重启可继续处理。宿主保留工作区，避免丢失未归档修改。模拟执行的错误码和恢复办法见 [M1 报告](reports/m1/verification.md)。本地配置可能包含私有路径，请勿提交。

## M3 任务分工与重规划

无需模型账号即可执行 `pnpm demo:m3` 和 `pnpm cli:m3`。要运行自己的团队任务，参考 [M3 配置](examples/m3/projects.json)，先把两个 path 指向真实 Git 根目录，确保各仓库的 main 分支已提交授权文件。配置开启 `team_enabled`，只允许 fake。首次升级前先停机并备份整个状态目录。重新构建后按前文启动宿主，保留 [apps/host/skills](apps/host/skills) 目录。

选择 `--workflow auto` 后，Worker 根据绑定仓库数和请求文本选择模板。多仓库使用研发模板，个人汇总请求分为提取和汇总，其他请求直接处理。也可显式选择 `direct`、`software` 或 `summary`。不传 workflow 时沿用 M1/M2 路径。团队提交要指定 `--personal` 或单个 `--project`，项目含多个仓库时用 `--repos` 明确限定范围。最多 6 个仓库，目前各仓库只支持同一相对路径的一个已授权文件。无 `--write` 时只读。

```sh
pnpm agentctl doctor
pnpm agentctl submit --personal --workflow auto --request-id m3-a "2 + 3？"
pnpm agentctl submit --personal --workflow auto --request-id m3-b "汇总资料。甲组完成接口。乙组完成联调。"
pnpm agentctl submit --project A --repos api,web --workflow auto --engine fake --write --file same.txt --request-id m3-c "消息撤回后，离线设备重连时恢复撤回状态"
```

把第三条提交返回的 `result.ticketId` 赋给 TICKET。首次计划版本为 1。查看 `team.phase` 和 `team.nodes`，在 review 后试下面的局部修改。第二次修改也等上一版进入 review。运行中提交变更会撤销受影响尝试的写权。例子里的 fake 只模拟工作树变更，业务故障演练由 `pnpm demo:m3` 的专用样例提供。

```sh
pnpm agentctl status "$TICKET"
pnpm agentctl replan "$TICKET" --expected-version 1 --reason "Web 缓存错误" --changes '[{"taskId":"client-web","objective":"重连刷新缓存，优先使用服务端结果"}]' --request-id m3-d
pnpm agentctl replan "$TICKET" --expected-version 2 --reason "共享规则变更" --changes '[{"taskId":"rules","objective":"服务端权威，同版本撤回优先，重复事件幂等"}]' --request-id m3-e
pnpm agentctl export "$TICKET"
```

- `replan` 接收非空 JSON 数组，按 taskId 修改或在 plan 下添加完整任务。宿主分配 revision。旧节点不能撤掉既有依赖、缩减必验项或切换写入范围。任务依赖与输入引用须一致。冲突时重新读取 planVersion 后重新评估变更。普通 `send` 在当前计划进入 review 后追加到根任务，会重新计算下游，局部修改请使用 `replan`。
- `export` 包含 `teamEvents`、`teamWorkspaces`、`projectionMatches` 和每次运行的事件。只读投影位于状态目录的 `tickets/<ticketId>/`。需人工核查候选文件和 pending 检查项，默认进入 review 后等待人工验收。团队上限为每单 32 次执行、每版 24 个节点，默认全局并发 2，同一仓库同时最多一个团队写者。
- 关闭 `team_enabled` 或暂停后只处理在途结果与清理，恢复后继续原计划。遇到 blocked 时核对具体节点和错误，修复后用 `replan` 调整失败节点。团队任务不走单执行器的 retry 或 takeover。遇到 unknown 先保留所有目录并对账，参阅 [验证报告](reports/m3/verification.md)。

## M2 运行手册

真实执行仅支持已验证的 macOS 环境。宿主需要能启动系统沙箱。首次用旧状态前，先停机备份完整目录，当前宿主会将 SQLite schema 2–6 升级到 7。回退时恢复原备份。固定版本与认证方式见 [Gateway](apps/host/src/gateway/adapters.ts)。

```sh
pnpm demo:m2
pnpm isolation:m2
pnpm probe
```

第一条运行离线契约和故障测试，第二条实测系统隔离，第三条只探测本机 CLI。真实样例用 `pnpm live:m2 codex` 或 `pnpm live:m2 claude`，只发送合成任务和样例源码，会消耗额度。Codex CLI 0.160.1 使用现有 ChatGPT 文件登录。Claude Code 2.1.348 以 bare 模式运行，需在启动宿主或演练的受信任环境中提供 `ANTHROPIC_API_KEY`。不要把密钥写进配置、命令参数、仓库或消息。引擎程序所在目录须在受信任的绝对 PATH 中。

1. 按前述方法准备项目。先在全局和项目两层的 `permissions.allow` 添加所需的 `codex.run` 或 `claude.run`，保留 `repo.read` 和 `artifact.publish_local`。仅对允许外发的文件配置 `read_files`。两层任一 deny 都生效。
2. 先跑只读任务。写入另需两层同时允许 `worktree.write` 和 `model.write`，并在新提交上显式传 `--write --file`。每单仅支持一个现有的 UTF-8 普通文件，最大 64 KiB。下例假定 A 的基线中已有授权的 add.cjs。
3. 模型只收到任务、同单已处理请求和选定文件内容。宿主验证结构化提案后写到 `status.workspace.worktree` 下，原检出目录保持不动。用 `git -C "$TREE" diff` 人工复核，TREE 取该工作树路径。宿主不会自动执行任意仓库检查、合并或推送。

```sh
pnpm agentctl capabilities
pnpm agentctl suggest --project A --engine codex --request-id r1 "检查加法函数的符号"
pnpm agentctl suggestion "$EVAL"
pnpm agentctl submit --project A --engine codex --file add.cjs --request-id r2 "只分析加法错误"
pnpm agentctl submit --project A --engine codex --file add.cjs --write --request-id r3 "修复加法错误"
pnpm agentctl send "$TICKET" --request-id r4 "复核负数相加的结果"
pnpm agentctl export "$TICKET"
```

`EVAL` 取 suggest 返回的 `result.evalId`。路由建议只见本次请求文本，可用 `withdraw "$EVAL" --request-id r5` 撤销，不自动建单。TICKET 取写入任务的 `result.ticketId`。每次追问排队续轮，查看 `runs`、`pendingInputs` 和 `cleanup`。每个任务最多 8 轮，单轮 120 秒，宿主并发上限 2。无法保证金额上限。

可重试的执行失败时，用 `pnpm agentctl retry "$TICKET" --request-id retry1` 重试。若需跨引擎，建单时和接管时都要已授权目标引擎。确认旧运行已停止且现有产物未被改动后，可执行 `pnpm agentctl takeover "$TICKET" --engine claude --request-id transfer1`。未认证、权限拒绝和额度错误不能通过接管绕开。人工取消不可重启。若出现 `unknown`，先停派并执行 `reconcile`，保留状态目录和工作树，详见 [M2 对账说明](reports/m2/verification.md)。

## 项目结构

| 目录 | 内容 |
|---|---|
| [packages/core](packages/core) | 上游固定快照、[来源与校验值](packages/core/upstream.json)、[MIT 许可证](packages/core/LICENSE)，保留原测试 |
| [packages/storage](packages/storage) | 内存与 SQLite 存储、嵌套事务、同一套 Engine 行为测试 |
| [apps/host](apps/host) / [apps/cli](apps/cli) | 单用户宿主、命令客户端、项目授权、工作区与恢复演练 |
| [apps/m0](apps/m0) | 单写者测试宿主、模拟端口、事件身份检查、故障注入与演示 |
| [reports/m0](reports/m0/reuse-decision.md) | 验证结论、原始输出、引擎能力和限制 |

`pnpm probe` 仅探测本机 CLI 版本、帮助及认证状态。可选的 `node scripts/probe-engines.mjs --live-codex` 会使用现有 Codex 登录发出真实请求，可能消耗额度并留下用于恢复验证的会话。探测仅使用临时目录和随机字符串，不读取项目内容。详见[能力矩阵](reports/m0/engine-capabilities.md)。

M0～M6 的[原实施计划](docs/archive/M0_M6_Implementation.md)和[核心抽取设计](docs/archive/Core_Extraction_Design.md)已归档。
