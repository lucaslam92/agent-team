# DeepSeek Super Agent 源码复用与改造评估 V0.1
日期：2026-12-14｜静态抽查，非完整源码审计或运行验收

## 1. 结论
建议有条件复用上游领域核心，先做最小扩展原型，再决定保留宿主还是抽取 Core。公开仓库采用 MIT；包含源码、测试、提示词、Skills、部署材料。但不等于内部版本或全部 Harness 依赖源码均开放。依赖许可、可安装性、版本兼容尚未验证。

## 2. 已核对的直接证据
- README：原型针对单 GitHub 仓库；依赖 DeepSeek Harness；非生产级，部分研究设想未实现。
- package.json：TypeScript/Node、pnpm、Vitest；版本 0.1.0，private:true；DSH 依赖为 0.2.1-alpha.2 范围，包含 agent/session/llm/tools/workspace 等 peer dependencies。private 标记不否定 MIT，但意味着不能假设它作为独立 npm 包发布。
- src/core/ports.ts：Executor 仅 start/deliver/stop，方法在 Engine 事务内排队，实际执行后回报；Assessor 使用 request/release；Repositories 同步事务；Policy 负责授权。不能把异步 CLI 执行直接塞进同步事务。
- src/app/runtime.ts：Runtime extends Cordis Service，构造 Store、Sessions、DshExecutor、MasterAssessor 等；SQLite 和状态目录锁。宿主组合根并非现成的通用依赖注入插件接口。
- src/executor/dsh.ts：单 Ticket 持久 Session 和目录；依赖 DSH Context、Session/Agent 类型及 background 子进程/子 Agent 生命周期，报告、重试和恢复逻辑需适配。
- src/deployment.ts：Deployment.repository 为单字符串；启动时检查 GitHub CLI 身份和仓库权限。因此多项目不是只新增 YAML 即可。
- docs/007-architecture.md：Engine 为外层状态唯一写者；Effects 持久化副作用；Outbox 负责发送；SourceRegistry 提供接入边界；Settings、Prompts 有版本管理。

## 3. 改造矩阵（复杂度是定性估计，非工期承诺）
|模块|建议|复杂度|验证条件|
|---|---|---|---|
|core/ports、Engine、领域状态|优先保留|低至中|原有测试通过，项目绑定不破坏生命周期|
|Store、Effects、Outbox|优先保留|中|事务、重试、去重、迁移验证|
|DshExecutor|增加替代 Executor 或重构宿主|高|真实 CLI 执行、回调、取消、恢复|
|Sessions、MasterAssessor|首期保留 DSH，后续抽象|高|非 DSH Router 能提交合法决策|
|Deployment、Setup、Commands、环境|项目化|高|两个仓库的权限、路径和命令隔离|
|SourceRegistry、GitHub/Feishu|保留协议，按项目路由|中高|事件归属与授权正确，无跨项目误路由|
|Dynamic Team Runtime|新建|高|动态角色、依赖、状态、事件、恢复及独立验证|
|Codex/Claude Code Adapter|新建|中高|实际授权、结构化结果、会话恢复、取消|
|UI/Panel|暂缓或兼容调整|中高|项目筛选、状态和异常可见|

## 4. 两种路线
A：保留 DSH 宿主与 Router，通过任务工具或适配层调用外部 Agent，新增团队运行时。改动面较小；缺点是仍需要 DSH，外部 Agent 生命周期和权限需要补齐。
B：抽取领域核心和持久化机制，重写宿主组合层及 Session、Assessor、Executor 等适配。更符合完全多引擎目标，但需重做更多基础设施。
建议先 A 验证，不承诺 A 无侵入可行；如果 DSH 安装、许可、Router 替换或外部任务控制不满足要求，再进入 B。避免在验证之前大规模 fork 重构。

## 5. 最小技术验证清单
1. 固定上游 commit，安装 Node/pnpm/DSH，运行 pnpm check，记录依赖、许可和基线结果。
2. 扫描 src/core 的外部依赖和测试；确认可脱离宿主运行的边界。
3. 编写 FakeExecutor，验证 start/deliver/stop、事务提交后执行、状态回调、崩溃恢复与重复消息。
4. 接入 Codex 与 Claude Code，各完成一个只读或隔离仓库任务；测试失败、取消、授权、额度、结构化事件。禁止凭证复制。
5. 注册两个测试项目，验证 project_id 在 Trigger/Ticket/Assignment 的解析、固定绑定和权限传播；测试歧义及跨项目拒绝。
6. 用一个简单开发任务验证项目助理动态生成角色和计划、代码交接、独立验收、失败返工、持久化恢复。
7. 对照两种路线，基于实际改动文件、依赖和测试结果决定最终复用边界。

## 6. 风险与当前阻塞
本次只通过公开网页读取指定源码与架构文档；容器尝试 git ls-remote 失败（DNS 无法解析 github.com），未取得完整源码快照，未锁定 commit，未安装依赖、运行测试或编写改造代码。不能声称所有模块可原样复用，不能提供可信复用百分比或准确工期。DSH 各依赖本身的开放程度尚需逐包核验。以上结论为静态初评。

## 7. 来源
- https://github.com/deepseek-ai/dsh-superagent-prototype
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/docs/007-architecture.md
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/package.json
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/core/ports.ts
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/app/runtime.ts
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/executor/dsh.ts
- https://github.com/deepseek-ai/dsh-superagent-prototype/blob/main/src/deployment.ts