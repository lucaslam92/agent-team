# Super Agent 核心抽取与执行层详细设计 V0.1

2026-12-15 · 设计提案 · 对应 [总体架构 V0.3](SuperAgent_Architecture_Draft_v0.3.md) 的 M0–M4

配套材料包括[实施计划与验收用例](SuperAgent_Implementation_Plan_v0.1.md)、[执行约束 SQL 草案](design/execution_constraints_v0.1.sql)、[本地复用评估](DeepSeek_SuperAgent_Customization_Assessment_v0.2.md)。本文的“上游”指 `dsh-superagent-prototype` 的 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4`。所列接口、目录与默认值是拟实施方案，当前项目尚未实现。

## 1. 方案摘要

把上游的 15 个 `src/core/*.ts` 文件作为独立 TypeScript 包引入，在本项目新建单机宿主。保留一套 Router，一个 Ticket 对应一个逻辑 Worker。Worker 可以多轮调用不同引擎，必要时安排多个子任务。所有写操作由宿主校验，Agent 只交付提案、代码和证据。**最早可以使用的版本是 M2**，能从本地提交任务，指定项目或无项目，选择一种真实引擎执行、追问、取消、恢复并查看结果。M4 才提供带独立验收的自动交付。

| 决策 | 选择及原因 | 代价与约束 |
|---|---|---|
| 语言与进程 | TypeScript、Node 24、pnpm workspace、Vitest。一个常驻进程独占 SQLite，CLI 只通过本地 Unix socket 提交命令 | 与上游类型和同步事务一致。首期面向 macOS/Linux，服务未启动时 CLI 明确报错 |
| 数据 | 本机 SQLite、单写者、版本化迁移。外层聚合与内层事件在同一事务域 | 只允许一个宿主写入。并发来自子进程和 I/O，数据库事务内禁止等待外部调用 |
| 引擎 | Codex、Claude Code 实现统一端口，DSH 留作可选对照适配器 | 不加载 Cordis，不要求 DSH 账户。引擎能力以适配器实测记录为准 |
| 输入与交付 | 先实现本地 CLI、隔离仓库、可审查补丁和报告。GitHub、飞书通过独立 Source 扩展 | 本地闭环无需 GitHub 推送权限。渠道集成另列工作包，不能用本地模拟替代线上验收 |
| 工作流 | 通用运行时只理解计划、依赖、权限、产物和验收。软件研发是可注册的模板 | 模板可变，授权上限和必验项由宿主锁定 |
| 范围 | 单台开发主机，远程操作从 M5 接入，长期知识从 M6 接入 | M0–M4 不建设节点调度、远程 Runner、分布式租约、大型 Web 面板 |

## 2. 模块、依赖与所有权

```mermaid
flowchart TD
    U[CLI 或消息源] --> I[身份检查与项目解析]
    I -->|已绑定| H[宿主命令服务]
    I -->|歧义| Q[待澄清收件箱]
    Q -->|确认后重新校验| I
    H --> E[Core Engine]
    E -->|Assessor.request| F[事务内写入待执行操作]
    E -->|Executor.start / deliver / stop| F
    E -->|Outbox.send| F
    E --> S[(SQLite)]
    F --> S
    S -->|提交后领取| D[调度器]
    D --> R[Router]
    R -->|路由提案| H
    D --> W[Worker 与 Team Runtime]
    D --> O[消息与交付适配器]
    W --> G[Agent Gateway]
    R -->|可选的只读判断| G
    G --> A[Codex / Claude Code / 可选 DSH]
    A -->|标准事件| C[身份校验与去重]
    C --> H
    W --> V[独立验证与交付检查]
    V --> H
    O -->|外部事实与回执| H
```

建议使用下列目录。单独成包的标准是能独立测试且拥有清晰依赖边界，其他功能先放在宿主内部。

```text
apps/host/src/
  bootstrap/     组装依赖、单实例锁、启动对账、优雅关闭
  commands/      本地协议、授权、事务、查询与审计
  intake/        来源规范化、项目解析、Router、Policy
  execution/     Core 端口实现、工作区、调度、取消与恢复
  delivery/      本地交付、渠道回执、PR 事实与验收检查
apps/cli/        命令行客户端，默认只连接同用户的本机服务
packages/core/   上游领域源码、原始测试、许可证、来源清单
packages/contracts/  版本化消息、配置、产物和适配器类型及运行时校验
packages/storage/    SQLite、Repositories、迁移、队列与 Outbox
packages/team/       计划验证、状态转换、依赖与证据失效
packages/gateway/    引擎注册、进程监督、能力匹配、事件规范化
adapters/            fake、codex、claude-code，后续增加 dsh 与外部渠道
workflows/           software-development 及可选业务模板
tests/               契约、故障注入、跨项目、真实引擎与端到端测试
```

依赖方向为宿主组装各包，Core 只依赖自身与 Node 内置库。Team 不引用供应商 SDK，Gateway 不导入 Engine。外部插件不持有数据库连接或 Engine 对象，所有外部输入都按数据校验。接口定义中的 ID 均为不透明字符串。

### 2.1 上游逐项处置

| 上游文件 | 操作 | 新宿主的具体工作 |
|---|---|---|
| `src/core/`、`tests/core-engine.spec.ts`、`tests/stage.spec.ts` | 首次按原目录复制，保持测试相对路径 | 记录源文件哈希和 MIT 文本，在无 DSH 依赖的工作区建立测试基线。后续改动独立列补丁和回归用例 |
| `core/part.ts`、`tickets.ts`、`assignments.ts`、`errors.ts` | 首轮保留状态语义 | 将 GitHub 恢复说明、`orchestrator_report` 状态指令改为可注入文本，默认值兼容原测试。对外错误用稳定错误码映射。禁止把供应商协议写回 Core |
| `app/store.ts`、`store-read.ts` | 移植聚合读写、查询索引、嵌套事务思路 | 重建 schema 版本 1，去除 SettingsSchema、KV 和旧部署迁移依赖。Memory 与 SQLite 跑相同的 Repositories 契约 |
| `app/effects.ts`、`outbox.ts`、`passes.ts` | 复用提交后调度、退避、代次和回执设计 | 重写操作种类、领取与对账，增加取消记录、引擎运行标识、结果未知状态。剥离源注册表和 Commands |
| `policy.ts`、`admission.ts`、`app/assessment.ts` | 保留 Policy、Assessor 契约，自建实现 | 保留显式、推断、观察模式及版本重验。开发意图判断放入研发模板，允许无代码任务 |
| `app/runtime.ts`、`sessions.ts`、`executor/dsh.ts`、`background.ts` | 替换宿主和执行器 | 新建 Host、TicketExecutor、Team Runtime、Gateway。参考旧测试提取行为，避免连带引入宿主测试夹具 |
| `deployment.ts`、`infra/commands.ts`、`sources/*` | 替换全局仓库假设 | 项目注册表提供仓库、环境和权限，来源只提供事件与回信。复用解析逻辑前修正所有身份键 |
| `prompts/`、`skills/`、`client/` | 选择性移植 | 重写对旧工具名、账户和 GitHub 的引用。先提供 CLI 查询及导出，面板按实际需求再建 |

上游升级走“导入新快照 → 比较清单 → 重放本地补丁 → 原测与新增契约测试 → 人工审阅差异”。不跟踪浮动分支，不复用原生产状态目录。若后续需要迁移已有工单，单列离线导入、命名空间映射和只读核对任务。

### 2.2 五种对象不能混用

| 对象 | 生命周期 | 唯一写者 |
|---|---|---|
| Project / ConfigRevision | 长期存在，一次配置变更产生不可变版本 | Registry |
| Ticket / Assignment | 一个授权目标可重试多次，同时至多一次待启动或运行的外层尝试 | Core Engine |
| Plan / Task | Ticket 下的版本化依赖图，重试可沿用已验证成果 | Team Runtime |
| Attempt / Run | Attempt 是一个子任务的执行尝试。一次调用对应一个 Run，可在同一 Attempt 内续轮；返工或换引擎建新 Attempt | Team 分配 Attempt，Gateway 经宿主登记 Run |
| Session | 引擎特有会话，可复用或丢失。仅在同项目、同权限、同引擎且上下文兼容时恢复 | 引擎适配器 |

Assignment 表示整个 Worker 的执行权，允许多个子任务各有活跃 Run。Worker 自己的规划也作为独立任务运行。Router 的判断绑定 evalId，建单前没有 Ticket，不能虚构 Assignment。任务完成后仍可查历史，各层状态需要分别展示。

## 3. 多项目入口与授权

### 3.1 配置和绑定

```yaml
schema_version: 1
id: sample-app
aliases: [示例应用]
repositories:
  - id: api
    path: /example/repos/api
    default_branch: main
    source_ref: github/org-1/repo-101
  - id: web
    path: /example/repos/web
    default_branch: main
    source_ref: github/org-1/repo-102
knowledge: [docs/]
execution:
  preferred: codex
  fallback: claude_code
  max_parallel: 2
  required_tools: [git, node]
permissions:
  allow: [repo.read, worktree.write, local.test, artifact.publish_local]
  deny: [repo.push, auto_merge, production.deploy, live_trading]
verification:
  required: [test, independent_review]
  max_rework: 2
delivery: local_patch
```

这是配置格式示例，路径与仓库标识均为占位。登记时解析真实路径、仓库根、远端稳定身份和分支，拒绝同一来源指向不同项目的歧义映射。启动时只加载注册表；通过项目访问检查后，才探测对应仓库与工具。缺工具时列出缺失项并阻塞，不自动安装。

- 偏好按全局、项目、任务的顺序覆盖。预算取各层上限的最小值。权限取注册主体、全局、项目、任务、角色、引擎和目标允许范围的交集，显式拒绝优先。模型只能提议缩小范围。
- 建单时保存 `bindingId、projectId、configRevision、repoIds、baseCommits、policyDigest、requiredChecks、deliveryMode`。解析时记录授权后的基线提交，建单只读取已冻结记录。重试和接管沿用绑定。每次执行、读敏感资料和回信前叠加当前授权，撤权立即停发新工作、取消受影响运行并保留审计。扩大范围要单独授权和记录新版本。
- 无项目使用显式 `scope=personal`、独立目录、空仓库集合。未能识别项目时使用 `needs_clarification`，禁止退回最近项目或默认仓库。跨项目需求拆成关联 Ticket，只共享经批准的脱敏产物引用。

### 3.2 先隔离消息，再交给 Router

上游 `core/intake.ts:23–58` 先去重并向订阅者投递，后续才可能进入评估。仅在 Worker 启动时检查项目已经太晚。采用两级入口。

1. **来源收件箱**先核验来源身份、请求主体及会话访问范围。按连接、原生对象、事件种类和稳定修订号去重。无上游修订号时使用稳定消息 ID 与规范内容摘要，禁止用到达时间生成重试 ID。
2. **项目解析**优先使用可信来源绑定、显式项目 ID、已授权的 Ticket 引用，再考虑唯一别名。有冲突则隔离，保留原事件并要求原用户澄清。澄清操作须带请求 ID，防止重复释放。模型可给候选，程序验证最终归属。
3. **构造 Core 身份**。例如同号 Issue 的线程分别为 `github:p1/repo101/issue/42` 与 `github:p2/repo202/issue/42`。固定 `source=github`，把规范编码后的项目、仓库和对象 ID 写入 ThreadRef.id。Trigger.id 由来源事件键及绑定范围派生。回信地址、订阅、关联线程、CI、轮询游标、缓存和附件同样分区。来源重放时优先复用首次绑定，不能按新配置重新分流。
4. **授权后投递**。对关注该线程的所有 Ticket 检查绑定与发言权，未经授权的消息不进入可执行输入。共享群里同一项目存在不同可见范围时按 Ticket 单独分区或先隔离待澄清。所有 attach、note、bindThread、stop、查询与回信入口都核对主体、项目和对象关系。
5. **Router 判断**。宿主调用 `receive → evaluateDue`，`Assessor.request` 入队。实际交给判断器时调用 `candidateDelivered`，提交结果前核对当前 evalId、策略版本与候选集合。新任务用 `decide`，指向已有任务用 `attach`，停止用受权的 stop 决策。Worker 将越界追问用 `handback` 退回。未知判断返回 unavailable 并提供人工入口。

M1 支持确定性命令与明确指向的请求。M2 可选只读模型做语义路由，无仓库工具、不接收无关项目内容。主动推断默认 `observe`，只记录候选。切换 `auto` 仍要满足启用规则和授权。显式请求不受推断开关控制，全局停派另设暂停开关。

## 4. 从接单到执行的事务边界

### 4.1 外层端口如何落地

| 上游入口 | 同步事务内 | 提交后 |
|---|---|---|
| `Assessor.request / release` | 按 evalId 创建或撤销评估操作，保存策略版本 | 规则或只读 Router 评估。拒绝迟到决定。未交给判断器的操作另设排队超时和告警 |
| `prepareTicket` | 从 origin 对应的解析记录取不可变绑定，校验整个候选批次同一范围，写 ticket_binding，返回逻辑工作目录 | 领取启动操作后才创建 worktree。不能在钩子里 fetch 或启动 CLI |
| `Executor.start` | 按 assignmentId 登记启动意图，重复调用复用当前记录 | 检查旧执行已停、授权和资源，准备目录，启动 Worker 控制器，成功后调用 `assignmentStarted` |
| `Executor.deliver` | 按 assignmentId、inputId 记录待投递项，保持 Ticket 内顺序 | Worker 收件箱持久接收后 `inputsDelivered`，确认进入有效推理步骤才 `inputsRead`。投递失败用 `deliveryFailed` |
| `Executor.stop` | 同事务撤销该 Assignment 的执行权，取消未领取操作，登记逐 Run 停止意图 | 终止运行树、核对残留、回收资源。进程退出前禁止同一写目录的新执行 |
| `Outbox.send / withdraw` | 以消息 ID 保存原内容、绑定、目的地、发送状态 | 重验目标后发送，记录外部回执。已发消息不可假定能撤回 |
| `emit` | 保存领域审计事件和需唤醒的工作 | 投影、通知和指标异步更新，失败不能重做已提交的领域决策 |

首条任务目标从 `ticket.origin.triggerIds` 和 Mandate 构建，后续 `undelivered` 只承载追加输入。不要假设首次启动一定有待投递输入。若一个适配器无法识别已读，保留待确认状态，下一轮用消息 ID 对账。禁止把写入子进程 stdin 直接当作已读。

**区分两次启动。** `assignmentStarted` 表示宿主已建立可接收消息的 Worker 控制器，首次调用只在当前 Assignment 从 pending 转为 running 时发生。此时才允许派发具体的推理 Run。后续多轮、子任务、验证者使用各自的 runId，不重复报告 Assignment 启动。工作区准备失败时，宿主核对仍为当前 pending 尝试后才报告 failed，禁止把目录存在当成初始化成功。目录清单需记录基线、准备步骤版本和成功标记。

```mermaid
sequenceDiagram
    participant I as 入口
    participant E as Host 与 Core
    participant S as SQLite
    participant D as Dispatcher
    participant G as Gateway
    I->>E: 提交已绑定请求
    E->>S: T1 写 Trigger 与评估操作
    D->>E: 提交 Router 决定及 evalId
    E->>S: T2 原子保存 Decision、Ticket、绑定、Assignment、launch
    D->>S: T3 领取并登记执行意图
    D->>G: 提交后创建工作区与启动任务
    G-->>E: 运行事件与身份
    E->>S: T4 去重、核对归属、更新任务与下一步操作
    D->>G: 交付独立验证任务
    G-->>E: 证据和结论
    E->>S: T5 核验证据，登记交付意图
    D->>E: 交付回执
    E->>S: T6 记录回执、合法状态转换、通知
```

外层命令服务开启事务，Engine 内部的 `repo.atomic` 使用同一连接的 SAVEPOINT。任一步失败整体回滚。只有最外层提交后才能唤醒调度器，唤醒丢失由定期扫描补齐。队列保证可重试，外部操作的效果需要幂等键或结果查询才能确认。

### 4.2 存储与约束

首期一个数据库。保留 Core 的 JSON 聚合，按索引列实现查询。Team 的事件按 Ticket 排序，当前任务表是可重建投影。引擎原始日志和大文件单独保存，业务表只保存摘要与引用。下表为逻辑模型，可按查询需求合表。

| 分组 | 表与重要约束 |
|---|---|
| 入口 | `inbox(sourceInstance,eventKey)` 唯一，记录 received / needs_clarification / bound / refused；`source_cursor` 以连接和订阅范围为键。落库后才推进游标 |
| 配置 | `project_revision(projectId,revision)` 只追加，`binding(bindingId)` 含冻结配置和基线，`ticket_binding(ticketId)` 唯一。密钥只保存引用 |
| 外层 | `trigger、disposition、thread、decision、ticket` 满足 Repositories，同步维护活跃索引、threadKey 与时间索引。Assignment 以 Ticket 内记录为准 |
| 控制与调度 | `command_receipt(actor,requestId)`、`effect(kind,key)`、`outbox(messageId)`、`resource_lock(resourceId)`。重复请求同内容返回旧结果，异内容拒绝 |
| 团队 | `plan(ticketId,version)`、`task(ticketId,taskId,revision)`、`attempt(attemptId)`、`team_event(ticketId,seq)`、`handoff`。投影带 lastSeq，要求按序推进 |
| 运行 | `run(runId)` 记录引擎、能力摘要、本地监督句柄、sessionRef、执行状态、用量与当前代次。`run_event(runId,eventId)` 去重；另存拒绝原因和时间 |
| 证据与交付 | `artifact(digest)` 与独立的归属和访问记录，`verification` 绑定输入版本、提交集、验证人和规则摘要，`delivery` 绑定逻辑交付键及外部回执，`audit` 记录主体与原因 |

[执行约束 SQL 草案](design/execution_constraints_v0.1.sql)专门演示绑定、执行身份、并行边界、去重和副作用领取，可在临时 SQLite 中独立验证。它只覆盖上述逻辑模型的一部分。表中的 Assignment 引用是 Core 的同步索引，不能从索引反向改写 Ticket。

### 4.3 Gateway 契约与身份校验

```ts
type RunOwner =
  | { kind: 'router'; evalId: string; policyVersion: string }
  | { kind: 'worker'; ticketId: string; assignmentId: string; bindingId: string;
      planVersion: number; taskId: string; taskRevision: number; attemptId: string }

interface RunRequest {
  runId: string
  owner: RunOwner
  engine: string
  manifestRef: string
  workspaceRef: string
  grantRef: string
  deadline: string
  budgetRef: string
}
interface AgentAdapter {
  capabilities(): Promise<Capabilities>
  health(): Promise<Health>
  create(request: RunRequest): Promise<Handle>
  execute(handle: Handle, turn: Turn): Promise<void>
  stream(handle: Handle, cursor?: string): AsyncIterable<RunEvent>
  send(handle: Handle, input: Input): Promise<Receipt>
  resume(request: RunRequest, sessionRef: string): Promise<Handle>
  status(handle: Handle): Promise<RunStatus>
  cancel(handle: Handle, reason: string): Promise<CancelReceipt>
  usage(handle: Handle): Promise<Usage | 'unknown'>
}
```

以上类型描述接口形状。每个适配器声明 `structuredResult、stream、liveInput、resume、cancel、status、usage、sandbox` 支持等级、版本和限制。不支持返回 `UNSUPPORTED`，禁止伪造成功。先用 FakeAdapter 跑通契约，再各自选择经实测的 CLI 或 SDK 模式。用官方认证，凭证不进入项目配置或上下文。禁止把供应商自由文本当作宿主命令。

| 能力缺失或失败 | 宿主行为 |
|---|---|
| 无中途输入 | 消息留在持久队列，当前轮结束后触发下一轮。存在未处理的人类输入时禁止最终交付 |
| 不可续接或切换引擎 | 先确认旧运行终止，生成交接包，新 Attempt 和新 Session 读取目标、已验证产物、未决问题和副作用记录 |
| 无可靠状态或取消 | 标记 unknown，保留互斥并进入人工对账。不能满足任务的取消或隔离要求时在启动前拒绝 |
| 无用量数据 | 标为 unknown，使用轮次、时长和并发上限。需要严格金额上限但无法计量或预留时拒绝启动 |
| 未认证、拒绝授权、超额 | 分别记录原因，停止自动重试。仅在替代引擎已获准且满足全部约束时允许接管，不通过换引擎规避拒绝 |

**所有回调都经过命令服务**。身份来自宿主登记的进程或连接与 Run 的绑定，模型输出中的 ID 不能覆盖它。事件至少包含 `schemaVersion、runId、eventId、sequence、kind、payloadRef、occurredAt`。有序流按来源序号处理，缺口先暂存并请求补齐；无序来源由本地监督器持久编号，无法判定的重复结果进入对账。

```text
atomic {
  写入或匹配 (runId, eventId)，同键异内容隔离
  若是清理回执，只更新原 Run 的退出及资源，不恢复其业务写权
  校验绑定、当前 Assignment、活跃 Attempt、Run、任务修订和授权
  拒绝过期或已取消结果，记录原因并提交审计
  追加 Team 事件，更新投影，登记后继工作
  只有 Worker 汇总器能调用 Engine.report / inputsRead / turnEnded
  若请求 ready，额外核对目标版本、必要证据、未读输入和交付回执
}
```

`Engine.report(ticketId, report)` 和 `inputsRead(ticketId, ids)` 缺少 Assignment 参数。调用前须在同一事务重新读取 Ticket，对已读回调另查输入归属。子任务成功不能直接写外层 ready。旧计划上未变的运行要有显式的版本沿用记录，禁止只凭 taskId 接收旧结果。

| 适配器事件 | 宿主如何消费 |
|---|---|
| `run.started`、`usage.updated` | 记录监督句柄、首个事件时间与累计用量。累计值按最新序号覆盖，不能重复相加 |
| `input.accepted`、`input.consumed` | 前者记录适配器回执，后者仅允许 Worker 对自己收到的 inputId 确认已读。子任务无权标记用户消息 |
| `proposal.submitted`、`artifact.proposed` | 按 schema 验证提案，归档候选产物。会话文本和进程退出码不能直接改变验收结论 |
| `run.finished`、`run.failed` | 核对输出完整性与当前写权，更新 Attempt，触发后继任务或 Worker 汇总。缺失必需结果时不能判成功 |
| `run.cancelled`、`run.lost` | 只在确认停止后释放资源；失联标记 unknown 并排队对账。已撤权运行只接收清理信息 |

### 4.4 停止、重试与崩溃恢复

- **暂停**只阻止新评估和派发，保留收件、审计、取消与对账。已运行任务继续到安全点。**停止**先调用 `stopTicket` 撤销业务执行权，随后向所有子任务发取消、限时等待、终止受控进程组并校验退出。界面分列“已停止接单执行”和“资源清理中/已完成/未知”。未知时保留锁，禁止复用 PID 直接杀进程。
- **重试**先用 `canRetry`。上游 `retryTicket` 同一事务内请求旧 stop 和新 start，调度器必须让新启动等待旧清理成功。子任务返工只换 Attempt；整个 Worker 无法继续才换 Assignment。输入重投按 inputId 识别。
- **启动恢复**取得数据目录独占锁，校验 schema，扫描未完成操作、运行和锁，逐项匹配进程身份、会话、工作目录及外部回执。确认存在且可接管就恢复读取；确认结束且有结果就补记；确认丢失才考虑 `assignmentInterrupted`。上游 `tickets.restart` 会直接创建新尝试，宿主必须先证明旧运行不再写入。已等待或已阻塞的任务保留原状态。
- **重放边界**外层按 SQLite 已提交聚合恢复，内层按 seq 重建投影。重建投影只计算状态，禁止执行 CLI、重复推送或发送消息。事务外创建的临时文件按摘要认领或隔离。

| 故障点 | 重启后的唯一合法动作 |
|---|---|
| 决策写入中途，事务未提交 | 回滚，无工作目录、无启动、无回信 |
| 已提交 launch，尚未领取 | 扫描领取原记录 |
| 已登记 launching，进程可能已启动 | 先按 runId 和监督记录对账，无法证明未启动则进入 unknown |
| 进程结束，回调重发 | 以运行身份、事件 ID 和终态检查保证一次业务转换 |
| 消息、PR 或部署已发出，回执未落库 | 查外部幂等键或唯一标记。无法确认时人工核对，禁止自动重复 |
| 取消与完成并发 | 以宿主事务提交顺序裁决。取消先提交则成功结果只留审计，完成先提交则返回当前终态 |

## 5. Worker、动态团队与工作空间

### 5.1 简单任务和复杂任务共用协议

Worker 是每个 Ticket 的逻辑负责人。一次唤醒只读取目标、当前计划摘要、待处理事件和必要产物索引，输出 `direct、propose_plan、revise_plan、ask、submit_for_review、stop_with_reason` 之一。宿主校验后持久化。无效提案带错误返回，达到修正上限后转 blocked。只有获得明确停止授权的主体能停止整个 Ticket。

- **简单路径**创建一个任务、一个 Attempt，可直接执行，不要求生成角色表或完整开发文档。只读问答可按策略做结构校验并交付。涉及关键代码、权限或业务结果时仍须独立验证。
- **复杂路径**Worker 提议有向无环图，按需指定 Role Profile、Skill、依赖、写入范围和验收条件。调度器只派发依赖已满足、资源已取得且权限有效的节点。完成事件触发后继任务或唤醒 Worker，不让 Worker 长时间占用推理会话等待。
- **重规划**提交 `expectedPlanVersion + reason + changes`。检查版本、循环依赖、悬空引用、写冲突、预算和必验项。变更节点增加 revision，按引用的契约与产物摘要计算受影响的下游闭包；撤销受影响的运行写权，保留历史证据并标记失效。未受影响的已完成节点记录复用依据。未授权的扩大范围、删减验证、提高预算进入人工决策。

| 协议 | 最少字段与用途 |
|---|---|
| Role | roleId、职责、能力、候选引擎、工具上限、可访问资料。可选配置，不要求预先固定职位 |
| Task | taskId、revision、objective、dependsOn、inputRefs、outputSpec、writeSet、requiredChecks、budget |
| State | ticketId、planVersion、lastSeq、节点状态、活跃尝试、锁、等待原因和剩余预算 |
| Event | ticketId、seq、type、actor、causationId、payloadRef、schemaVersion、time。用户可追溯一次转换由谁触发 |
| Handoff | fromAttempt、toTask、已完成项、输入版本、产物摘要、未决事项、已发生的外部动作及下一步 |
| Artifact | artifactId、owner、digest、mediaType、size、producerRun、输入引用、各仓库 commit 或补丁摘要 |
| Verification | checkId、verifierRun、subjectDigest、criteriaVersion、verdict、evidenceRefs、失败原因和重验范围 |

建议 Task 转换为 `pending → runnable → running → review → accepted`。需要追问进入 waiting，资源或授权缺失进入 blocked，明确失败进入 failed。等待满足后回 runnable，返工创建新 Attempt，取消进入 cancelled。历史 accepted 结果保持原记录，新 revision 重新计算状态。Run 的 `unknown` 单列展示，不等同于 failed。

### 5.2 工作区、权限和预算

```text
<state>/agent.sqlite
<state>/tickets/<ticketId>/
  objective.json  roles.json  workflow.json  state.json
  events.jsonl    decisions.jsonl
  manifests/      handoffs/   artifacts/     reports/
<work>/<projectOrPersonal>/<ticketId>/<repoId>/<writerId>/
<scratch>/<runId>/         临时输出和受控日志
```

状态文件为只读投影，用临时文件写入后原子替换，带 lastSeq 和版本。Agent 仅能读获准的 Manifest、指定资料和自己的工作目录，提交候选产物到暂存区。宿主校验类型、路径、摘要和归属后归档。路径真实化并防止符号链接越界，权威数据库和其他项目目录不暴露给子进程。

每个仓库从冻结的 baseCommit 建 worktree。首期同一 Ticket 内同仓库只允许一个写者，跨仓库可并行。后续同仓库并行需要独立 worktree、集成任务和集成后重验。锁名包括真实仓库身份、写目录、端口、设备和部署目标。按固定顺序申请，失败释放本轮已取得的空闲资源。退出时只清理有归属记录且无未归档修改的目录，不重置用户工作树。

采用独立系统身份或沙箱限制文件、网络、命令和凭证访问，默认不继承完整环境。引擎服务登录由授权执行环境持有。无法提供所需隔离时拒绝相关运行。默认禁止自动合并、生产部署、实盘交易及任意系统安装。审批记录绑定主体、项目、具体动作、目标版本、有效期与一次性请求，重规划改变对象后重新判断。

建议试运行默认全局 2 个活跃引擎调用、每 Ticket 2 个、单写目录 1 个，预留不依赖模型的停止和状态查询通路。启动前预留预算，结束后按实际用量结算。超时、轮次、并发和费用分别记录。示例值可在 M2 实测后调整。

### 5.3 开发工作流示例

沿用[研发工作流 V0.1](SuperAgent_Software_Development_Workflow_Design_v0.1.md)。以“消息撤回后离线设备重连仍显示正确状态”为例，项目含 api 与 web 两个仓库。

| 任务 | 依赖与输出 | 调度或失败处理 |
|---|---|---|
| T1 需求与 T2 逻辑契约 | T1 产生 REQ-01、REQ-02；T2 依据 T1 固定状态转换、重复事件与重连规则 | 缺失关键约束时提问，不凭空确定接口 |
| T3 独立评估 | 只读 T2 与项目规模摘要，输出 direct / split / blocked | split 时增补共享规则、子契约与覆盖评审，完成后才进入端侧设计 |
| T4、T5 端侧实现 | 依赖已通过评审的契约，分别做影响分析、详细设计和实现 | 可由不同引擎并行，每个节点只获得本仓库写权。按复杂度拆出单独设计节点 |
| T6 集成验证 | 引用两端确切提交和 REQ 清单，在独立环境验证重连、幂等和失败反馈 | 若仅 Web 缓存错误，重开 T5 与 T6，保留 T4。共享逻辑变更则回到 T2 并重新计算影响 |
| T7 交付 | 依赖有效的 T6 证据，生成两份补丁、验证报告和需求映射 | 任一提交变化均使旧集成验证失效，禁止发布旧报告 |

每次推理使用 Context Manifest，记录必读与按需资料、激活 Skill、可发现 Skill、输入摘要、剩余预算和期望输出。预算不足先提交可审计交接包。知识索引仅帮助检索，代码结论回到对应版本的源码。非开发场景可替换整套节点。

## 6. 独立验收与外层结束条件

执行人提交候选结果，宿主生成 `subjectDigest`，涵盖目标版本、各仓库基线与提交或补丁摘要、必验规则版本和输入产物摘要。关键结果由独立会话在隔离副本上复核，验证者与实现者分开，验证者无权修改受验代码或规则。测试命令由受控执行层产生真实回执。验收依赖可信测试与证据，不能只采信另一段模型文本。

| 内部情况 | 外层行为 |
|---|---|
| 正在执行、自动返工、验证中 | `progress`，避免单个子任务把整个 Ticket 提前关闭 |
| 等待新事件或需人回答 | 无问题报 `waiting`，需人时提交带 question 的合法 Report，记录问题与原始消息归属 |
| 缺资源、权限不足、状态未知 | `blocked`，列出所缺条件；人工输入不能直接解除权限或未知操作的限制 |
| 失败且可定位 | 只重做受影响节点，建议最多 2 轮。相同失败无新证据时提前停止，耗尽后报 `failed` |
| 无需继续且没有交付物 | 按授权范围核实原因才允许 `dropped`，禁止用它绕过未通过的验证 |
| 本地交付 | 确认所有必验项通过、无未处理输入、结果已落盘并可读，再报 `ready`，上游无关联 PR 时会直接变为 completed |
| PR 交付 | 先持久化目标 PR 集及回执、绑定受跟踪线程，再报 `ready` 进入待评审。外部 merged、closed 与内部验证各自记录 |

**PR 关闭事件必须走宿主。** 在固定上游版本上用内存仓库创建一条执行中的 Ticket，绑定一个 own PR，最新报告为 progress，此时调用 `threadClosed(..., 'merged', ...)` 可直接结束 Ticket。此行为符合上游现有外部关闭语义，不能作为独立验收的证明。

首期本地补丁交付不依赖 PR。启用 PR 后，Source 只写入外部事实账本，禁止直接调用 Engine。宿主按仓库、PR、head 和外部修订号处理重开、变更与重复事件。未通过验收时只展示“已合并，待验证”并告警。所有必需 PR 均已核对、当前验收有效、没有新输入时，才向 Core 释放对应关闭事件。多 PR 混合关闭、未合并、已撤销或 head 不符转人工处理，不能拿最后一个 PR 的结果代表全部。恢复后先对账，禁止重复 bind 已关闭线程。当前阶段只允许一个受控交付批次，已结束工单若需不同交付集合则新建关联 Ticket。

## 7. 观测、运维与演进

本地命令建议提供 `doctor、project validate、submit、clarify、status、events、send、cancel、retry、pause、resume、reconcile、export`。变更请求携带 requestId，涉及改计划或审批时带 expectedVersion。身份由本地连接和访问策略确定，不信任请求体自报的角色。状态页最少显示 Ticket、Assignment、任务图、当前引擎、等待原因、用量、证据、最近失败和清理状态。日志只记录脱敏摘要与引用。

本地协议首版使用 UTF-8、逐行 JSON。示例为一次明确选定项目的请求和收件回执。异步处理时先按 intakeId 查询，建单成功才返回 ticketId。重试原请求须保留 requestId。

```json
{"v":1,"requestId":"demo-01","op":"submit","args":{"projectId":"sample-app","repoIds":["web"],"engine":"codex","objective":"修复重连后消息状态不一致"}}
```

```json
{"v":1,"requestId":"demo-01","ok":true,"result":{"intakeId":"in-01","state":"bound","ticketId":null}}
```

命令失败统一返回 `ok=false` 和 `error{code,retryable,message,ref}`。典型错误包括 `SCOPE_DENIED`、`VERSION_CONFLICT`、`CAPABILITY_UNAVAILABLE`、`RECONCILIATION_REQUIRED`。歧义为已收件的待澄清状态，只返回当前主体可见的候选。查询事件使用 `ticketId + afterSeq` 增量读取，客户端断连不会取消任务。

监控队列最老等待时间、未确认操作、取消延迟、被拒绝的过期回调、重试数、成本未知次数和验证失败原因。启动发现 schema 过新、数据锁冲突或恢复失败时进入只读诊断。迁移前暂停新派发，完成对账并使用一致性备份。恢复备份后必须核查备份时间之后的外部操作，不能按旧队列直接重放。

M5 通过[环境与远程操作设计 V0.2](SuperAgent_Environment_Remote_Operations_Design_v0.2.md)接入已授权测试目标，沿用目标互斥、操作身份与结果对账。M6 增加项目知识索引和历史经验，检索继承项目权限。只有在 M4 验收通过且有实测瓶颈时才讨论分布式执行。
