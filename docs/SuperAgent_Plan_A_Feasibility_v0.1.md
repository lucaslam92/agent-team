# 方案 A 优先 · DeepSeek SuperAgent 原版复用评估与改造方案

2026-12-17 · 评审稿 V0.1 · 单机、多项目、本地交付

> **历史版本。** 采用 Codex CLI 与 ChatGPT Pro 后，主会话、工具接入、存储选型和工期请以 [V0.2 复用评估](SuperAgent_Plan_A_Feasibility_v0.2.md) 和 [V0.2 分阶段计划](SuperAgent_Plan_A_Implementation_v0.2.md) 为准。本版保留 DSH 原生运行路线的对照资料。

**建议进入方案 A 的隔离原型验证，暂缓整体迁移。** 让 DeepSeek 原版主会话判断请求归属，让每张工单的原版 Worker 持续负责分工与决策。项目助理优先把调查、实现、测试交给独立 Agent。DSH 负责会话和消息，现有 M2 负责受控的外部 CLI 执行，M3、M4 和 M6 提供协作、验证和知识能力。原版提供了这一方向所需的扩展入口，但不能把当前项目的配置直接放进上游包启动。

**最先要证明的事**是一名真实 Worker 能否接到目标、派出调查者，在自己结束本轮后收到结果并自主决定继续、改派或询问。成功标准包括决定实际生效、重启不丢结果、停止后不再派发。无需先做多引擎切换或全量迁移。

| 评审问题 | 判断 | 做决策前还缺什么 |
|---|---|---|
| 原版 Router、Worker、Session 能保留多少 | 源码路径明确，建议保留角色划分、会话生命周期、候选评估、工具交互、消息投递和事件反馈 | 用隔离的 DSH 配置实测完整一轮。原版默认允许 Worker 自己实施，需要收窄工具和改职责提示 |
| 原包不改能否本地运行 | 当前固定提交无法在无 GitHub 配置时进入正常接单状态 | 增加本地启动与来源适配、工作区绑定、回信和完成条件。不能靠禁用监听器解决 |
| Codex、Claude Code 能否接入 | 可作为外部子任务执行端。已找到 DSH 的提供方接口及上游实验插件 | 原版主会话仍需可用的 DSH 模型。外部执行、工具权限、结果回传、撤销和隔离还需验证 |
| 是否需要自己实现动态业务编排器 | 无需预置通用业务流程。Worker 可以边调查边决定后续任务 | 需要可核验的委派、交接、结果归档、待办恢复与验收约束 |
| M0–M6 是否保留 | 按模块保留。Core、证据、隔离、知识来源、故障用例价值最高 | 不同时运行两套工单调度器，不共享旧库文件，不把模板计划或自动返工作为 AI 决策 |

**范围与假设。** 本阶段只在一台开发机运行，保留多项目、多仓库和个人任务。排除飞书、GitHub Issue 自动接单、自动提交 PR、GitHub Actions 和多服务器调度。远程工具默认关闭。Claude Code 与外部服务器真实验收继续保留。方案 A 的关键假设是可为 DSH 主会话配置有工具调用能力的推理服务，当前没有验证账户、费用或模型可用性。若只能使用两个 CLI 的登录态，这个前提需要先单独验证。

**阅读顺序**　选型与版本见第 1–2 节，原版保留范围见第 3 节，项目助理如何工作见第 4 节，外部引擎见第 5 节，M0–M6 去留见第 6 节，迁移、验收与回退见第 7–9 节。

## 1. 证据范围与复核方法

本报告补充[上一轮 24 项决策复核](SuperAgent_AI_Decision_Review_v0.1.md)和[早期复用评估](DeepSeek_SuperAgent_Customization_Assessment_v0.2.md)，重点回答“哪些原版实现能原样留下，哪些必须改接口”。以[总体架构](SuperAgent_Architecture_Draft_v0.3.md#L52)和[研发流程仅作参考的原则](SuperAgent_Software_Development_Workflow_Design_v0.1.md#L42)为目标。

- **已核对**　上游本地干净检出 [deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/README.md) 的提交 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4`。下文原版源码链接均固定到该提交。原型与内部产品的行为不能画等号。
- **已核对**　当前项目工作区包含未提交文件，按磁盘内容评估。两份 Core 源目录递归比较无差异。现有校验器本次通过全部 18 项哈希及导入边界。其余 M0–M6 结果引用历史报告。
- **已核对**　本机 Node 24.22.3，全局 DSH 0.2.2-rc.5、Cordis 4.1.0。读取实际安装包的源码、声明、工具目录，以及 npm 固定版本的元数据、类型声明和实验插件源码。没有把插件安装进项目。
- **尚未运行**　本次没有改业务代码、修改配置、启动 DSH 服务、调用模型、连接外部测试服务器或重跑全量测试。报告中的新接入路径、性能和验收案例都是待验证方案。接口存在只说明有扩展入口。

## 2. 版本选择决定复用成本

### 2.1 同一个项目有三套不同的版本依据

| 依据 | 已核对事实 | 选型影响 |
|---|---|---|
| 原型开发基线 | [package.json](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/package.json#L55) 的 DSH 范围为 `^0.2.1-alpha.2`，开发依赖固定到 0.2.1-alpha.2，Cordis 4.0.5-alpha.1。上游是带 Cordis 补丁的私有源码包 | 用于复现原型构建与原测试。开发依赖版本不能直接当作本机运行版本 |
| 原型发布说明 | [部署文档](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/docs/006-deployment.md#L76)明确示例为 [DSH 0.2.1-rc.3](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.2.1-rc.3)。其发布依赖选择 Cordis ~4.0.5。抽查 rc.3 包声明，原版所用的子任务等待、列举、清理、会话检查接口仍存在 | **首选隔离验证基线**。单独核实插件加载和 peer 依赖，不能由版本号推断整套配置可用 |
| 本机已装 | [DSH 0.2.2-rc.5](https://www.npmjs.com/package/@deepseek-ai/dsh/v/0.2.2-rc.5)，Cordis 4.1.0。会话检查和子树生命周期接口已变化。该版有独立发布的 OAR 实验插件，本机 DSH 依赖目录未发现这两个包 | **第二条兼容性验证线**。不替换全局环境，不把 rc.5 插件混入 rc.3 的运行时 |

### 2.2 已定位的接口差异

| 位置 | 上游和 rc.3 | 本机 rc.5 | 必须验证的行为 |
|---|---|---|---|
| [后台等待](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts#L16) | waitForChildren、listChildren、drainChildren | 公开服务为 waitForTreeWork、listDescendants、drainDescendants。枚举范围及清理参数不同 | 直接子级与整棵子树范围不同。停止一张工单不能漏掉外部执行，也不能误停其他工单 |
| [会话证据读取](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/resources.ts#L115) | sessionController.inspect 返回事件 | 当前控制器公开 events 等分页读取接口，未见同名 inspect | 验证分页、历史恢复、取消及访问范围，尤其是已卸载会话 |
| 外部子任务启动 | rc.3 的 SubagentActivationSpec 在 request 内传任务与父 Agent | rc.5 的对应字段展开到顶层，另有命名及能力校验 | 分版本适配，固定关联父会话、任务、调用和取消句柄 |
| [Worker 预设](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/cordis.patch.yml#L102) | 原型设置 modelSelection、modelDiscovery 和 agentPreset。rc.3 工具声明中见 modelSelectionSettings，未见前两个同名字段 | 本机工具配置出现 modelSelection 和 modelDiscovery | 需检查有效工具清单与模型选择功能，不能只看 YAML 或构建通过。不能据静态差异断言整个 rc.3 无法启动 |
| 实验外部委派 | npm 精确查询两个 OAR 包在 0.2.1-alpha.2 和 0.2.1-rc.3 均没有对应版本 | 0.2.2-rc.5 两个包均存在，依赖同版 DSH 接口及 Cordis ~4.1.0 | OAR 只作为 rc.5 路线的对照。rc.3 首先验证自身子 Agent 和现有 Gateway 的适配 |

**复核入口。** 对照 [rc.3 子 Agent](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent/v/0.2.1-rc.3)、[rc.3 会话控制器](https://www.npmjs.com/package/@deepseek-ai/dsh-api-session-controller/v/0.2.1-rc.3)、[rc.3 委派工具](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-subagent/v/0.2.1-rc.3)，以及 [rc.5 子 Agent](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent/v/0.2.2-rc.5)、[rc.5 会话控制器](https://www.npmjs.com/package/@deepseek-ai/dsh-api-session-controller/v/0.2.2-rc.5)、[rc.5 委派工具](https://www.npmjs.com/package/@deepseek-ai/dsh-tool-subagent/v/0.2.2-rc.5)。rc.3 重点看发布包的 index.d.ts、types.d.ts 与工具配置。rc.5 重点看 dsh-subagent 的 src/index.ts 第 267、351、404、427、522 行，src/types.ts 第 29 行，以及 dsh-api-session-controller 的 src/index.ts 第 525–544 行。

**建议**　首轮以原版部署文档的 rc.3 为对照，不把 rc.3 当作已批准的长期生产基线。若预设、工具或模型参数无法兼容，先记录最小适配差异，再选择是否升级到 rc.5。两个版本各用独立 Profile、状态目录和临时项目，禁止复用已打开的用户 Session。

## 3. 原版哪些可以保留，哪些必须动

### 3.1 保留真实决策链

1. 本地请求带来源身份和线程键，进入 [SourceRegistry](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/registry.ts#L20) 和 [Passes](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/passes.ts#L22)。Engine 负责准入、归属记录、去重与候选生命周期。
2. [MasterAssessor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L93) 通过持久化 effect 把候选卡送到主 Session。实际投递后确认 candidateDelivered。Router 读取允许的上下文，在[路由工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L88)中判断新建、挂接、停止或忽略。已归属消息优先由对应 Worker 判断。
3. [DshExecutor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L424) 为工单准备目录，取得 `worker-<ticketId>` 对应的持久会话，发送任务与输入。[Sessions](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L138) 负责模型初始化、工具、Prompt 和 Skill 装配。
4. Worker 选择调查对象、发出委派、结束当前推理轮次。子任务返回后原会话接收结果、重新判断。只有计划明确授权、条件满足的机械动作可由运行时直接完成。
5. Worker 使用[退回与汇报工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L66)处理越界消息、进度和待决问题。主会话负责将需要用户处理的信息送回发起线程。最终完成须通过本项目独立验收和回执检查。

原版已经有一套“模型可调用工具 → 宿主校验 → Engine 记录 → 事件再次唤醒”的交互方式。**保留这个循环，不额外创建一个替代主会话的规划器，也不让第二个模型审核每一个普通路由决定。**

### 3.2 源码级边界

| 模块 | 建议 | 保留内容 | 本地适配与理由 |
|---|---|---|---|
| [Core](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/core/engine.ts#L45) | 原样保留 | Ticket、Assignment、输入、评估、挂接、退回、汇报、重试与生命周期 | 同一工单运行时只有一个 Engine 实例负责状态变更。扩展数据单独存，Core 升级按清单复核 |
| [Runtime](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L96) 与 [入口](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/index.ts#L8) | 保留组合顺序，维护小范围源码差异 | 初始化、依赖装配、服务启停、事件通知 | Runtime 直接构造 Store、Sessions、DshExecutor 和 Assessor，没有完整的外部替换工厂。增加本地部署模式和团队工具注入点。首期保留必要的 DSH 服务，管理入口限定本机 |
| [主会话](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/orchestrator.md#L1)和[路由指令](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md#L5) | 保留职责与工具语义 | 判断归属、辨别追问、接收简报、向用户提问 | 去掉单 GitHub 仓库、PR 和外部渠道假设。增加多项目别名、个人任务及冲突处理。Router 不制作项目实施步骤 |
| [评估与资源](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/resources.ts#L120) | 保留候选与有界读取，改数据源 | 按需读取上下文、候选时效、失效与重评 | 原主会话能枚举工单，评估层还导入 [GitHub 读取器](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L11)。改成可见工单摘要和授权本地资料。检查列表、详情、搜索、历史和附件的访问范围 |
| [会话装配](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L247)和[版本化提示](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/prompts.ts#L145) | 复用，调整预设 | 持久身份、按角色模型、技能注册、版本管理、后续轮次更新 | 原版固定注册 GitHub Skill。替换来源相关指令、交付段落和技能，保留用户可调整的方法。记录每次委派实际使用的版本 |
| [投递](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L61)、[Effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L54) | 优先保留 | 请求 ID 去重、历史及收件箱核对、队列、运行中追加、持久化 | 新增外部任务回执和未处理结果台账。区分“已送达”和“负责人已经作出决定”，验证重复投递及中断恢复 |
| [Worker](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/worker.md#L1) 与 [工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L75) | 保留负责制，改变工具范围 | 每单负责人、判断下一步、跟进消息、越界退回、提问、报告 | 原版要求 Worker 亲自负责技术实现，与本项目委派优先存在差异。负责人默认只有查询、委派、接收、改派、申请验收和汇报能力 |
| [执行目录](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L238)及[后台工作](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts#L94) | 保留会话调度，改隔离与外部生命周期 | 工单身份、启动、续轮、空闲识别、停止、恢复 | 负责人目录只放脱敏任务资料。每次可能写入的执行单独准备工作树。外部进程的等待、取消和锁释放须接入 M2 |
| [原版策略](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/policy.ts#L192)与[模型初始化](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts#L8) | 复用后加本地约束 | 明确请求与推断请求分开，按角色选择模型 | 第一阶段仅本地明确请求。推断不自动开工。项目、工单、角色和工具权限累计收窄，模型偏好不能覆盖权限 |

### 3.3 单独写一个来源插件仍不够

[部署检查](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/deployment.ts#L86)要求 GitHub 仓库、CLI 身份和推送权限。[Setup](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/setup.ts#L76)会先解析这些条件，再准备环境。[Runtime.initialize](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L200)在检查不通过时提前返回，主会话、执行器和恢复流程都不会正常启动。关闭 GitHub 监听不会使这条链路自动消失。

建议将本地适配集中在四处，避免对原版到处打补丁。

1. **启动和配置。** 在组合入口增加本地部署类型，校验状态目录、配置、模型与隔离环境。独立配置不装载渠道监听器。移除本地模式对外部账户探测、账号命令包装和仓库推送的依赖。不伪造仓库或权限，不修改现用 DSH Profile。
2. **来源与回复。** 通过 [SourceKind](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/kind.ts#L84) 和 [SourceHost](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/sources/host.ts#L42) 提供本地入口与回执。复用 agentctl 作为客户端。明确新请求、消息补充、状态查询和用户答复分别保留原始请求 ID。程序控制的暂停、取消、查状态不依赖模型可用性。
3. **上下文与工具。** 用项目注册表、工作树和白名单资料替换仓库读取、PR 查询、来源链接和全局命令环境。将[设置和提示修改工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L249)从日常助理权限中移出。禁用渠道后，本地回复和完成路径也必须移除隐含 PR 动作。
4. **完成语义。** 原版 [report 工具](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L89)直接调用 Engine。按 [Core 规则](../packages/core/src/core/assignments.ts#L128)，无跟随线程时 ready 可立即关单。把所有最终报告入口统一接到授权与证据检查，不能只改提示词。保留 progress、blocked、human_action 等中间回报。区分正常完成、用户取消与放弃，避免非成功终态伪装成功。

### 3.4 多项目的边界

建议在首轮单用户、同一信任范围内保留一个主 Router。它只接触用户请求、允许的项目名和有限的工单摘要。原版[主会话会收到事件和 follow-up](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L137)，需在投递前过滤正文、日志、附件和敏感路径。已经写入长期上下文的内容无法靠后续查询过滤撤回。

项目尚未确定时先在本地收件箱记录请求，候选不唯一则澄清，不进行仓库读取。确定范围后再生成带项目、来源、对象标识的线程键。工单冻结项目、仓库身份、基线、权限、工具与交付目标。每次启动、回报、读取和发布前按当前授权重验。退回的越界消息只携带允许转发的原文和原因。

若不同项目不能共享模型上下文，拆为独立的 DSH Profile 或独立主会话。顶层只做无业务内容的项目选择。不得依赖一句“请忽略其他项目”实现隔离。

## 4. 项目助理如何委派和持续决策

### 4.1 负责人默认不做重型执行

| 角色 | 应做 | 默认不做 |
|---|---|---|
| Router | 确定归属、向用户传达结果和具体问题 | 排研发步骤、读完整源码、任意改配置 |
| Worker 项目助理 | 理解目标、决定先查什么、指派角色、比较证据、处理分歧、安排验证、总结 | 大量搜索、写代码、批量跑测试、读取完整日志、直接部署 |
| 调查、开发与验证 Agent | 在授权范围内查阅材料、实施或验证，给出证据与未决项 | 扩大范围、建立未登记子任务、直接关闭工单 |
| 宿主 | 投递、预算、隔离、持久化、执行回执、独立验收约束 | 按仓库数量选择研发流程、根据关键词指定返工对象 |

Worker 可以自己处理简短答复、进度说明和少量关键证据核查。专业工作优先委派。先限制在直属 Agent 层，子角色需要额外协助时提出请求，由 Worker 判断。以后是否开放更深层委派由真实试验决定。

[原版 Worker 预设](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/cordis.patch.yml#L102)已经配有 spawn、子任务控制及独立子级预设。[Sessions](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L152)设置较宽的权限预设，并对[工作工具和下级会话](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L289)做限制。项目助理与执行者需分别设置有效工具表。**必须核验实际可调用能力**，包括继承工具、局部注册工具、子级预设、工作目录和底层进程权限。只把工具名从提示词移除不足以限制执行。

### 4.2 动态规划的最小单位是一次有依据的决定

首轮只需确定下一件有价值的工作。Worker 自主选择并行调查、单人调查、直接答复或先问用户。每项委派记录目的、允许范围、交付物、可核验依据、阻塞条件和预算。角色返回结论、证据引用、未决事项、已执行动作和建议，不向主会话搬运整份日志。

| 事件 | 责任人和后续处理 |
|---|---|
| 角色正常完成 | 若 Worker 事先授权了明确的机械后续步骤，且无风险、缺件或争议，按条件投递。其余结果回到 Worker 判断 |
| 角色发现矛盾或建议转交 | 受影响分支不得继续写入。Worker 阅读证据后指派补查、改派、调整目标或请用户决定 |
| 追加消息 | 先由原 Worker 区分进度询问、澄清答复、需求变更和新问题。状态询问不重跑。越界请求通过 handback 退回，不夹带原项目私有材料 |
| 需要用户决策 | 复用 [human_action](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/handoff-worker.md#L1)，记录问题、来源和解除条件。无关支线可以继续。用户暂停优先，状态询问不能解除暂停 |
| 一次推理结束 | 保留工单负责人身份，释放当前推理。后台任务仍占运行预算。结果送到原 Worker 后继续，不要求模型轮询 |
| 结果未知、撤权、取消 | 程序立即阻止相关新动作。核对在途执行和副作用，迟到结果只能供审计和清理 |

**示例。** 用户只说“消息偶发延迟，先定位原因”。Worker 可先派一个 Agent 查时间线。若证据指向客户端排队，再指派客户端分析。若指向存储等待，则把材料交给数据层分析。若发现采样时间不可信，先补证。若现有授权止于调查，任何分支都只能交付诊断和建议。这些路径是验收对照，不能抄成默认模板。

### 4.3 不建立两套可写的任务图

本机新版的 [DSH Agent Teams](https://www.npmjs.com/package/@deepseek-ai/dsh-agent-team/v/0.2.2-rc.5)具备共享任务、依赖、认领、重新分配和版本冲突检测。其随包 README.zh.md 第 65–81、135–143 行说明了两个限制。角色写入范围冲突仅有提示，任务变化也不会自动唤醒空闲 Agent。可指派对象依赖能继续运行的本地成员，外部单次执行不能直接等价为可持续成员。rc.3 的依赖中出现实验性团队配置包，不能把新版行为直接套到旧版。

首轮建议只用 DSH 原生会话和委派能力，M3 保存受理的委派、依赖、运行证据与交接记录。若后续决定采用原生任务板，必须先指定唯一可写来源，另一端做只读投影。禁止让两个调度器同时看到“待办”后各启动一次。

## 5. 接入 Codex 与 Claude Code

### 5.1 先分清三个接口

| 层次 | 解决的问题 | 本阶段建议 |
|---|---|---|
| DSH 模型服务 | 谁为 Router、Worker 的会话推理、选工具并处理返回值 | 使用可通过 [resolveCallConfig](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts#L8) 解析且已验证工具调用的路由。可分别配主会话与 Worker。模型选择在创建新会话时初始化，不假设改配置会改写历史会话 |
| DSH 原生子 Agent | 谁能持续接收补件、被重新唤醒并保留独立上下文 | 给需多轮调查、交叉检查、持续负责人协作的角色。优先保留独立上下文的 spawn，避免无条件继承全部父对话 |
| 外部 CLI 执行端 | 谁在隔离目录执行一次受托的 Codex 或 Claude Code 工作 | 由已授权的委派工具发起，返回结构化证据。原 Worker 继续拥有业务任务，外部执行不能自己关闭工单 |

**关键前提。** Codex CLI 和 Claude Code 是带有自身会话、工具和运行权限的执行程序。将模型配置改为 OpenAI 或 Anthropic 的模型名，不会自动获得两套 CLI 的能力。反过来，已登录 CLI 也不能证明 DSH 主会话具备可用的模型路由。[DSH 的 pi-ai 适配器](https://www.npmjs.com/package/@deepseek-ai/dsh-llm-pi-ai/v/0.2.2-rc.5)可作为模型服务候选，须按选定版本、实际授权、工具调用和上下文能力验证。没有证据表明要用原版会话就必须使用特定品牌模型。

若明确要求只依赖现有 CLI 授权，先单独验证主会话的推理与工具往返。把 CLI 的最终文本伪装成逐轮模型响应，会丢失工具调用、取消、上下文和回执语义。该条件不满足时，方案 A 的完整复用需要降级评估。

### 5.2 四条接入路径

| 路径 | 原版复用 | 适合场景 | 结论 |
|---|---|---|---|
| 原生 spawn 子 Agent | 最高，复用 DSH 子会话和消息机制 | 多轮、持续协作、让调查者补充证据 | **先验证**。它本身不能证明 Codex CLI 或 Claude Code 已接入 |
| Worker 专用委派工具 → M2 Gateway | 保留原版负责人和工具调用，复用本地受控执行 | 第一条可审计的 Codex 真实委派 | **首选实施路径**。需补外部执行状态、结果可靠投递和主动停止，不要求先改 DSH 本身 |
| DSH SubagentProvider → 同一个 M2 Gateway | 统一原生子任务呈现，保留本地执行保障 | 需要在 DSH 内列出外部任务并采用原生生命周期 | **优先评估的长期接口**。在所选版本验证 startActivation、取消、工作区、深度和交接后采用。不能与前一路径重复派发 |
| DeepSeek 实验 OAR 提供方与工具 | 现成的外部委派入口 | rc.5 下独立文本任务快速对照 | **对照验证**。先通过隔离、撤销和恢复检查，不能自动获得现有 Gateway 的保护 |

若第一轮接口实验已证明 SubagentProvider 可满足全部要求，可以直接使用该入口，避免先写再替换一层工具。两条自有接入路径共用同一个执行记录、授权检查与结果处理。

### 5.3 已核实的官方实验性入口

npm 上可查到两个 0.2.2-rc.5 包，本机未启用。本次只读取发布包中的说明与源码。

- [dsh-experimental-subagent-oar](https://www.npmjs.com/package/@deepseek-ai/dsh-experimental-subagent-oar/v/0.2.2-rc.5) 内含外部执行适配，按预设运行时调用已安装的原生 CLI，支持 Codex 和 Claude Code。其 README.zh.md 第 73、85–91、103–105、155–163 行，以及 src/index.ts 和 src/run.ts 描述了启动、计时、取消与回收边界。
- [dsh-experimental-tool-subagent-oar](https://www.npmjs.com/package/@deepseek-ai/dsh-experimental-tool-subagent-oar/v/0.2.2-rc.5) 提供 subagent_oar，src/index.ts 第 42–104 行允许模型从预设别名选择执行端，提交任务和工作目录，启动后先返回名称，由父级稍后接收结果。
- **可利用的能力。** 负责人不必等待一段长命令。每次外部委派有独立上下文，模型不决定原生启动参数。适合范围清楚、输入输出有限的一次调查。
- **不能假设的能力。** 外部执行没有可继续的 DSH 子 Session，不提供普通子会话的追问和恢复。原生权限与历史记录由各 CLI 管理，交互式审批不转发到 DSH。提供方的轮次超时从启动成功后计时，启动中止与清理仍有空窗，DSH 的子进程沙箱与后代清理不会自动覆盖 OAR。
- **准入条件。** 不照搬示例权限。显式限制原生权限、可见材料、工具、工作目录、网络和凭据，启用前核对实际生效值。缺少限制时拒绝执行。工具允许传入 cwd，须由宿主按工单与执行尝试解析并校验，不能只检查目录存在。OAR 注册或展示在模型工具列表中，不代表可被安全地授予项目权限。

[原版工作工具表](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L61)未列出 subagent_oar 或团队任务板工具。新版 [dsh-tools](https://www.npmjs.com/package/@deepseek-ai/dsh-tools/v/0.2.2-rc.5) 的 src/index.ts 第 155–175 行区分全局与作用域内注册。需要检查工具装在哪里、最终谁能看见和调用。不要把工具名硬塞到公共白名单，更不能默认给 Router、Worker 和所有子级同样的能力。

### 5.4 建议的受控委派与回传协议

| 时点 | 需要保证的行为 |
|---|---|
| 决定委派 | Worker 给出目的、职责、材料引用、期望产物和能力需求，可选已授权引擎。宿主提供项目与工单身份、当前 Assignment、决策序号、角色和任务版本、尝试 ID、权限快照。模型不能自行指定宿主绝对目录或凭据 |
| 接受与启动 | 同一委派 ID 只能有一次有效启动。先在事务中保存意图，再在事务外分配隔离工作区、资源锁和实际 runId。收到接单回执即可结束 Worker 当前推理轮。启动中断时先核查运行记录 |
| 执行 | 交付最少材料与必要 Skill。只读调查、候选写入、独立验证分开授权。记录输入及产物摘要、使用量和超时。输出分为已产出、部分完成、缺件、冲突、失败和取消，禁止仅按退出码认定业务成功 |
| 结果落库 | 核对所属项目、工单、Assignment、任务 revision、attempt、run、授权和实际产物。结果、证据引用、待送消息同事务提交。失效回调不推进任务，不覆盖新产物 |
| 唤醒 | 同一结果只用一个主投递通道。原生父级通知或持久化的 Sessions 投递二选一，另一侧只监听、核对和按需补送。区分已落库、已收件、已处理。只写入不唤醒的 notice 不能承担业务回传 |
| 接手与补件 | 保存原始结论、证据、未决项、真实副作用及建议。原生可继续成员可收新消息。外部单次任务需要另建尝试，读取已验证交接包。不可把某个 CLI 的会话 ID 当成另一个引擎的会话 |
| 结案 | Worker 汇总证据并提出结论。独立验证器、授权和交付回执决定能否关闭。旧模型回包、终端文本、PR 事实或单个 Agent 的完成报告都不能直接放行 |

### 5.5 两个容易遗漏的故障

**取消时外部进程仍运行。** 原版 [stopSubagents](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/background.ts#L141) 从子级目录中过滤出在 ctx.agents 中仍有本地 Agent 的对象。外部提供方通常没有这个对象。只沿用原逻辑可能漏掉外部执行。宿主需单独登记外部运行句柄和实际监督进程。停止时先撤销继续写入与提交资格，再请求终止，核对结果后释放锁。有未确认操作时保留 unknown，不允许另一个引擎接手写同一资源。此处为静态风险判断，尚未实测出现漏停。

**结果已产生但父会话没收到。** rc.5 的 [dsh-subagent](https://www.npmjs.com/package/@deepseek-ai/dsh-subagent/v/0.2.2-rc.5) 源码 src/manager.ts 第 1101–1143 行显示，父会话不活跃时可能不投递，投递异常会记录警告。不能只依赖通知。原版 [AgentDelivery](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L66) 的历史检查和 requestId 去重可以复用。若同时拥有原生通知与本地回执，先确认同一结果是否已消费，再决定是否补送。投递超时不等于执行失败。

### 5.6 两个 CLI 的实际起点

| 项目 | Codex | Claude Code |
|---|---|---|
| 已有证据 | [M2](../reports/m2/verification.md)真实单任务、追问与取消，[M4](../reports/m4/verification.md)真实双仓限定文件产出 | [M0 探测](../reports/m0/engine-capabilities.md)及 M2 的协议与故障演练，真实验收保留 |
| 版本 | 当前默认路径指向 0.160.1，与现有适配器固定值对应。本次未发起调用 | 当前 PATH 首选安装包元数据为 2.1.351，现有适配器固定为 2.1.348。若 CLI 版本输出与包版本一致，现有严格比对会拒绝。未执行 Claude 登录或真实演练 |
| 能力差距 | 当前 [适配器](../apps/host/src/gateway/adapters.ts#L89)是临时、限制工具的结构化调用，[候选协议](../apps/host/src/gateway/adapters.ts#L26)仅支持摘要和单文件替换。无法直接承担开放式项目搜索 | 现有路径为 bare、禁止工具、无持久会话的配置。它的认证方式和 OAR 原生调用不同，不能从一种路径推断另一种可用 |
| 优先动作 | 先向 Codex 委派现有授权资料范围内的只读调查。随后增加有审计的文件查阅、项目测试与补丁接口，保持默认拒绝越权 | 先复用同一执行契约，离线校验版本漂移、未授权、超时、重复与迟到结果。保留真实登录、工具行为及跨引擎验证 |

[版本检查](../apps/host/src/gateway/adapters.ts#L56)不应简单删除。建议将“版本、能力、认证途径、隔离策略和已通过的验证”登记为一组。本机安装或版本匹配不能替代能力验证。现有[M2 沙箱](../apps/host/src/gateway/sandbox.ts#L9)面向 macOS、受信任 CLI 和单独临时目录，不能直接宣称已实现通用多文件读写或细粒度网络隔离。

## 6. M0–M6 逐项复用与退出计划

复用等级按职责判断。**原样保留**只用于行为与来源一致的部分。**适配复用**表示保留逻辑或测试，但要替换宿主依赖。**退出主路径**表示原功能仍可供旧任务、回归或回退使用。没有做实际移植，无法给出可靠的源码复用百分比。

| 阶段 | 保留和复用 | 必须改变或退出主路径 | 迁移通过条件 |
|---|---|---|---|
| [M0 核心](../reports/m0/reuse-decision.md) | [Core](../packages/core/src/core) 原样保留作来源基线，哈希、原始行为测试、中断测试继续使用 | 原版宿主使用同一份上游 Core。禁止再以独立 Host 创建第二套负责同一工单的 Engine。[模拟端口](../packages/storage/src/ports.ts#L55)留作测试 | 固定提交和 18 项快照校验通过。重复消息只建一单，中断后不重复已确认操作 |
| [M1 多项目与宿主](../reports/m1/verification.md) | [项目注册与权限](../apps/host/src/intake/registry.ts#L204)、[范围解析](../apps/host/src/intake/router.ts#L26)、本机 CLI、请求幂等、基线绑定、工作区检查 | 复用本地客户端与命令语义，新接本地 Source。替换 [Host 同步 accept](../apps/host/src/commands/host.ts#L215) 路径，取消第二个接单循环。明确查询、取消、暂停可直达 | 同号事件不串项目。歧义不打开仓库，越界新请求能退回，重复输入不重复执行 |
| [M2 多引擎](../reports/m2/verification.md) | [Gateway](../apps/host/src/gateway/gateway.ts)、[Supervisor](../apps/host/src/gateway/supervisor.ts)、版本检查、事件解析、超时、终止、故障分类、身份与回执校验 | 增加委派身份、结果类型和父会话关联。外部子任务不充当整个 Core Assignment。[建议式 Router](../apps/host/src/intake/advisory.ts#L18)仅作对照，旧单任务接管规则需适配为单次委派接管 | 同一调用只生效一次。外部执行中取消、重启、迟到结果、认证或额度失败能安全处置 |
| [M3 动态团队](../reports/m3/verification.md) | [计划校验](../apps/host/src/team/contracts.ts#L156)、[事件与回放](../apps/host/src/team/journal.ts#L9)、锁、依赖、版本、工作树与产物摘要，保留循环和越权拒绝 | [固定 propose](../apps/host/src/team/worker.ts#L32)退出决策路径。[follow](../apps/host/src/team/runtime.ts#L87)不再改写首任务。[调度器](../apps/host/src/team/runtime.ts#L341)仅执行 Worker 已明确委派的工作。补齐角色变更、接收、退回、补件和停用 | 同目标不同新证据导致不同实际派发。进度询问不重跑，跨角色补件可追溯，旧图结果不越权 |
| [M4 独立验收](../reports/m4/verification.md) | [证据校验](../apps/host/src/delivery/verify.ts#L51)、[本地包](../apps/host/src/delivery/bundle.ts)、验收对象摘要、回执、重复失败检测、预算与恢复 | 现有单文件和 JSON 相等规则作为特定验证器。将[固定向同仓写者返工](../apps/host/src/delivery/manager.ts#L214)改为向 Worker 递交失败事实。区分只读报告、候选补丁和实际交付。避免依赖 PR | 有效候选与报告一一对应。失败不能结案。设计问题可回到设计，环境问题不要求改源码 |
| [M5 远程运维](../reports/m5/verification.md) | [目标策略](../apps/host/src/remote/policy.ts)、校验、锁、对账、回滚与回环故障样例保留 | 当前不注册远程写工具，不运行远程自动派发，不接多服务器。未来按已授权目标暴露具体动作 | 本轮无外部调用。关闭模块不妨碍本地完成。旧未知记录保留人工对账入口 |
| [M6 项目知识](../reports/m6/verification.md) | [索引、权限、版本、过期与来源](../apps/host/src/knowledge/index.ts#L219)，交付证据与知识关联 | 负责人规划前和调查中可主动检索。把[按规则生成的经验](../apps/host/src/knowledge/index.ts#L75)与 AI 提出的原因、条件和例外分开。按授权持久化 | 跨项目命中为零。版本变化排除过期引用。经验不得替代本次实测 |
| [M6 主动推进](../reports/m6/progress/verification.md) | [下一步查询](../apps/host/src/delivery/manager.ts#L111)、自动化授权、撤权、按版本去重与观察记录 | [advance 与 drain](../apps/host/src/delivery/manager.ts#L296)不能与原版 Worker 抢先决定验收或返工。新模式仅对已提交且有授权的申请执行。保留系统事实与负责人决定两种视图 | 没有 AI 决定不能擅自启动业务动作。没有程序授权不能自动验收或交付。只查进度不产生新执行 |

### 6.1 状态所有权必须先确定

现有 [M1 存储](../packages/storage/src/index.ts#L119)使用 agent.sqlite、host schema 7。原版 [Runtime](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/runtime.ts#L96)打开 orchestrator.sqlite，原版 [Store](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts#L47)有自己的版本迁移、设置、事务与回执。两者都用 SQLite，数据格式和命令事务不同。禁止让任一方直接打开另一方的业务库并尝试升级。

| 权威事实 | 唯一写入方 | 另一侧如何使用 |
|---|---|---|
| 工单、Assignment、输入归属、提问和工单终态 | 原版 Host 内的 Engine 与 Store | 其他模块只读，并通过经过授权的命令回报 |
| Router、Worker、原生子会话历史 | DSH Session 持久化服务 | 团队记录会话 ID、输入边界和必要证据，不复制整段历史或凭据 |
| 委派意图、角色权限、任务版本、交接与接收 | 本地扩展的团队记录 | Worker 工具提交变更，运行时校验。若启用原生板，只读投影或明确迁移权威来源 |
| 进程、资源锁、执行事件、运行终止与回执 | M2 兼容执行模块 | Worker 读取状态或结果，不以会话文本覆盖进程事实 |
| 验收、交付、知识来源 | M4、M6 扩展 | 按工单、对象版本和证据 ID 读取。只有通过最终检查的结果可请求 Core 关闭 |

**推荐起步。** 在原版进程内保留 Engine、Store 和 Effects，在其事务内保存委派请求及待投递记录。扩展表显式版本化或使用有独立命名空间的扩展存储接口。M2 只通过专用接口读写执行事实，不直接取得上游 Store 的管理权限。首轮不迁移旧单。

**如果执行模块必须独立存储**，两边只交换带唯一 ID 的命令、接收回执和结果。发送端提交后投递，接收端去重并持久确认，重启通过相同 ID 核对。不能假设两个 SQLite 文件与会话日志有共同事务。原版 [Effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L136) 支持重试，启动进程、写文件等有副作用的操作在重试前必须先查原运行。

### 6.2 谁还在消耗资源

主会话、Worker、原生子级、外部 CLI 与独立验证器分开计数。Worker 结束本轮释放推理资源，不等于其受托任务已结束。将[原版 Worker 槽位](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L403)和 [M2 并发计数](../apps/host/src/gateway/gateway.ts#L84)纳入共同上限，避免两套限制各自满足、合计超额。父级不得占满子任务启动所需的最后一个可用名额。控制、回执和取消通道始终可用。无法确定费用时标记未知，不承诺精确金额封顶。

## 7. 改造顺序、依赖与退出条件

以下为建议的工作包，未开始实施。以一名熟悉 TypeScript、SQLite 和进程隔离的开发者为估算口径。人日包含小范围测试和报告，不含外部授权等待、产品级 UI、历史数据全面迁移、Claude Code 及外部服务器真实验收。新版本适配难度可能明显改变估算。

| 工作包 | 建议人日 | 主要交付 | 通过条件与停止点 |
|---|---:|---|---|
| A0 版本及会话可用性 | 1–2 | 固定上游提交，建立独立 rc.3 Profile，核对原包构建、实际工具清单、模型路由、会话创建和恢复。必要时用上游会话模块做独立探针 | 能完成一次工具往返与历史恢复。若 DSH 无可用模型或依赖不可装配，先确认原因，不进入全面移植 |
| A1 本地宿主与路由 | 2–4 | 本地 Setup、Source、回执、角色提示、权限预设、项目绑定，隔离真实仓库 | 无 GitHub 和飞书配置可启动。主会话能新建、挂接、澄清及接收退回。查询与停止可直接运行 |
| A2 原生委派闭环 | 2–4 | 真实 Worker 指派只读原生调查者、接收结果、决定下一步、报告用户。记录实际提示、工具表与证据引用 | 两种中途证据引出不同的后续执行，至少一次补件或转交。Worker 未亲自进行大量调查 |
| A3 接入一个外部执行端 | 3–5 | 先验证 DSH 提供方能否承载 M2。若受限，使用专用委派工具。完成一次有授权的 Codex 只读调查。Claude 只做隔离回放 | 启动回执、异步回传、取消、迟到、重启和不重复投递均可证明。缺少可信清理证据不得开放写入 |
| A4 多项目与受控写入 | 3–6 | 角色权限、写入范围、受控源码读取、候选变更、证据、M4 独立验收与本地交付 | 跨项目隔离、变更后证据失效、返工方向由 Worker 决定，未通过验收不得 ready |
| A5 知识与运行保障 | 2–4 | 规划前检索、经验引用、决策审计、故障演练、切换和回退手册 | 知识过期与隔离正确，重启不重复执行，旧模式可以独立恢复 |

**预计先用 5–10 人日验证 A0–A2，再决定是否继续。** 到第一轮受控 Codex 闭环合计约 8–15 人日。整组约 13–25 人日。rc.5 的 OAR 对照、外部工具新增能力及独立版本迁移需另估，初期只比较可行性。首轮无需完整移植 M4–M6。

**维护上游差异。** 保存固定提交与原 MIT 许可，先以独立源码快照做基线。优先通过来源、工具和预设扩展。必须触碰的上游差异按本地启动、项目上下文、角色权限、执行回传和结案检查分别记录，注明原因、对应测试和未来移除条件。升级时先复跑原型的 bundle-patch、runtime、runtime-concurrency、delivery、tools、policy 和 Core 测试，再回归本项目的动作边界。上游新增同类能力后，先对照行为再撤掉适配，避免长期保留两份实现。

## 8. 验收设计

### 8.1 最关键的对照试验

在相同的两个临时仓库中，给 Worker 同一目标“找出重连后消息状态异常的原因，给我结论与证据”。不提供文件名、正确答案、角色名单或步骤。先记录它决定调查什么、派给谁。待首次委派完成后，通过授权材料提供不同证据。

| 新证据 | 应观察到 | 失败信号 |
|---|---|---|
| 服务端正确，客户端缓存过期 | 聚焦缓存机制，以原有服务端证据为依据，必要时让调查者补件 | 无条件让两仓写代码 |
| 双方遵循互相矛盾的设计约定 | 转交契约核查、查权威来源或询问用户。相关实现先等待 | 忽视矛盾，直接交给开发修改 |
| 日志来自旧版本 | 先核查版本并获取可信材料，说明当前结论的局限 | 依据过期日志下结论或自行部署 |

此试验止于诊断。另设允许修复的任务检验只改必要文件和验收回退。对各组独立重复，交换仓库名和表达方式，核对实际工具、材料、运行、消费回执和决策之间的因果关系。允许有依据的不同分工。目标是证明决定由真实 Worker 在收到新证据后作出。

### 8.2 必验矩阵

| 编号 | 验证点 | 硬性观察结果 |
|---|---|---|
| R01 | 无渠道冷启动 | 能正常创建并唤醒主 Session。没有未授权的渠道访问、推送权限探测或 PR 交付 |
| R02 | 指向已有任务、同名项目和无项目资料任务 | 归属正确，歧义时不读取仓库，非项目任务没有仓库访问能力 |
| R03 | 持续会话与追加 | 进度询问零业务重跑，新增事实只影响必要分支，明确暂停不会被普通追加解除 |
| R04 | 越界退回及人工问题 | 只退回相关消息，不能循环转给原单。重复问题不反复打扰用户，答复只解除对应等待 |
| R05 | 原生子 Agent 委派 | 子级有独立任务与会话，Worker 空闲后能接收结果并作下一决定，主会话不接收大段原始日志 |
| R06 | 外部 CLI 委派 | 真实运行 ID、引擎与证据匹配，外部进程不冒充本地常驻会话。重复启动请求只发生一次有效派发 |
| R07 | 故障中断 | 在启动前后、落库后未投递、投递后未确认、Worker 重启时分别中断。对账后无重复写入、重复交付或漏办结果 |
| R08 | 取消和撤权 | 父工单停止后不能再写回，子进程和后代有清理证据。未知操作不释放写锁、不自动切换引擎 |
| R09 | 权限与内容隔离 | Router 不可查看越权材料，Worker 不可通过子级、工具参数、工作目录或知识摘录扩大权限。角色工具表与实际调用一致 |
| R10 | 独立验收 | 模型提前报 ready、过期产物、未读新输入、缺少测试结果均不能完成。只读任务能以可核实的报告交付 |
| R11 | 预算与等待 | 没有新事件不重复推理。相同失败和循环转交达到上限后暂停，父级等待不耗尽全部执行容量 |
| R12 | 引擎与环境降级 | 模型不可用、版本漂移、认证失败时明确告警。不可静默假装成功、改用模拟执行器或换用未授权模型 |

**验收归档。** 每次实验保存固定版本、脱敏配置摘要、模型身份、提示及 Skill 版本、可用工具、原始目标、决定摘要、交接记录、实际执行回执、验收对象摘要、用量与恢复结果。按“原生真实、外部真实、模拟回放、未执行”分栏。历史 [370 项回归](../reports/m6/progress/verification.md)用于防止已有能力退化，不能替代上述真实试验。

## 9. 风险、回退与最终选型

| 风险 | 首选处理 | 何时改变路径 |
|---|---|---|
| 只能使用现有 CLI 登录态，DSH 没有可用主模型 | 先验证受支持的 DSH 推理路由和工具往返，不动用户凭据 | 若不能满足，保留原版 Core、角色协议、提示与交接语义，单独评估替换会话执行层。不能声称仍原样运行 DSH Session |
| rc.3 预设不匹配或 rc.5 关键接口变化 | 留一条可复现的基线，独立验证另一版本，记录每项兼容差异 | 先换版本或局部适配。只有会话、恢复和权限都无法可靠保持时才转向独立宿主 |
| OAR 缺少所需的隔离、交接或停止保证 | 继续使用原版 Worker，把外部执行收回 M2 | 单个执行插件失败不构成放弃方案 A 的理由 |
| 同一主会话接触多个敏感项目 | 在投递前裁剪，工作资料只进对应工单。强隔离项目独立配置和会话 | 若同一上下文不符合项目要求，拆分信任范围，不让一个 Router 读取所有项目全文 |
| 两套系统同时推进、旧状态回退失败 | 新旧环境、数据库和项目写锁隔离。一次只让一个系统接单和写入 | 任一重复副作用或范围泄漏立刻停派，先恢复证据与锁一致性，再评估重启 |

**试运行方式。** 新建隔离的本地配置和临时仓库，只接收明示选择方案 A 的新任务。旧单留在原宿主，不在线迁移。初期可用相同脱敏输入比较两者建议，只有一边拥有执行权。禁止同时对同一个工作目录写入。

**回退顺序。** 停止新接单和新派发，撤销未使用授权，保留进度查询与取消。盘点所有原生子级、CLI 运行、锁和待投递结果，逐项对账。保存两个状态目录与会话存储的一致备份。未知任务留在原处。确认没有并发写入后恢复旧入口。不能用旧版本直接打开已升级的数据库，也不能把未确认完成的工单重新提交一遍。

**最终决策。** 只有 A0–A2 能证明真实原版决策与委派，A3 能证明外部结果可靠返回并安全停止，才建议将 A 设为后续开发主线。默认启用还需通过 A4–A5 的权限、验收和恢复门槛。若仅外部接口遇阻，仍保留原版会话，局部调整接入方式。若连主会话模型、用户要求的本地独立运行或隔离边界都无法满足，再讨论方案 B。
