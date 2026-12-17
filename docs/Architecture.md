# Super Agent 总体架构初稿 V0.3

2026-12-14 起草 · 2026-12-17 补充双引擎会话设计 · 架构方向已确认，接入能力待验证 · [各环节设计](README.md#各环节详细设计)

## 1. 定位与范围
构建面向个人长期工作的通用 Agent Team 系统，沿用 DeepSeek Super Agent 的 Router + Worker 领域模型。Router 管理跨项目任务；Worker 即任务级项目助理，负责按需组织角色、定义流程、推进执行与验收。无需另设项目级 AI 管理层。开发、量化研究等只是应用场景，业务流程不写死。

## 2. 架构
```mermaid
flowchart TD
 U[本地用户] --> I[入口与来源隔离]
 I --> P[Project Registry]
 I --> E[Super Agent Core / Ticket / Assignment / Policy]
 E -->|无主候选| R[Router]
 E -->|启动或追加| X[Executor Adapter]
 X --> W[Worker / 项目助理]
 W --> T[Dynamic Team Runtime]
 T --> S[Task Workspace]
 R & W & T --> G[Agent Runtime Gateway / AgentSession]
 T --> L[Local Execution / Workspace]
 P --> EC[Environment Config]
 L --> O[Optional Remote Operations]
 EC --> O
 O --> N[Authorized Deployment Targets]
 G --> C[CodexSessionAdapter] --> CS[Codex CLI · app-server]
 G --> A[ClaudeSessionAdapter] --> AS[Claude Code CLI · stream-json]
 C & A --> B[宿主业务工具层] --> E
```
已订阅的追加输入由原 Worker 优先判断。新候选交给 Router。角色通过宿主工具提交决定，Core 在事务中记录事实，宿主提交后派发。方案 A 首期只验证本地只读路径，远程操作默认关闭。

## 3. 多项目配置
Project 是长期对象，Ticket 是任务对象，Assignment 表示一次工单责任期，Agent Session 是引擎会话。一个项目可有多个 Ticket；无项目任务也应可执行。项目识别失败或存在歧义时不得擅自访问仓库。

项目配置包含 ID、名称、别名、一个或多个仓库（地址、本地路径、默认分支）、知识索引、开发和验证环境、业务规则、验收要求、工具及引擎偏好、权限、预算、交付方式。配置分全局、项目、任务三层；偏好允许覆盖，权限只能收窄。任务保存解析后的配置版本及项目 ID，防止运行期间配置变化造成跨项目访问。

示例（路径为占位）：
```yaml
id: alphaforge
aliases: [交易系统, 量化平台]
repositories:
  - id: main
    path: /path/to/AlphaForge
    default_branch: main
execution:
  preferred: codex
  fallback: claude_code
knowledge: [docs/]
permissions:
  auto_merge: false
  live_trading: false
```

## 4. Worker 与动态团队
项目助理根据目标确定角色、任务、依赖、交接、验收及重规划策略。角色不是固定职位，而是职责、能力、工具、模型和权限组合。Runtime 校验并执行结构化决策，维护状态和并发；Agent 不直接修改权威状态。角色完成后提交产物与证据，事件驱动后续任务。允许增删角色、并行和返工，但不得静默降低验收要求或扩大权限。关键结果独立验证。

固定协议：Role、Task、Event、State、Handoff、Artifact、Verification。动态内容：业务角色、任务图、执行顺序、模型选择、已注册部署与验证目标需求。任务图版本化，变更保留已完成证据并处理受影响节点。

## 5. 独立任务工作空间
方案 A 使用独立 SQLite 库和单一写入方，工单、委派、事件、待办和回执按[持久化设计](design/A4_Recovery.md)同事务更新。每张工单独立保存授权材料、交接包、产物和可读导出。禁止角色直接改写状态。代码工作区与状态目录隔离，写入任务按需建立独立工作树，跨任务合并需受控。

外层 Engine 拥有 Ticket/Assignment 状态，内层 Team Runtime 拥有子任务状态。内部完成不等于外部 PR 已合并；区分 ready、waiting、blocked、failed 与最终关闭。取消需传播至子进程及子 Agent；重试须防止重复副作用。

## 6. 多执行引擎

**架构决策（2026-12-17）**　SuperAgent 宿主通过统一的 `AgentSession` 接口分别管理 Codex 和 Claude Code。Router、每张工单的 Worker 和每个受托 Agent 都有独立会话，可按角色配置引擎与模型。Worker 在项目授权范围内选择受托角色。例如，Codex Worker 可把审查委派给 Claude Code，由宿主启动审查会话、收回证据并唤醒原 Worker。角色之间无需通过 Shell 启动另一个 CLI。

### 6.1 会话与业务工具

| 宿主适配器 | 会话通道 | 业务工具通道 | 实施范围 |
|---|---|---|---|
| `CodexSessionAdapter` | [Codex App Server](https://developers.openai.com/codex/app-server/) 是 Codex CLI 自带的服务模式。宿主启动 `codex app-server`，通过 stdio 双向 JSON-RPC 管理 thread 和 turn | 优先验证实验性 `dynamicTools`，备用本地 MCP | 方案 A 首期，全部角色先用 Codex |
| `ClaudeSessionAdapter` | 宿主独立启动 [Claude Code CLI](https://code.claude.com/docs/en/cli-reference)，使用 `claude -p` 的 `stream-json` 输入输出和 `--resume`。也可评估 Agent SDK | 通过 [MCP](https://code.claude.com/docs/en/mcp) 接入相同的宿主业务工具 | 后续独立验证，Claude 会话由宿主管理，不接入 Codex 的 thread 协议 |

Gateway 统一提供 `create / execute / send / resume / stream / cancel / status / capabilities / usage / health`。适配器声明已验证的能力，区分运行中追加和排队到下一轮。缺少角色必需能力时拒绝派发。业务层只依赖统一接口，引擎事件和原生会话 ID 由适配器转换和关联。

两条工具通道共用宿主的路由、委派、报告和验收处理器。宿主按角色、项目、责任期和授权版本校验每次调用，统一记录业务回执并去重。工单状态和证据以宿主记录为准。每个会话只启用一种业务工具通道。

### 6.2 身份、交接与验收

- **身份与用量**　各引擎独立认证和计量。ChatGPT Pro 登录仅用于 Codex，Claude Code 需单独授权。宿主不复制登录凭据，分别核验可用模型和预算。
- **跨引擎交接**　第 3 节的 `fallback` 只表示候选引擎。切换前先冻结旧会话权限，核对在途动作和副作用。获准后新建目标会话，仅传递授权范围内的目标、有效决定、待办和证据引用。禁止跨引擎复用会话 ID、原始历史或凭据，副作用不明时暂停接管。
- **验证顺序**　[方案 A](Technical_Design.md) 从第一阶段就按统一接口开发，按[实施计划](Implementation_Plan.md)先验证 Codex。现有 [M2](../reports/m2/verification.md) 的 Codex 实测覆盖 `codex exec`，Claude Code 仅有回放验证。双引擎验收还需分别证明真实工具调用、追加、恢复、取消、权限隔离，并验证跨引擎交接无重复执行。

保留 DeepSeek 原生接入作为对照。后续扩展其他模型 API 时，需单独评估会话管理和工具执行能力。

## 7. 治理与验收
最小权限、项目隔离、工作目录限制、命令与网络策略、秘密管理、费用和并发限制、审计、人工升级、超时和终止。禁止默认自动合并或实盘交易。验收：两个项目隔离；简单任务直达；复杂任务动态组队；失败触发重规划；重启恢复；取消清理；Codex/Claude Code 各完成一次真实任务；引擎失败时安全接管；重复事件不重复执行；未授权操作被拒绝。

## 8. 环境配置与远程操作（V0.3 收敛）
所有 Router、Worker 和角色 Agent 默认在一台开发主机运行；后端、Android、iOS、Web 共用本地工具链，按项目和任务隔离工作目录。前提是主机具备相应工具链（例如 iOS 需要 macOS/Xcode）；缺失能力明确阻塞，不自动安装或调度到其他机器。

Environment Registry 简化为 Project Registry 内的环境配置及全局服务器目录。开发环境固定本地；部署目标可以分布在多台服务器；验证可以在本地执行，也可以调用已授权远程测试服务。项目绑定组件、服务器、服务、部署方式、健康检查及回滚策略。注册不等于授权或连通。

Remote Operations Toolkit 是可选能力扩展，不是核心 Runtime 的前置依赖。通过受控 CLI/Tool/MCP 暴露 SSH、文件传输、部署、服务状态、日志、健康检查、远程验证等能力。优先复用已有 CI/CD、部署脚本与容器工具；不自建通用运维平台。Agent 无需安装在远程服务器。凭据由执行层持有，权限由程序强制检查；生产、实盘、系统安装、破坏性操作默认禁止或另行审批。

本地采用独立 Git worktree、单写者状态、简单并发上限、端口和设备互斥；远程同一部署目标互斥。产物记录 commit、摘要、执行结果及证据路径。远程中断导致结果未知时先对账，禁止盲目重试部署。独立验证通过后才交付。

不纳入当前研发范围：Node Registry、分布式 Agent Runtime、Remote Runner、节点心跳、动态机器匹配、分布式资源租约。未来确有需求再通过执行适配接口扩展；不为远期能力提前建设基础设施。

详细设计见[环境与远程操作](design/Environment_Remote.md)，其替代环境平台专项 V0.1 的现行设计。

## 9. 研发顺序与既有基础

当前按[方案 A 实施计划](Implementation_Plan.md)推进 A0～A6，先验证身份、会话和工具，再接入真实角色。下表保留 M0～M6 的原始范围，实际结果以[验收报告](../reports/)为准。

| 阶段 | 范围及退出条件 |
|---|---|
| M0 | 固定上游 commit；验证 Core、Executor、宿主依赖及本地引擎接入；形成复用裁决 |
| M1 | 多项目配置、仓库管理、本地工作空间；两个项目隔离，任务可恢复 |
| M2 | Codex、Claude Code 适配；分别验证真实本地任务、取消、授权和结果回传 |
| M3 | 动态角色、任务图、事件、交接及状态；验证动态组队和重新规划 |
| M4 | 独立验收、失败分析、有限重试及交付；完成核心端到端闭环 |
| M5 | 可选远程操作、AI 部署、服务管理和远程验证；测试环境实际验证 |
| M6 | 长期项目知识、历史经验、主动任务推进 |
| 远期 | 按实际需求评估分布式执行，不承诺实施 |

切换时，旧模式只用于原有工单和明确选择的任务。各模块迁移边界见[技术设计](Technical_Design.md#6-m0m6-的接入与退出)。

## 10. 未决事项
方案 A 保留工单 Core，由宿主通过第 6 节的统一接口装配 Router、Worker 和受托 Agent，Codex 路径不实例化 DSH Session。待验证事项包括项目配置存储、团队状态后端、各引擎的真实会话能力与认证许可、跨引擎交接、上游依赖再分发条件、本地主机工具链、远程部署脚本及权限。远程协议与生产授权不在当前核心验证范围。原源码复用评估 V0.1 保留静态证据，其分布式环境相关建议和路线以本版本为准。

## 11. 修订记录
- V0.1：Router + Worker、多项目、多引擎、动态团队及独立状态。
- V0.2：增加环境平台与跨环境协作设计。
- V0.3：统一开发主机；环境平台降级为配置与可选远程工具；保留 AI 部署、运维及远程验证；延后分布式能力，优先核心任务闭环。
- 2026-12-17 补充 V0.3 第 2、6 节，明确宿主统一管理双引擎会话，先验证 Codex App Server，再独立接入 Claude Code。
