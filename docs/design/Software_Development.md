# Super Agent 软件开发 Workflow 专项设计

版本：V0.1 · 2026-12-14 · 设计草案

## 1. 定位与范围

本文件是 Super Agent 总体架构 V0.3 的软件开发场景专项设计，不替代总体架构，也不定义通用 Worker 的固定生命周期。软件开发只是 Worker 可选择的一种业务 Workflow；量化研究、市场调查、运维等场景可以有完全不同的流程。通用 Runtime 只提供任务调度、Skill 执行、状态持久化、事件、权限、产物与恢复能力。

本专项优先复用现有 PRD–Design–Dev–Verify Skill Flow，解决大型需求中设计完整性、代码探索与上下文预算的矛盾。首期集中在单台开发主机；Codex、Claude Code 等通过执行适配器接入。角色不是必需调度单位，可选 Role Profile 仅用于复用 Skill、Rule、工具和权限配置。

## 2. 核心设计原则

- PRD 定义做什么（What）；Design Contract 定义逻辑上怎么做（How）；Platform Design 定义在现有代码中具体如何实现（Where/Implementation）。三者逐级细化，不重复替代。
- 完整性由整套任务产物及验证体系保证，而非要求单一 Session 同时掌握所有细节。
- 优先在完整逻辑设计契约形成之后、各端详细设计之前判断是否拆分；不默认拆分 PRD。
- 总纲保留全局语义、公共约束、功能地图和依赖；子契约保留局部完整逻辑与对外接口。
- 一个 Session 聚焦一个主要推理目标；Skill 可发现不等于全文加载，按需激活，任务间通过持久化产物交接。
- 流程可按任务复杂度选择、调整和回退；安全、授权和验收不因流程调整而被绕过。

## 3. 推荐执行路径

```mermaid
flowchart TD
    A[原始需求 Figma / Notion / 用户输入] --> B[PRD]
    B --> C[统一逻辑 Design Contract]
    C --> D[独立 Session: Contract Assessment]
    D -->|无需拆分| H[各端详细设计]
    D -->|需要拆分| E[总纲 + 功能子契约 + 依赖图]
    E --> F[拆分覆盖与一致性检查]
    F --> G[各端影响范围分析与任务划分]
    G --> H
    H --> I[端内设计集成与跨端语义检查]
    I --> J[局部开发与验证]
    J --> K[全局集成验收]
    K --> L[交付]
    F -->|遗漏或冲突| E
    H -->|发现契约问题| C
    I -->|局部设计冲突| G
    K -->|未达标| J
```

图示是开发场景的参考模板，不是通用 Worker 的硬编码流程。小需求可跳过拆分、独立影响分析及专门集成阶段，但不得跳过适用的验收。返工应根据根因返回相应层级，而不是一律返回 Dev。

## 4. 各层职责及产物

| 阶段 | 输入 | 职责 | 产物 |
|---|---|---|---|
| PRD | Figma、Notion、原始需求、已有业务知识 | 提取功能、业务规则、异常路径、验收要求，标记不确定项 | PRD、需求 ID、来源索引 |
| Logic Design | PRD、已确认 API 定义、相关业务规则 | 描述统一程序逻辑、数据流、调用顺序、状态转换、错误处理、功能交互 | Master Design Contract |
| Contract Assessment | 完整设计契约、项目端别、复杂度信息 | 判断是否拆分、识别耦合与预算风险 | assessment、拆分建议或直接执行决策 |
| Contract Decomposition | Master Contract | 生成总纲、局部完整子契约、共享逻辑与接口依赖 | overview、feature contracts、dependency map |
| Contract Review | 原始契约与拆分产物 | 检查需求和逻辑覆盖、接口一致性、未分配职责 | review、覆盖映射 |
| Platform Impact Mapping | 总纲、子契约、代码索引及必要源码 | 各端识别受影响模块、共同组件、变更冲突，调整任务边界 | impact map、端侧任务图 |
| Platform Design | 局部契约、总纲、依赖契约、相关源码 | 映射到实际文件、类、方法、调用链、复用组件及测试点 | 端侧详细设计、代码证据、待决问题 |
| Design Integration | 局部设计、共享决策、契约 | 检查端内共享组件、接口及跨端行为一致性 | 集成评审、变更请求 |
| Dev / Verify | 局部设计及相关原始需求、规则 | 实现、测试、记录证据 | 代码、测试报告、需求映射 |
| Global Acceptance | 原始 PRD、Master Contract、全部验证证据 | 检查全局需求覆盖、跨功能及跨端集成 | 验收报告、交付结果 |

Design Contract 不是单纯 API schema，也不是具体端侧代码方案。API 只是其输入或组成部分；若 API 尚未确定，应标记待决事项，不得编造为既有接口。各端设计必须基于实际代码核实具体映射，不预设类名或技术实现。

## 5. 设计契约拆分机制（重点）

### 5.1 谁负责判断与拆分

Worker/项目助理负责发起评估与安排执行，不必亲自读取所有资料。独立 Session 使用 Contract Assessment Skill 读取已完成的统一设计契约；若需拆分，再由同一或新的 Session 使用 Decomposition Skill。用户可以强制要求拆分或提供偏好，默认自动评估。不得仅以文档字数作为判断依据。

评估依据包括：功能耦合、共享状态、跨端及跨模块影响、预计代码探索规模、异常路径、设计输出规模、上下文剩余预算和验证复杂度。输出 decision（direct/split/blocked）、依据、建议边界、风险和待确认项。具体数值阈值需通过真实需求实验确定。

### 5.2 拆分产物

- Master Contract：完整逻辑设计权威来源，保留原文及版本。
- Overview（总纲）：目标、所有功能简介、全局流程、关键公共约束、功能边界及索引，保持轻量。
- Shared Logic：共享数据模型、公共状态机、跨功能不变量、统一错误处理等，按主题引用。
- Feature Contract：某功能完整逻辑、需求 ID、输入输出、前置条件、正常及异常流程、状态、提供及依赖的接口、范围外事项、验收条件。
- Dependency Map：功能间依赖、事件、数据交换、接口责任方与版本。

子契约不得悄悄删除或改变原契约语义。对于跨功能规则，必须引用共享规则 ID 并明确验证归属。必要时将高耦合功能合并为一个设计单元；不要为了缩小文档而强行拆开不可分割的状态机。

### 5.3 各端二次划分

业务功能边界不一定等同于代码边界。Android/iOS/Web 根据现有架构进行轻量影响分析；若多个子契约共同修改同一 Repository、状态机或公共组件，设立共享设计任务或合并任务。各端任务数量可以不同，不要求一对一映射。小需求可在详细设计 Session 内完成影响分析。

## 6. 示例：消息撤回（虚构示例）

PRD：允许符合条件的用户撤回消息；其他客户端同步撤回状态；离线重连后恢复正确状态；失败时反馈用户。

Design Contract：检查撤回条件 → 调用服务端接口 → 根据服务端结果更新本地状态 → 分发状态变化 → 更新展示；远端事件及重连路径也应收敛到一致状态。明确重复事件、失败恢复及权威状态来源。上述是逻辑，不指定 Android/iOS 类或方法。

拆分示例：F01 撤回操作、F02 共享状态处理、F03 同步与重连、F04 展示。F01 依赖 F02 提供状态更新契约，F03 同样使用 F02 的幂等状态更新，F04 消费状态变化。总纲保留完整端到端流程。

Android 可根据实际源码将 F01/F02 合并到共享 Repository 设计任务；iOS 可能采用不同的 Service/Store 划分。具体类名、方法和调用链必须读取实际仓库后确定。最终验证同时覆盖本地撤回、远端同步、重连与失败路径，而非仅验证各子功能孤立成功。

## 7. 上下文与 Skill 管理

每个子任务使用独立或受控恢复的 Session，提供 Context Manifest：必读资料、按需查询资料、已锁定版本、当前激活 Skill、预算与预期产物。

```yaml
task_id: android-design-F01
objective: 将撤回逻辑映射到现有 Android 代码
context:
  required:
    - design/overview.md
    - design/features/F01.md
    - design/shared-logic.md#message-state
  on_demand:
    - design/features/F02.md
    - prd/master.md
    - repository/source
skills:
  active: [platform-design]
  discoverable: [android-compatibility, performance-analysis]
output:
  - design/android/D01.md
  - evidence/android-D01.json
  - issues/android-D01.json
```

示例中的路径仅为设计约定。全局安全规则和当前任务必要约束不可因预算而裁剪；非必要 Skill、无关源码与其他功能详细契约不预加载。依赖 Skill 如承担不同推理目标，可由独立 Session 执行，交接结构化产物。代码探索采用模块地图、符号检索、调用链及相关源码逐级深入；Knowbase 可提供版本化索引，但源码证据仍为准，索引过期时必须回查。

当预算不足时，应持久化当前结论、证据、未决问题及下一步，切换 Session 或重新拆分，而不是无条件依赖自动压缩。保留后续探索、推理和输出空间。目标是降低峰值上下文压力，不保证降低总 Token 成本。

## 8. 状态、事件与变更

使用通用 Worker 的 Task Workspace，不另建独立调度系统。每项任务记录输入产物版本、代码 commit、Skill 版本、执行状态、输出、验证证据与依赖。建议状态 pending/running/waiting/blocked/review/accepted/failed/cancelled；实际枚举以通用 Runtime 协议为准。

局部设计发现新约束时生成 issue 或 contract-change-request，包含来源证据、受影响 ID、建议与风险。涉及公共逻辑或接口的变更由 Worker 组织评审并发布新版本，识别受影响任务，标记旧产物失效并重新设计或验证。不得由单个端侧 Agent 静默修改统一契约。

需求追踪链：REQ-ID → 逻辑条目 ID → Feature Contract ID → Platform Design ID → 实现变更 → Test/Evidence ID。覆盖检查只能证明已建立对应关系，不代表语义正确；必须结合独立评审和真实测试。

## 9. 推荐产物目录

```text
workspace/<ticket-id>/
  prd/master.md
  prd/requirements.yaml
  design/master-contract.md
  design/assessment.yaml
  design/overview.md
  design/shared-logic.md
  design/dependency-map.yaml
  design/features/F01.md
  design/android/impact-map.yaml
  design/android/D01.md
  design/ios/impact-map.yaml
  design/ios/D01.md
  design/review.md
  verification/traceability.yaml
  verification/acceptance.md
  issues/
  artifacts/
  state.json
  events.jsonl
```

目录是逻辑示例，由通用 Runtime 管理状态及统一写入；业务产物与运行状态分离。不拆分的小需求无需生成空的子契约目录。

## 10. 与通用 Super Agent 的边界

| 通用 Worker 提供 | 软件开发 Workflow 定义 |
|---|---|
| 任务图、依赖与调度 | PRD、逻辑契约、端侧设计等节点 |
| Skill 注册、发现与执行 | PRD/Design/Dev/Verify 等专业 Skill |
| Context Manifest 与产物引用 | 总纲、子契约及源码加载策略 |
| 状态、事件、恢复、预算 | 契约拆分条件、设计变更及返工规则 |
| 权限与执行适配 | 仓库、编译测试、可选远程部署能力 |
| 通用验收接口 | 需求覆盖、代码设计一致性与集成测试 |

Workflow 可作为项目级或全局模板注册，由 Worker 选择或调整；不要求其他业务场景使用 PRD、Design Contract 或开发角色。Role Profile 可选，Skill 与 Rule 独立管理。首期不引入分布式 Agent 调度。

## 11. 实施与验证路线

1. 基线：保留现有 Skill Flow，并选择一个有真实遗漏或返工记录的大型移动端需求。
2. 最小改造：在统一逻辑契约之后插入独立评估、拆分 Skill；生成总纲、子契约及依赖关系。
3. 各端执行：以独立 Session 进行局部设计；按代码耦合情况增加轻量影响分析及共享设计任务。
4. 闭环：增加拆分覆盖检查、设计集成检查、反向契约变更与全局验收。
5. 对照：同一需求、代码版本、模型及可比预算下，对比原全量设计、契约拆分方案、契约拆分加端侧影响分析方案。记录遗漏率、错误代码映射、架构冲突、规则违规、峰值上下文、总 Token、耗时和人工返工。由独立评审依据预先确认的验收清单评估。

若 Master Contract 自身超过有效处理能力，后续再验证先生成逻辑总纲、分功能逻辑设计、统一集成的模式；该模式不属于首期强制改造。

## 12. 当前结论与待验证项

已形成的方向：保留原开发 Skill Flow，明确三级递进设计语义，在逻辑契约与端侧设计之间引入按需拆分中间态；总纲与局部契约共同支持上下文隔离；通用 Worker 不绑定开发业务流程。

建议但尚待确认：独立拆分评审、各端影响分析的触发条件、文件 schema、版本失效机制及具体预算策略。尚未执行源码改造、Provider 兼容验证或真实需求对照实验，不能宣称准确度已经提升。本文件不修改总体架构 V0.3；后续总体架构升级时仅引用本专项，并明确 Workflow 插件化边界。