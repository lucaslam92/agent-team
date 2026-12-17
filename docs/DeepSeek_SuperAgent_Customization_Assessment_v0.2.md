# DeepSeek SuperAgent 定制能力与复用边界 V0.2

2026-12-14 · 本地版本 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` · 源码核对与独立 Core 冒烟测试

本文补充[复用初评 V0.1](DeepSeek_SuperAgent_Reuse_Assessment_v0.1.md)，按[总体架构 V0.3](SuperAgent_Architecture_Draft_v0.3.md)和[软件开发工作流草案](SuperAgent_Software_Development_Workflow_Design_v0.1.md)评估。下文的源码路径相对 `dsh-superagent-prototype` 根目录。

**选型建议**　单仓库研发助手可以直接定制上游。对于统一管理多个项目、可选 Codex 或 Claude Code、按任务组织团队的目标，优先复用 `src/core` 管理外层任务，把 DSH 作为可选执行环境进行验证。首轮验证聚焦两个仓库的事件隔离和一次外部执行的完整生命周期。现有证据足以支持独立验证 Core，尚不足以决定是否替换整个宿主。

## 1. 不改 TypeScript 能做到什么

| 需求 | 定制入口和效果 | 边界 |
|---|---|---|
| 从哪里接单 | Sources 可选 GitHub 通知，扩大到新 Issue、PR、评论、默认分支 CI。飞书可按群选仅提及或全量，配置私聊 | 当前宿主启动检查仍依赖一个具备推送权限的 GitHub 仓库 |
| 谁能派单，何时主动处理 | Policy 按来源配置人员、机器人、准入表和自然语言规则。支持飞书群成员同步。Eval 有 `off / observe / auto` 三档，默认 `observe` | 三档控制推断任务。获准的显式请求在三档下都能接单。推断任务还要通过实现意图、明确目标和规则匹配等检查 |
| Router 与 Worker 各用什么模型 | `eval.model` 和 `executor.model` 分别设置 DSH 可解析的 provider、model 和可选 reasoningEffort | 设置用于初始化新会话，已有选择保留。不能在这里把会话运行器切换成 Codex CLI 或 Claude Code |
| 团队怎样工作和沟通 | Prompts 可改沟通、范围、交付要求，覆盖路由、执行、交接等内置段落，增加团队 Skill。支持预览、历史和恢复 | 后续模型请求会读取新版本。提示词可表达操作规范，不能保证审批、权限隔离或必经流程 |
| 每个任务如何准备环境 | Execution 设置任务目录、`prepare` 脚本、禁用命令名、并发数。可用脚本创建 worktree 和准备依赖 | 目录已存在时跳过准备。并发默认 3，可设 1–16，人工消息或状态请求还有一个额外唤醒槽。并发计数针对 Ticket，不能直接限制全部子进程 |
| 怎样接入自己的管理界面 | 本地管理 API 可读状态、来源、设置，按版本保存配置和提示词，暂停处理、重试和停止任务 | 文档只承诺部分路由。当前管理接口没有通用的外部任务提交入口，其他面板内部路由可能变化 |

主要依据为 `src/policy.ts:40–105`、`src/limits.ts`、`src/app/sessions.ts:150`、`src/app/role-models.ts`、`src/app/prompts.ts:14–39`、`src/executor/dsh.ts:238–268,434–436`、`src/app/http.ts:156–212` 和 `docs/002–006`。

**可以先做的开发流程示例**　给 Worker 增加 PRD、Design Contract、Dev、Verify 四个团队 Skill。在任务范围中约定简单修复直接进入开发，跨端变更先输出契约和影响清单。在交付要求中约定 PR 附提交号、验证命令、测试结果和未覆盖项。这样可以试验流程是否好用。若要求验证者必须与实现者独立、证据必须对应当前提交，需要由程序检查，再放行交付。上游自动合并条件也写在提示词里，强制审批应交给仓库保护规则执行。

## 2. 哪些地方适合写扩展

| 需求 | 可以复用的部分 | 需要写的部分 |
|---|---|---|
| 企业微信、内部工单、Webhook | `SourceKind`、`SourceRegistry`、消息去重、线程订阅、Outbox 回信 | 实现事件转换、范围和身份校验、上下文读取、回信及游标。按 `docs/008-cookbook.md` 注册插件、构建入口与导出。新增来源不会移除 GitHub 部署检查 |
| 自有 Router 或规则引擎 | `Policy.gate`、`Assessor.request/release` 和 `Engine.decide` | 实现候选评估、过期处理、路由和跟进。若继续使用现有宿主，还要处理主会话工具及通知。替换 Assessor 只覆盖其中一部分 |
| 外部编码引擎 | `Executor.start/deliver/stop`、`EngineOptions.prepareTicket`、任务状态回调 | 在事务里登记待执行工作，提交后启动进程。保存外部会话 ID、处理追加输入、取消、重启对账和迟到事件。现有 Runtime 直接创建 DshExecutor 和 MasterAssessor |
| 项目助理按需组队 | Worker 可使用 DSH 子 Agent、消息与后台任务。外层 Ticket 可记录等待、阻塞、失败和交付 | 在 Ticket 内维护版本化任务图、依赖、角色权限、产物、验证与返工。Assignment 表示一次执行尝试，不能直接当并行角色节点 |
| 调用本地验证或远程部署工具 | 已有 shell、Skill 和目录准备机制，可调用已有脚本 | Worker 有工具白名单，新增原生工具要检查预设与 `workOnly`。远程目标授权、互斥、审批和中断对账交给受控工具执行 |

主要依据为 `src/sources/kind.ts`、`src/sources/registry.ts:20–51`、`src/core/ports.ts`、`src/core/part.ts:7–18`、`src/app/runtime.ts:121–153`、`src/app/effects.ts`、`src/app/sessions.ts:61–62,289–311`。

## 3. 三个会影响架构的具体问题

### 多仓库必须在事件入库前区分项目

在当前单仓库假设下，GitHub 新 Issue 的事件 ID 由 `key('github-issue', String(issue.number))` 计算，线程使用 `github:<编号>`。如果直接把两个仓库的 #42 接进同一数据库，第二条新 Issue 会命中去重，后续讨论也可能混入同一线程。等到 Router 判断项目或执行 `prepare` 时已经太晚。

建议在来源层把仓库稳定标识纳入事件、线程、回复地址和游标。飞书等入口需要先解析项目，歧义时禁止自动访问仓库。建单时用 `prepareTicket` 绑定已解析的项目 ID 和配置版本，后续重试复用绑定并重新核验当前权限。还需调整部署检查、命令目标和回信路径。短期按仓库拆分独立实例和状态目录可以避免共享去重空间，代价是没有统一 Router。

依据为 `src/sources/github-trigger.ts:8–9,82–88`、`src/core/intake.ts:23–39`、`src/core/tickets.ts:49`、`src/app/setup.ts:79`、`src/deployment.ts:87–105`、`src/infra/commands.ts:66–97`。

### 外部执行结果要核对当前执行尝试

`Engine.report(ticketId, report)` 只接收任务 ID 和报告，内部选取当前运行或最近一次 Assignment。本地模拟中，第一次执行失败后重试，第二次启动后直接转交第一次的迟到 `ready`，第二次执行被写入这份报告，无跟踪 PR 的 Ticket 随即完成。该实验模拟外部适配器遗漏校验的后果，未证明原生 DSH 路径会产生这种回调。

建议外部事件带上 `ticketId + assignmentId + runId + eventId`。在同一事务内校验当前执行身份、去重并回报。旧事件只留审计记录。独立验收也要在回报 `ready` 前核对提交和证据，避免任务提前结束。

依据为 `src/core/engine.ts:239`、`src/core/assignments.ts:99–131`。

### 工作目录分离不能承担授权隔离

上游两个预设均以宿主 OS 用户的 `danger-full-access` 权限运行。命令包装和禁用列表只影响按名称调用，worktree 只分开代码目录。多项目并用时，需要在执行层约束可见目录、凭据和部署目标，不同信任范围宜使用独立账号或隔离环境。详见 `docs/006-deployment.md` 的 Permissions and isolation。

## 4. 验证结果与下一步决策

只复制 `src/core` 到临时目录，使用 Node 24.22.3 的 `--experimental-transform-types` 加载源码。该目录对外仅导入 Node 内置的 `node:crypto`。以 `MemoryRepositories`、模拟策略、评估器和执行器驱动真实 Engine，未加载 DSH。

| 已执行的实验 | 结果 |
|---|---|
| 重复发送同一条消息，接受任务，准备任务元数据，追加消息并回报已读 | 重复事件被识别，执行器收到启动和投递请求 |
| 无跟踪 PR 时回报 ready | Ticket 进入 completed |
| 复用同一内存仓库重新创建 Engine，重复报告同一次执行中断，再停止 | 只产生一次替代执行，停止回调触发 |
| 失败后重试，再转交缺少执行身份校验的旧报告 | 新一轮正常启动，随后复现误完成风险 |

没有运行完整 `pnpm check`，没有验证 SQLite 跨进程恢复、真实 DSH 会话、第三方引擎或线上渠道。Core 可独立运行的结论不涵盖 Store、Settings、Sessions 和面板，尤其 `src/app/store.ts` 仍导入项目的 SettingsSchema。

**建议的下一轮验证**　用两个测试仓库的同号 Issue 验证建单、回复和权限互不串用。再接入一种外部引擎，测试追加输入、取消、重试、迟到结果及进程重启后的对账。若 DSH 仅负责可替换的会话执行，且现有面板和渠道复用收益明显，可继续保留宿主。若无仓库任务和独立路由仍受全局部署限制，优先采用独立 Core 宿主，再接第二个引擎和动态团队。
