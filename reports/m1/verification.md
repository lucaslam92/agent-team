# M1 多项目与独立宿主验证报告

2026-12-16 · macOS arm64 · [实施计划](../../docs/SuperAgent_Implementation_Plan_v0.1.md) · [使用说明](../../README.md)

**结论**　工作包 10–12 和 A05–A08 在单用户、本地 Git、固定模拟执行器范围内通过。原工作区和干净目录各通过 296 项测试。干净目录内连续两次启动独立进程演练，结果一致。允许继续开发 M2 的 Gateway。真实引擎、外部渠道和自动交付仍关闭。

## 验证证据

| 范围 | 实测结果 | 证据 |
|---|---|---|
| Core 与 M0 回归 | 18 个哈希及导入边界通过。原有 284 项测试通过。重复提交 10 次只生成一个 Ticket，重启后模拟完成 | [本地完整检查和 M0 演示](check.log) |
| M1 | 新增 12 项测试全部通过，覆盖收件、授权、真实文件访问、资源竞争、暂停与恢复 | [逐项日志](acceptance.log) · [测试断言](../../apps/host/tests/host.spec.ts) |
| 干净安装 | 离线复用 48 个包，下载 0。构建、类型检查、7 个测试文件共 296 项通过 | [干净目录输出](clean-check.log) |
| 进程演练 | 两轮各自创建两个临时 Git 仓库、SQLite、宿主和 CLI。竞争实例被拒，SIGKILL 后恢复成功 | [两次演练输出](clean-check.log) · [演练脚本](../../apps/host/demo.mjs) |

使用 Node 24.22.3、SQLite 3.54.1、pnpm 11.7.0、TypeScript 6.0.3、Vitest 4.1.8。干净目录使用 Apple Git 2.39.5。复制 apps、packages、scripts、examples 和根构建配置，排除 node_modules 与 dist，清空 NODE_PATH，PATH 仅包括锁定的 pnpm、Node 和系统命令。临时目录的默认 Node 20 无法启动该版 pnpm，显式选用 .nvmrc 版本后完成验证。宿主监听本机 Unix 套接字需要在允许该功能的环境运行。

```sh
pnpm install --offline --frozen-lockfile
pnpm check
pnpm exec vitest run apps/host --reporter=verbose
pnpm demo:m0
pnpm demo:m1
pnpm demo:m1
```

离线安装需要预先填充缓存。首次安装可去掉 `--offline`。本次未重新运行 DSH 上游整仓或真实模型实验，历史结果见 [M0 报告](../m0/reuse-decision.md)。

## 验收矩阵

输入采用 [fixture v1](../../apps/host/tests/fixture.mts) 和[配置样例](../../examples/m1/projects.json)。两库都有 main 分支、同名 same.txt、同号 #42 和同一别名。命令、线程、文件摘要与模拟输出均使用合成数据。每轮演练结束清理该轮临时目录，正常宿主保留数据。

| 用例 | 输入与故障 | 观察到的事件和最终状态 |
|---|---|---|
| A05 | A、B 接收 #42 和各自追问，使用同号来源事件，再尝试跨项目 attach、cancel、查询 | 两条订阅分别指向 A/app/issue/42、B/app/issue/42。各有接单回执、首轮回答和追问回答，共 3 条。越权返回 SCOPE_DENIED。A 取消后返回 stopped，retry 返回 NOT_RETRYABLE |
| A06 | 两库路径暂不可用且别名重叠，澄清后改变别名归属并重放。另交个人摘要 | 歧义返回 needs_clarification，无 Core 线程和工作区。澄清只建单一次，重放沿用原绑定。个人摘要提取首句，状态 waiting，仓库与 worktree 均为 0 |
| A07 | 暂停后推进基线，改配置路径、撤权、替换目录为软链，测试跨目录读写 | 恢复仍读取旧提交。路径漂移返回 BINDING_CHANGED，撤权终止相关任务且未投递缓存输入。子进程访问另一工作树、模拟凭证、SQLite 均收到 ERR_ACCESS_DENIED。指定文件读取和独占结果写入成功。未归档修改跨取消和重启保留 |
| A08 | 竞争实例、资源锁冲突、缺工具、暂停后两条消息、强制终止宿主和重启 | 第二实例返回 HOST_LOCKED。资源冲突回滚整次申请。缺工具返回 MISSING_TOOLS，无安装动作。修复后 retry 创建第二个 Assignment。B 原 Assignment 启动次数为 1，按第二条、第三条的顺序恢复，最终回信 5 条 |

A、B 的 same.txt 内容分别为单字节 A 和 B。两轮 SHA-256 均分别为 `559aead08264d5795d3909718cdd05abd49572e84fe55590eef31a88a08fdffd` 和 `df7e70e5021544f4834bbee64a9e3789febc4be81470df629cad6ddb03320a5c`。模拟结果另按 Ticket、Assignment、Trigger、绑定、基线和结果计算归档摘要。测试重算摘要并确认 SQLite 拒绝覆盖。

回归测试曾发现 retry 建立新执行时排入的追问需要等下一次扫描。调度器已改成继续处理本轮新创建的操作，每个操作每轮最多检查一次。测试确认重试返回时待投递队列为空，追问只有一条有效回答。

## 实现与运行边界

- **10 项目管理**　[注册表与路由](../../apps/host/src/intake)严格校验 JSON。每个 Ticket 选择一个仓库，支持显式项目、来源、唯一别名和个人任务。来源事件和命令分别去重。入站、订阅投递、执行与回信检查权限。配置版本、绑定、回执、审计和产物为追加记录。项目改路径或撤权会停止旧任务，恢复授权后需另建任务。
- **11 宿主与 CLI**　[宿主](../../apps/host/src/bootstrap/main.ts)占用状态目录锁，依赖当前用户独占的目录和 0600 套接字识别调用者，拒绝请求自报身份。[命令服务](../../apps/host/src/commands/host.ts)和 [CLI](../../apps/cli/agentctl.mjs)使用逐行 JSON。单写者同步处理，暂停允许继续收件和取消。Outbox 以本地落库为送达，status 和 export 可查。模拟执行完成一轮后等待输入，不自行验收。
- **12 工作区**　[工作区实现](../../apps/host/src/execution/workspace.ts)为每次尝试创建私有裸副本和分离 HEAD 的 worktree，禁止挂钩与外部传输，不修改源仓库。每次尝试占用独立磁盘空间。恢复核验准备标记与基线，半成品保留。个人任务仅有独立结果目录。模拟子进程只运行固定代码，使用最小环境及 Node 权限，允许读一个经授权且校验的普通文件，写一个新结果文件。
- **信任边界**　只支持受信任的本机用户、配置和本地 Git 仓库。宿主进程负责 Git 操作。外层沙箱不允许嵌套 macOS 系统沙箱，单独探测也未通过。Node 文件权限测试仅覆盖固定模拟程序，未证明能隔离任意代码、网络或同一用户下的恶意进程。真实写入保持关闭，非 fake 引擎返回 CAPABILITY_UNAVAILABLE。本轮没有验证 Linux、真实 GitHub 或多用户服务。

## 诊断与回退

1. 用 `pnpm agentctl doctor` 查看开关和待处理数，`inbox` 查收件，`events TICKET` 和 `export TICKET` 查看事件、绑定、回执与证据。相同 requestId 不同内容返回 REQUEST_CONFLICT。缺工具先修复受信任的本地环境，再用新请求 ID 重试失败任务。RECONCILIATION_REQUIRED 时先保留工作区并核查基线与手工修改。
2. 故障时运行 `pnpm agentctl pause --request-id hold-01`，将配置中的 accept_new、engine_enabled 设为 false，保留 team_enabled 和 auto_delivery 为 false。使用 `reconcile --request-id check-01` 对账。恢复前重新校验项目和权限，再打开前两个开关并执行 `resume --request-id resume-01`。
3. 需要回退时先关闭宿主，备份配置和完整状态目录，包括 SQLite、私有仓库及未归档文件。M1 使用独立的 schema 2，M0 使用 schema 1，双方拒绝打开不兼容版本。M0 演示只使用自己的临时库。不得降版本号或用旧程序写入 M1 数据。恢复备份时保留原路径并核对配置、绑定和资源锁。
