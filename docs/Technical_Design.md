# 方案 A · 用 Codex App Server 运行 SuperAgent 的智能协作

2026-12-17 · V0.2 设计评审稿 · [分阶段实施与验收计划](Implementation_Plan.md) · [各环节详细设计](README.md#各环节详细设计) · [现状决策复核](archive/AI_Decision_Review.md)

## 1. 选型结论

**建议批准只读原型验证。** 保留原版工单内核、候选评估、路由命令、越界退回、报告和回信规则。让本机 Codex CLI 的 `app-server` 管理真实 AI 会话。Router、每张工单的 Worker、每个受托 Agent 各用独立 thread。第一阶段三类角色都用同一个 ChatGPT Pro 登录身份，各自指定可用模型，不要求 DeepSeek 模型、DSH 推理服务或 OpenAI API Key。

此次调整改变了 V0.1 的一个重要承诺。**可以保留谁作决定、何时交接、决定如何落地，不能原样保留 DSH 的推理循环、Agent 对象和会话历史。** 同一份角色提示换到另一个模型，决策质量也要重新验证。若验收要求是原封不动运行 DSH Session，本路线不满足。如果目标是让项目经理根据证据自主组织工作，值得先验证这条路线。

| 复用对象 | 静态核对结果 | V0.2 建议 |
|---|---|---|
| Core | 已导入的 15 个源文件与固定提交逐目录一致，现有校验器通过 18 项哈希及导入边界 | 15/15 保持原样，先在端口外解决差异 |
| Router | 上游没有一个独立的 Router 算法包。主会话、候选卡、提示、工具、Engine 共同完成路由 | 移植原版显式路由的 4 种动作与逐项拒绝逻辑。重做会话装配和本地上下文。首期开放 4/14 个原版主会话工具入口 |
| Worker | 原版按工单长期负责，允许亲自调查、改代码、跑命令 | 保留一单一负责人、追加判断、退回和报告。首期开放 4/6 个原版 Worker 工具入口。新增受控委派与交接，改写执行器 |
| Session | 原版创建、投递、标记已读、空闲处理、取消均绑定 DSH | Codex 路径不实例化原版 DSH Session。复用生命周期要求、标识规则和测试场景，重做协议及恢复 |
| 工具 | 两个角色共 20 个工具入口，去重后 19 个名字，两个角色都使用作用域不同的 `orchestrator_read` | 首期 8 个角色入口，后续按需再开 5 个，7 个不开放。共享校验与业务处理，重做注册、调用回执和授权 |

工具数只统计上游两个业务工具工厂，排除 DSH 内建工具、Skill、新增工具。分母可以复查，分子表示建议暴露范围，不代表未经修改的代码比例或已实测通过。**迁移成本主要在 Session 与工具执行安全性，不能用 Core 的复用率估算整体工期。**

范围限单机、本地入口、多项目和个人任务。保留 Claude Code 引擎接口，真实验收与外部服务器验收继续暂缓。无飞书、GitHub Issue 自动接单、PR 自动提交、GitHub Actions、多服务器调度或自动部署。本文所有新增模块、工具名称和验收指标均为设计建议。

### 1.1 证据及限制

- 对照 [DeepSeek 公开原型 8c32a9d](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4)、[本仓库导入清单](../packages/core/upstream.json)和工作区实际源码。下文上游链接锁定该提交。未推断内部版本的行为。
- 本次只读检查了本机 `codex-cli 0.160.1`、`codex app-server --help`，在临时目录对比 `generate-json-schema` 默认输出与加 `--experimental` 的输出。命令帮助仍标记实验性。已运行现有 [Core 校验器](../scripts/verify-core.mjs)，没有改业务代码、配置和原验收数据。
- 交叉核对 [App Server 文档](https://developers.openai.com/codex/app-server/)、[认证](https://developers.openai.com/codex/auth/)、[配置](https://developers.openai.com/codex/config-reference/)及 [MCP](https://developers.openai.com/codex/mcp/)。线上文档会演进，交付时应存档对应 CLI 版本的协议摘要和实测记录。
- **尚未验证** 实际账号套餐与额度、服务握手、真实工具往返、会话恢复、权限隔离、并发与模型决策。历史 [M2](../reports/m2/verification.md) 和 [M4](../reports/m4/verification.md) 的真实记录针对原执行路径。没有启动模型任务或重跑业务测试。

### 1.2 为什么改动到 Session 层

| 路径 | 可以保留什么 | 代价及取舍 |
|---|---|---|
| 原 DSH 主会话调用 Codex 子任务 | 原版主会话和执行器复用最多 | Router、Worker 仍需另一个可用的 DSH 推理服务，无法实现仅靠 Codex Pro 驱动全部角色。留作对照 |
| 把 App Server 包成 DSH 的模型提供方 | 形式上保留 DSH 接口 | [原版模型初始化](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/role-models.ts#L9)依赖 DSH 的模型选择和消息事件。App Server 自理历史、工具与多步推理。嵌套后两边都可能执行工具、重试或压缩历史，没有可靠的一步对一步映射。放弃 |
| **保留原版业务层，替换会话执行层** | Core、原版路由及报告工具逻辑、候选投递策略、角色提示与行为测试 | 需要新的 Session 适配器、工具桥、执行器和对账。能让全部角色使用本机登录身份。推荐 |

沿用方案 A 的判据是实质移植上游候选处理、路由工具、工单交接和报告实现，并运行对应原版行为测试。若最后只保留 Core，其他逻辑全部自行编写，须重新评估为独立宿主路线，不能把复用描述为原版整套运行。

## 2. 推荐架构与决定权

```text
本地输入、答复、暂停、停止、只读进度
           │
本地来源及授权 ── Engine / Store / 待投递记录 ── 本地回信与回执
                    │                 ▲
         候选、工单输入、子任务结果      │ 业务工具处理器与独立验收
                    ▼                 │
         AgentSession → CodexSessionAdapter ←─ stdio ─→ codex app-server
                  ├─ Router thread      判断归属、澄清、答复
                  ├─ Worker thread      持续负责一张工单
                  └─ 子任务 threads     只接收授权的任务和资料
                           │
                 受控资料、候选变更、验证、证据
```

图中展示[总体架构第 6 节](Architecture.md#6-多执行引擎)的首期 Codex 路径。`codex app-server` 是 Codex CLI 自带的服务模式。后续由宿主通过并列的 `ClaudeSessionAdapter` 管理 Claude Code CLI，复用相同的业务工具处理器。Router、Worker 和受托 Agent 都通过 `AgentSession` 使用各自获准的引擎。

图中 thread 是逻辑归属。物理进程按信任范围和能力隔离。原型先用独立进程和独立工作目录隔开角色，用完可卸载并恢复 thread。实测隔离、停止及资源成本后再考虑池化。CLI 自行管理认证，宿主核验账号归属、套餐和额度，只保存脱敏依据。禁止把凭据、全量环境、个人聊天或其他项目会话交给模型。

| 场景 | AI 决定 | 程序负责 |
|---|---|---|
| 新请求、同名项目、个人问题 | Router 决定新建、挂接、答复或问一个具体问题 | 提供可见项目和工单摘要，核对来源、权限和候选版本。用户未授权项目时不给仓库权限 |
| 已订阅线程追加 | 原 Worker 判断补充、改目标、仅询问、越界退回 | 按原版订阅投递。敏感输入按信任范围裁剪。明确暂停、撤权、停止直接生效 |
| 技术调查或修改 | Worker 自选角色、工作方法、并发关系和验收依据 | 约束模型、资源、路径、预算和可用工具。未授权写入一律拒绝 |
| 收到结果或失败 | Worker 可采纳、补证、改派、结束或请人决定 | 可靠回传、去重、核验版本和证据。测试失败不自动创建返工任务 |
| 交付 | Worker 提出结论，Router 汇总答复 | 验收条件、授权、交付回执与工单终态由宿主和 Core 控制 |

各角色独立配置引擎、模型、推理强度、能力范围、资源上限。角色默认值可由获准的项目配置覆盖，Worker 只能在允许列表内选受托角色与模型。建立会话前核对 `model/list`，记录实际回包的 model、modelProvider、reasoningEffort。监控 `model/rerouted`，不接受未授权替换。换引擎或信任范围时建立新会话并交接摘要，禁止跨引擎续用 threadId。

## 3. 按源码拆解复用范围

### 3.1 Router

1. **入口与归属。** 复用 [Engine.receive](../packages/core/src/core/engine.ts#L40)、[Evals](../packages/core/src/core/evals.ts#L47) 和 [端口契约](../packages/core/src/core/ports.ts#L49)。订阅工单先收到后续输入，符合条件的 Worker 有优先判断权。无主输入经 `evaluateDue` 生成候选。保留原版分流规则，避免每条消息再经过两次 AI 判断。
2. **候选投递。** 从 [MasterAssessor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L93) 移植按 evalId 入队、投递前复查、送达后才启动评估期限、过期释放缓存。保留批次、来源、触发消息及可见历史，替换外部渠道读取器。首期仅处理授权用户显式请求，关闭主动观察。延迟到达的决定必须匹配当前 evalId、批次和权限版本。
3. **路由决策。** 保留 [主提示](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/orchestrator.md) 和 [分派指令](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/dispatch.md) 中基于摘要分流、不替 Worker 规划实施、无事结束当前轮的要求。移植 [route 与 routeTool](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L88) 的 accept、attach、stop、ignore 分支、已决批次保护和逐项返回。accept 原要求 worktree_name 和回执，改为由宿主分配安全工作区，纯咨询可无仓库。单条拒绝不回滚已成功的其他项。
4. **澄清是新增能力。** 原路由没有 clarify 动作。拟增加本地澄清记录，绑定原请求、候选、问题和答复身份。对尚未归属的请求，同事务落问题和本地回信，按明确原因结束本次候选评估，保留未决请求。答复生成关联的新 Trigger 并带回原目标。不得靠延长评估超时等待用户，不在原 Trigger 上伪造第二次决定。已有工单提问沿用 attention。
5. **收尾。** 只将必要报告、问题和结论送回 Router。按 [Replies](../packages/core/src/core/replies.ts#L57) 验证答复目的、问题来源和收件线程。进度查询默认查事实快照，不因查询再次派工。

现有 [Host 入口](../apps/host/src/commands/host.ts#L68) 绑定 FakeAssessor、FakeExecutor、FakeOutbox，且[同步接受分支](../apps/host/src/commands/host.ts#L215)使用短生命周期的 this.routing。异步 AI 回包时这个变量已经清空。新入口必须先持久化请求、来源身份、候选项目范围和策略版本，待决定时重验，在 prepareTicket 内原子保存绑定。项目绑定限定访问范围，不能据此直接决定工单。

**多项目要防止误合并。** [Evals](../packages/core/src/core/evals.ts#L20) 按来源主线程汇集待评估消息。不能把所有本地输入共用一个线程键，也不能把 Codex 的会话 ID 当作来源线程键。独立请求分配各自的来源键，明确回复保留父消息与来源关系。对同一批次的歧义请求，先核对全部成员和授权范围。若只针对其中一条提问，不得用整批 ignore 吞掉其他请求。需要时先分离待澄清请求再进入评估，或者对整批建立可逐条追溯的澄清记录。跨项目退回后使用新的来源分支，停止前另验目标和意图。详见 [A2 路由和控制](design/A2_Routing.md)。

### 3.2 Worker 与子 Agent

- **长期责任。** 保留 [工单启动与追加](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L424) 的稳定 worker 身份、首次任务卡、后续增量与重试说明。一个 ticket 对应一个逻辑 Worker，assignment 表示责任期，turn 是一次推理。重试可沿用可信上下文，旧责任期不能继续操作。
- **修改职责。** [原版 Worker](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/prompts/worker.md) 允许亲自实施。保留范围复核、主动推进、证据审查和汇报。移除渠道和提交要求。项目经理默认只读任务摘要、证据、知识和交接包，不直接搜索源码、运行 Shell、改文件或部署。信息足够时可直接答复，不强制凑齐一套角色。
- **两类转接。** 请求归属错误按 [handback](../packages/core/src/core/evals.ts#L183) 退单条消息。同一工单对同一消息只能退一次，其他负责人还在判断时可能不立即重评，[attach](../packages/core/src/core/engine.ts#L109) 禁止回挂原单。技术任务改派在本工单内完成，保留原 Worker，旧执行者先交回权限与证据。
- **替换执行器。** [DshExecutor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/executor/dsh.ts#L476) 直接订阅 agent/status、inbox、session/event 和 error，空闲还会检查后台任务。重新实现 Executor 的 start / deliver / stop 三个端口。事务内只记意图，在提交后启动 RPC。取消、重启和空闲不依赖 DSH Agent 树。

**受托 Agent 首期采用宿主管理的独立 Codex thread。** Worker 通过拟新增的委派、补充、改派、撤销工具提出目标、范围、所需证据、角色和可选模型。宿主返回受理编号，Worker 可以结束当前轮。子级只能读取获准材料和提交结果。结果含版本、证据引用、未决项、已产生的副作用。宿主核验并把结果送回原 Worker，由它选择下一步。不同任务允许并行。共享写资源必须串行，改派需要新责任期和接手回执。

暂不让模型绕过宿主直接启动 Codex 内建子 Agent。原生子级的独立模型选择、授权继承、结果持久确认及整树取消尚未验证。初期只放开 Worker 向下一层委派，子级可以建议协作。该深度是可调整的原型范围。**禁止预排“调查、开发、测试、审查”顺序，也不依据子任务状态自动挑下一位。**

### 3.3 Session 逐项映射

参照 [原版 Sessions](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L138)、[AgentDelivery](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/delivery.ts#L33)、[App Server 协议](https://developers.openai.com/codex/app-server/)以及本机默认、实验两组 Schema。

| 原版操作 | 目标机制 | 必须补的语义 |
|---|---|---|
| install、事件订阅 | 本机 stdio 双向 JSON-RPC，每条连接 initialize 一次，再发 initialized | 握手检查、并行处理服务端请求、请求超时、断线重连。等待模型响应时仍能答复工具和处理取消 |
| ensure、角色模型 | thread/start、thread/resume | 用信任域与角色逻辑键查绑定。先验证账号、模型、cwd、sandbox、instructionSources 和策略摘要，再允许新一轮。找不到旧线程时进入恢复，不能静默空白重建 |
| decorate、Prompt、Skill | 以 developerInstructions 装配审查过的角色指令，可选显式 Skill | 保存提示、工具和知识版本。原版按模型请求动态挂载的行为无法照搬。策略变更先在宿主撤权，可见范围缩小时封存旧 thread，按 [A0](design/A0_Isolation.md) 受控交接 |
| prompt(queue) | 持久收件箱，空闲时 turn/start | 一个 thread 同时只发一个主 turn。受理和已读分别处理。未关联的服务事件只记账 |
| prompt(steer) | turn/steer 带 expectedTurnId | 追加不产生新的 turn/started。若轮次已结束，确认未接收后转下一轮。超时先对账。权限、模型、工作区变化不能靠 steer 生效 |
| inject、notice | 先保存不唤醒的通知，在下次输入合并。可另测 thread/inject_items | 该接口会写入模型可见历史且不启动 turn。严禁把外部材料拼成高权限指令。需要决策的子任务结果必须能唤醒父会话 |
| holds、历史恢复 | thread/read、thread/turns/list、thread/items/list 分页核对 | 不能只读最后一页。clientUserMessageId 仅用于关联，未见可依赖的服务端恰好一次保证。历史压缩或缺失时使用本地回执和证据 |
| 原版 idle、whenIdle | turn/completed、thread/status/changed 与宿主活动清单 | 区分完成、失败、中断。检查子级、未决工具、未读输入、待决问题。结束推理释放名额，不自动完成业务 |
| cancel、stopBackground | turn/interrupt 加宿主子树取消 | 请求成功只表示接受中断。等待终态，核对进程、候选和写锁。保留其他工单。超时只终止本任务独占进程 |
| RetryHealth、用量 | account/read、account/rateLimits/read、额度更新及错误事件 | 认证、额度不足、版本不符、网络故障分开处置。仅确定无副作用的失败允许有限重试 |

**如何认定读到了输入。** [Core](../packages/core/src/core/assignments.ts#L31) 区分 assignmentStarted、inputsDelivered、inputsRead 和 turnEnded。原版有 DSH 专属消息来源与 inbox 事件。本机协议没有证明上述语义一一对应。拟采用以下保守规则。

1. 落库后再投递。首次任务卡与后续输入分开编号，避免把首条目标当追加再发。收到匹配的启动或追加受理证据后，按当前责任期幂等确认启动和送达。候选在此时调用 candidateDelivered，未发出时不计评估超时。
2. 原型先用显式输入确认工具，或让后续业务工具携带已处理输入标识。宿主核验这些标识确已送入同一会话及责任期，再记录 inputsRead。确认记录只表示会话已处理，不能证明理解正确。原版 ack 会产生用户可见回复，禁止拿它充当内部已读。按 [A3](design/A3_Delegation.md) 保证已读早于报告，覆盖同毫秒结案。
3. 工具回调可能早于 turn/start 的响应。用持久的待启动记录关联首个可信 turn 事件，绑定成功后再允许业务调用。进程丢失、响应不明时先读历史。缺证据则冻结相关动作。不能只靠最后一段自然语言推定已经执行。
4. 用户消息、宿主通知、子任务结果、知识摘录分别标记真实来源。只有经入口认证的用户输入可以形成授权。子级输出即使写着“用户已同意”也不扩大权限。

### 3.4 原版工具清单与调用路径

核对 [工具定义](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/tool.ts#L7)、[主会话工厂](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/main.ts#L155)、[Worker 工厂](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/tools/executor.ts#L24)。下表省略统一前缀 `orchestrator_`。首期开通指只读闭环完成时的范围，原型初期从更小的白名单起步。

| 角色 | 首期 | 后续按需 | 当前范围不开放 |
|---|---|---|---|
| Router | read、route、reply、ticket_note | ticket_request_status、ticket_retry、trigger_requeue | eval、eval_read、eval_decide、thread_unsubscribe、settings_save、policy_sync、prompts_save |
| Worker | read、ack、trigger_handback、report | thread_unrelated、thread_follow | 无 |

显式请求仍由 AI 评估。上游 [evalFor](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/assessment.ts#L112) 排除 explicit，三个 eval 工具用于主动观察。它们和路由工具不应混用。ticket_note 只能送受限背景，不能借此增加权限。thread_follow 只提供上下文，不能冒充业务归属。

**可移植的部分。** 上游工具定义由名字、说明、Zod 参数和带取消信号的执行函数组成。[registerTool](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L206) 已经转换 JSON Schema 并在执行前重新解析。保留这两层及 Engine 调用，移除对 Agent、Cordis、渠道上下文和原注册器的硬引用。read 改成角色限定的资源投影。report 去掉 PR 读取和认领，保留提问、回答、状态更新与原子 relay。图片和大结果首期只返回有权限的证据引用。

**主路径用 dynamicTools 做验证。** 本机 0.160.1 的默认 ServerRequest 含 item/tool/call，但默认 ThreadStartParams 不含 dynamicTools。实验输出增加该字段，ThreadResumeParams 未见同名字段。按[官方说明](https://developers.openai.com/codex/app-server/)握手声明 experimentalApi，在 thread/start 注册函数描述，首轮只用扁平函数。上游已有的 JSON Schema 仍需逐个验证可接受性。默认值、可空参数、精细约束以宿主校验为准。恢复后检查旧工具是否仍可用及旧权限是否被拒绝，不能假定 resume 能替换工具表。

| 顺序 | 责任与动作 |
|---|---|
| 注册 | 宿主按角色、工单、授权交集生成工具目录并保存摘要。只给模型必要参数，身份、根目录和许可从受信绑定取得 |
| 请求 | item/started 仅作观测。收到 item/tool/call 服务端请求，用连接、threadId、turnId、callId、tool 和参数摘要关联。JSON-RPC id 只用于应答。收到普通文本或 item/completed 不能发起动作 |
| 执行 | 检查当前会话、责任期、输入版本、白名单、参数和撤权。相同调用重放返回原回执，同号不同参数拒绝。跨轮重试再用业务动作键防重。批量路由按项目逐条记录 |
| 回传 | 同一事务提交领域变化、回执和待执行记录，再用原 RPC id 返回 success、contentItems，首期用 inputText。长任务仅返回受理号，结果异步投递。item/completed 供对账 |
| 区分审批 | 命令、文件、权限申请和 MCP 交互另有请求类型。原型默认拒绝越权与未知请求，技术审批不能代替用户业务决定，也不把用户业务提问绑定在一个长期悬挂的 RPC 上 |

**去重粒度。** 路由以候选版本、触发消息和实际决定核对，委派以父责任期、委派标识及版本核对，提交变更以候选指纹、目标和授权版本核对。批量调用逐项提交回执后再汇总返回。若中途崩溃，先读取已提交各项，仅对尚未决定且仍获授权的项继续。跨轮生成新 callId 也要检查是否已经存在同一项业务记录，不能仅凭字符串相似就把两次合法委派合并。

**备用路径用本地 [MCP stdio](https://developers.openai.com/codex/mcp/)。** 当动态工具不能注册、恢复后失效或协议变化时，试用每角色独立 MCP 服务与工具允许列表。两条路径共用相同业务处理器。MCP 不预设能收到相同的 threadId、turnId、callId，须用独占进程、受保护的连接绑定与短期授权定位责任期。客户端主动调用 mcpServer/tool/call 不能证明模型能自行选工具。切换前冻结旧路径并对账，禁止双注册和失败自动重发。两条路径均无法证明身份或工具隔离时，停在只读评估。

### 3.5 预防越权和提前结案

- [原版会话](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/sessions.ts#L152)设置 danger-full-access，并依赖 DSH 的工具限制。此配置不得迁入 Codex。仅注册少数动态工具也不能保证内建 Shell、应用、插件、MCP、网络、子代理和仓库指令已禁用。核对有效配置，提供无仓库的隔离目录，实测拒绝旁路、文件越界及跨项目信息读取。只读沙箱仍可能允许读敏感文件。
- [Assignments.report](../packages/core/src/core/assignments.ts#L95) 对没有 follows 的工单可能在 ready 时立即结束，dropped 也可终结。所有入口调用之前，在同一事务内核验当前 assignment、未读输入、未收回的写权限、候选摘要、验收和必要交付回执。模型提出 ready 时若条件不足，返回具体缺口供 Worker 决策，不写入终态。dropped 独立核验放弃依据，不能绕过验收伪装成功。
- 诊断类任务依据可追溯报告、证据和范围核验，不要求产生代码。代码任务先独立验证并保存本地交付包回执，再请求关闭。用户最终答复由本地 Outbox 独立重试，按[结果版本和收件分支](design/A5_Delivery.md)去重，保存首次正文。交付或回复失败只补办对应动作。

## 4. 持久化与故障恢复

**推荐新模式使用独立的新库，沿用本项目 [SqliteStore](../packages/storage/src/index.ts#L109) 的仓储契约。** 复用上游 [Effects](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/effects.ts#L39) 的同事务入队、提交后执行、有序投递、代次防覆盖和退避策略。适配 store.db、effect 表和 afterCommit，另加重试次数上限和不确定操作的暂停规则。嵌套事务只在最外层提交后派发，内部回滚撤销相应待办。[原版 Store](https://github.com/deepseek-ai/dsh-superagent-prototype/blob/8c32a9dc5d72c033816c6a8110b37f40cf94fba4/src/app/store.ts#L51) 有独立迁移和渠道依赖，故调整 V0.1 的直接采用建议。只保留一个 Engine 和一个事实写入方，不打开旧库升级。

| 权威记录 | 最少保留的信息 | 恢复规则 |
|---|---|---|
| Core 及本地入口 | 来源、请求、绑定、策略、评估、工单、责任期、提问和回信 | 入口先持久接收。提交前失败无业务变化，提交后只补待执行项 |
| 逻辑会话 | 信任域、角色、ticket 或委派键、引擎、实际模型、threadId、会话代次、指令与工具版本 | Codex 管理对话历史。宿主管理业务事实。更换账号、权限或工作区不自动复用历史 |
| 消息与调用回执 | 输入 ID、来源、目标、顺序、turn、接收和消费状态、调用内容摘要、业务动作键 | 允许重复通知，确保同一业务动作只生效一次。相同目标允许经明确新版本重新执行 |
| 委派与证据 | 父工单、责任期、任务版本、尝试号、执行者、许可、结果、证据、接手确认 | 先存结果和唤醒意图，再投递。旧代次迟到结果仅归档。消费与采纳分别记录 |
| 执行与交付 | 进程、资源锁、候选指纹、验证、回滚点和回执 | 外部操作与 SQLite 无共同事务。实际副作用不明时锁定资源并对账，绝不盲目再执行 |

重启顺序为取得单实例锁、暂缓派发、核对账号与策略、恢复活动清单、读取线程与待确认结果、核验写资源、恢复有证据的投递。特别注意 [assignmentInterrupted](../packages/core/src/core/assignments.ts#L82) 可能创建新责任期。必须先隔离旧代次并确认是否真的中断，不能对所有运行中工单无条件调用。没有可用历史时，先从目标、最后有效决定、未处理输入、证据和副作用构建受限交接包。无法核实的工作交给人决定。

## 5. Pro 订阅边界

按[官方认证说明](https://developers.openai.com/codex/auth/)走 CLI 管理的 ChatGPT 登录。建议在隔离配置中限制 [forced_login_method](https://developers.openai.com/codex/config-reference/) 为 chatgpt，剔除 API Key 与自定义付费路由，核对 account/read 的账号类型、套餐、实际提供方。无确认时停止新推理，不切 API、不自动购买或消耗额度重置券。官方对 CI 等程序化 CLI 工作流建议使用 API Key，本方案只评估本人本机发起的交互工作流。无人值守常驻服务另行核实。

**只用登录态无法保证绝不消耗已有付费余额。** [官方额度说明](https://help.openai.com/en/articles/12642688-using-credits-for-flexible-usage-in-chatgpt-freegopluspro)说明用完套餐额度后可能自动使用已有 credits。[订阅说明](https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan)也说明进行中的轮次可能继续。同一账号的角色共享用量。原型先串行、事件唤醒、限制每张工单的轮次和重复委派，父会话等待时释放推理名额。账号新用量不能按角色精确预扣。

本机 GetAccountRateLimitsResponse 有可空 ordinaryUsageAllowed。值为 false 或无法确认时，严格模式暂停新轮次，不根据百分比或预计重置时间自行恢复。重新读取有效信号后再解锁。若必须做到付费余额绝对零消耗，先验证账号侧控制和实际结算，不能仅靠客户端轮询承诺。暂停期间仍可查询、停止、取消和接收结果。

## 6. M0～M6 的接入与退出

| 阶段 | 保留 | 新模式要改动或退出的部分 |
|---|---|---|
| M0 | [Core](../packages/core/src/core/engine.ts)、原测试、来源清单、许可 | 新增原版业务层的来源、差异和行为测试清单。避免第二份 Core |
| M1 | [项目注册及权限](../apps/host/src/intake/registry.ts)、事务、请求去重、CLI 管理命令 | 替换一次性路由上下文、假端口和同步 accept。新任务接口可先返回 intakeId，再异步关联工单 |
| M2 | [Gateway](../apps/host/src/gateway/gateway.ts)、监督、版本检查、证据和隔离测试 | [原适配器](../apps/host/src/gateway/adapters.ts#L66) 是临时 exec，不能直接承载持久会话。新增双向适配，重新验证[沙箱](../apps/host/src/gateway/sandbox.ts)对持久日志、登录刷新、受限工作区和取消的支持 |
| M3 | [事件与回放](../apps/host/src/team/journal.ts)、角色约束、资源冲突和交接记录 | [propose](../apps/host/src/team/worker.ts#L32)、[replan / drain](../apps/host/src/team/runtime.ts#L60)、[Dispatcher](../apps/host/src/execution/dispatcher.ts#L379) 的自动业务推进不接新单。计划是 Worker 可修订的决定记录 |
| M4 | [独立验收](../apps/host/src/delivery/verify.ts#L179)、指纹、授权、交付包与回执 | [自动返工与 advance](../apps/host/src/delivery/manager.ts#L233) 退出新模式。验收失败回送 Worker。A5a 复用文本与 JSON 检查，A5b 的项目构建和测试独立验收 |
| M5 | [远程模块](../apps/host/src/remote/manager.ts)和异常对账测试 | 默认不加载、不注册工具、不连接外部服务器。只复用未知状态与回滚设计经验 |
| M6 | [知识来源与检索](../apps/host/src/knowledge/index.ts)、证据、过期与权限约束 | Worker 按需检索并注明依据。历史教训不得直接触发动作或授权。采纳前复核范围和版本 |

**下一决策点**见[实施计划](Implementation_Plan.md)。只有真实工具往返、独立角色和证据驱动的决策通过后，才进入可写阶段。旧模式保留用于旧单和回退。
