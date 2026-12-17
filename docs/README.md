# SuperAgent 文档导航

**当前方向**　保留工单 Core，宿主统一管理 Router、Worker 和受托 Agent。先用 Codex App Server 做只读原型，Claude Code 通过独立适配器接入。方案 A 仍在设计阶段。运行现有宿主请看[仓库使用说明](../README.md)。

| 要解决的问题 | 入口 |
|---|---|
| 系统由哪些部分组成，谁作决定 | [总体架构](Architecture.md) |
| 为什么选择方案 A，哪些上游逻辑可以复用 | [技术设计与复用边界](Technical_Design.md) |
| 先做什么，什么情况下停止投入 | [分阶段实施与验收计划](Implementation_Plan.md) |

## 各环节详细设计

A0～A6 是研发和验收顺序。运行时，用户请求从 A2 进入，A0、A1 和 A4 为各角色提供共同能力。是否委派、是否补证以及是否需要变更由 Worker 根据目标和证据决定。

| 环节 | 主要设计问题 | 可检查的输出 |
|---|---|---|
| [A0 身份、权限与隔离](design/A0_Isolation.md) | 哪个账号可以在什么范围内启动推理 | 启动许可、能力清单、拒绝依据 |
| [A1 会话与工具](design/A1_Sessions.md) | 如何投递、追加、确认、恢复和取消 | 会话绑定、输入回执、工具回执 |
| [A2 接入与路由](design/A2_Routing.md) | 消息属于哪个项目，是否建单、挂接、澄清或停止 | 来源分支、路由决定、工单绑定 |
| [A3 Worker 与委派](design/A3_Delegation.md) | 谁负责下一步，如何处理新证据和越界请求 | 责任期、委派版本、证据、报告 |
| [A4 持久化与恢复](design/A4_Recovery.md) | 崩溃、撤权、并发和改派后如何判断还能做什么 | 待办、锁、对账结论 |
| [A5 验收、交付与回信](design/A5_Delivery.md) | 只读调查和代码变更各凭什么结案，如何避免重复回复 | 验收记录、交付回执、唯一回信 |
| [A6 知识、试点与回退](design/A6_Rollout.md) | 如何采信历史资料，如何在新旧模式间安全切换 | 引用链、试点记录、回退清单 |

### 一次只读请求的交接顺序

```mermaid
sequenceDiagram
    actor U as 用户
    participant H as 宿主与 Core
    participant R as Router
    participant W as Worker
    participant D as 调查者
    U->>H: 提交目标和读取范围
    H-->>U: 返回受理号
    H->>R: 投递无主候选
    R->>H: 接单决定
    H->>W: 提交事务后启动责任期
    opt Worker 需要更多证据
        W->>H: 提交委派意图
        H-->>W: 返回受理号，父轮结束
        H->>D: 投递受限材料
        D->>H: 提交结果与证据版本
        H->>W: 持久化后唤醒
    end
    W->>H: 提交诊断和结案申请
    alt 证据不足
        H-->>W: 返回缺口，保留工单
    else 通过验收
        H->>R: 发送已确认的结果快照
        R->>H: 提交用户答复
        H-->>U: 本地 Outbox 投递
    end
```

本图选取先接单、再提交诊断的路径。无主咨询可由 Router 直接回答，已订阅输入可由原 Worker 处理。

### 贯穿示例

用户提交 `R17` “查明项目 A 重连后状态不一致的原因，先不要改代码”。下列标识均为示意。

1. 入口确认项目和读取范围。Router 对候选 `E1` 接单，产生工单 `T1` 和责任期 `W1`。重复提交 `R17` 返回原回执。
2. Worker 委派 `D1` 核对日志。第一份日志属于旧版本，Worker 请求补证。调查者提交当前版本证据 `F2` 后，Worker 可以直接提交诊断。
3. 宿主核对 `F2` 和未处理输入，记录结果版本 `V1`。Router 汇总后由本地 Outbox 投递。全程无需写工作树。
4. 如果中途追加“另一个项目也有问题”，按 A2、A3 建立独立来源分支。若回信途中重启，按 A4、A5 恢复原回复。

## 专项设计与现有操作

- [软件开发工作流](design/Software_Development.md)和 [Skill 兼容](design/Skill_Compatibility.md)描述可选的执行方法。具体团队与步骤由 Worker 决定。
- [知识库](design/Knowledge_Base.md)和[环境与远程操作](design/Environment_Remote.md)描述扩展能力。方案 A 默认关闭远程操作。
- 现有模式的操作手册包括 [M4 本地交付](operations/M4_operations.md)、[M5 测试环境](operations/M5_operations.md)、[M6 知识与进度](operations/M6_operations.md)。原始验收材料在 [reports](../reports/)。

## 历史资料

| 需要追溯的决定 | 资料 |
|---|---|
| 上游定制与 Core 抽取 | [DeepSeek 定制评估](archive/DeepSeek_Customization.md)、[核心抽取设计](archive/Core_Extraction_Design.md)、[约束 SQL 样例](archive/execution_constraints.sql) |
| 旧宿主交付与 AI 决策缺口 | [M0～M6 原计划](archive/M0_M6_Implementation.md)、[决策复核](archive/AI_Decision_Review.md) |
| 知识库候选方案 | [OpenWiki 初评](archive/OpenWiki_Assessment.md) |

现行文档使用固定文件名。历史报告引用的旧路径保留为符号链接，新引用请使用本页列出的路径。DeepSeek 复用初评和方案 A 的 DSH 原生路线初稿可在 Git 提交 `15925f4` 的 `docs/` 中查阅。
