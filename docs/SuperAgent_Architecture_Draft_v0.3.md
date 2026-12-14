# Super Agent 总体架构初稿 V0.3

日期：2026-12-14｜状态：讨论初稿，待技术验证｜修订：集中开发、远程部署工具化、收敛 MVP

## 1. 定位与范围
构建面向个人长期工作的通用 Agent Team 系统，沿用 DeepSeek Super Agent 的 Router + Worker 领域模型。Router 管理跨项目任务；Worker 即任务级项目助理，负责按需组织角色、定义流程、推进执行与验收。无需另设项目级 AI 管理层。开发、量化研究等只是应用场景，业务流程不写死。

## 2. 架构
```mermaid
flowchart TD
 U[用户 / 外部事件] --> R[Router]
 R --> P[Project Registry]
 R --> E[Super Agent Core: Ticket / Assignment / Policy]
 E --> X[Executor Adapter]
 X --> W[Worker: 项目助理]
 W --> T[Dynamic Team Runtime]
 T --> S[Task Workspace]
 T --> G[Agent Runtime Gateway]
 T --> L[Local Execution / Workspace]
 P --> EC[Environment Config]
 L --> O[Optional Remote Operations]
 EC --> O
 O --> N[Authorized Deployment Targets]
 G --> C[Codex]
 G --> A[Claude Code]
 G --> D[DeepSeek / 其他模型]
```
Core 优先复用；项目注册、执行适配、动态团队为扩展范围。简单任务允许单 Agent 直接执行。

## 3. 多项目配置
Project 是长期对象，Ticket 是任务对象，Assignment 是执行尝试，Agent Session 是引擎会话。一个项目可有多个 Ticket；无项目任务也应可执行。项目识别失败或存在歧义时不得擅自访问仓库。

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
每个 Ticket 独立目录：objective.json、roles.json、workflow.json、state.json、events.jsonl、decisions.jsonl、handoffs/、artifacts/、reports/。建议采用单写者、原子更新和事件序号；事件日志作为恢复依据，state 为投影。复杂并发时可改用 SQLite 事务，文件仍作为可读导出。不能让多个 Agent 无约束写状态文件。代码工作区与状态目录隔离，Git worktree 按任务建立，跨任务合并需受控。

外层 Engine 拥有 Ticket/Assignment 状态，内层 Team Runtime 拥有子任务状态。内部完成不等于外部 PR 已合并；区分 ready、waiting、blocked、failed 与最终关闭。取消需传播至子进程及子 Agent；重试须防止重复副作用。

## 6. 多执行引擎
首期优先 Codex、Claude Code，保留 DeepSeek 原生接入用于对照；后续扩展 GPT、DeepSeek、GLM、Qwen、Kimi 等模型 API。区分模型接口和具备工具执行能力的 Harness。Router、项目助理和角色均可配置引擎，但是否能替换 Router 需验证。

统一适配契约：create/execute/send/resume/stream/cancel/status/capabilities/usage/health。各引擎声明真实能力，不支持的功能显式拒绝。使用官方支持的 CLI/SDK 认证，不复制登录凭证，不假设订阅可用于任意自动化。跨引擎恢复依赖任务工作空间，而非移植供应商 Session。

## 7. 治理与验收
最小权限、项目隔离、工作目录限制、命令与网络策略、秘密管理、费用和并发限制、审计、人工升级、超时和终止。禁止默认自动合并或实盘交易。验收：两个项目隔离；简单任务直达；复杂任务动态组队；失败触发重规划；重启恢复；取消清理；Codex/Claude Code 各完成一次真实任务；引擎失败时安全接管；重复事件不重复执行；未授权操作被拒绝。

## 8. 环境配置与远程操作（V0.3 收敛）
所有 Router、Worker 和角色 Agent 默认在一台开发主机运行；后端、Android、iOS、Web 共用本地工具链，按项目和任务隔离工作目录。前提是主机具备相应工具链（例如 iOS 需要 macOS/Xcode）；缺失能力明确阻塞，不自动安装或调度到其他机器。

Environment Registry 简化为 Project Registry 内的环境配置及全局服务器目录。开发环境固定本地；部署目标可以分布在多台服务器；验证可以在本地执行，也可以调用已授权远程测试服务。项目绑定组件、服务器、服务、部署方式、健康检查及回滚策略。注册不等于授权或连通。

Remote Operations Toolkit 是可选能力扩展，不是核心 Runtime 的前置依赖。通过受控 CLI/Tool/MCP 暴露 SSH、文件传输、部署、服务状态、日志、健康检查、远程验证等能力。优先复用已有 CI/CD、部署脚本与容器工具；不自建通用运维平台。Agent 无需安装在远程服务器。凭据由执行层持有，权限由程序强制检查；生产、实盘、系统安装、破坏性操作默认禁止或另行审批。

本地采用独立 Git worktree、单写者状态、简单并发上限、端口和设备互斥；远程同一部署目标互斥。产物记录 commit、摘要、执行结果及证据路径。远程中断导致结果未知时先对账，禁止盲目重试部署。独立验证通过后才交付。

不纳入当前研发范围：Node Registry、分布式 Agent Runtime、Remote Runner、节点心跳、动态机器匹配、分布式资源租约。未来确有需求再通过执行适配接口扩展；不为远期能力提前建设基础设施。

详细设计见《SuperAgent_Environment_Remote_Operations_Design_v0.2.md》，其替代环境平台专项 V0.1 的现行设计。

## 9. 研发顺序（V0.3）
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

M0–M4 为当前核心优先范围；M5 不阻塞本地任务交付。安全、审计和持久化从第一个执行闭环开始建设。实际顺序以 M0 结果为准。

## 10. 未决事项
是否保留 DSH 宿主、Router 解耦、项目配置存储、团队状态后端、引擎认证与许可、上游依赖再分发条件、本地主机工具链、远程部署脚本及权限。远程协议与生产授权不在当前核心验证范围。原源码复用评估 V0.1 保留静态证据，其分布式环境相关建议和路线以本版本为准；没有新增源码改造或实测结论。

## 11. 修订记录
- V0.1：Router + Worker、多项目、多引擎、动态团队及独立状态。
- V0.2：增加环境平台与跨环境协作设计。
- V0.3：统一开发主机；环境平台降级为配置与可选远程工具；保留 AI 部署、运维及远程验证；延后分布式能力，优先核心任务闭环。