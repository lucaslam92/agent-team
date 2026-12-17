# Super Agent Knowbase 通用架构设计 V0.1

日期：2026-12-15
状态：设计草案，待技术验证。
方案 A 的接入和验收见 [A6](A6_Rollout.md)。相关资料包括[软件开发工作流](Software_Development.md)、[Skill 兼容](Skill_Compatibility.md)和 [OpenWiki 复用初评](../archive/OpenWiki_Assessment.md)。

## 1. 定位与核心原则

Knowbase 是跨业务场景的认知持久化能力，不是代码索引平台，不依赖特定 Workflow。知识建设可以作为独立 Ticket，也可以在任务执行前、中、后按需触发。个人与企业共享规范、Skill 和授权后的工具实现，不共享实际数据。OpenWiki 为可替换增强组件；Native 模式是最低可用基线。

首期 Markdown + YAML/JSON + Git，普通文件检索；不强制图谱、向量数据库、全仓知识预生成、分布式服务。大模型直接探索源码生成功能卡片，源码是事实来源，卡片是可验证认知缓存。

## 2. 架构

```mermaid
flowchart TD
 W[Worker / Standalone Agent] --> K[Knowbase Gateway]
 P[Project Registry and Policy] --> K
 K --> N[Native Skill and Files]
 K --> M[OpenWiki Local MCP Adapter]
 K --> L[Optional Local CLI Adapter - proposed]
 N --> S[Portable Knowledge Store]
 M --> S
 L --> S
 S --> C[Context Builder]
 C --> W
```

Gateway 是统一逻辑接口，不要求单独服务进程。独立使用时，企业授权 Claude Code / Codex 可以直接通过 Skill 读写知识文件，无需 Super Agent 常驻进程。不同实现不承诺完全相同的校验能力。

| 模块 | 职责 |
|---|---|
| Knowledge Registry | 作用域、ID、类型、来源、版本、索引 |
| Resolver | 搜索、读取、按需扩展上下文 |
| Builder | 通过 Skill 提取、编译、更新知识 |
| Verifier | 来源核对、格式、冲突与失效检查 |
| Lifecycle | 版本、状态、审核、归档与回滚 |
| Reflection | 任务经验候选提取与提升 |
| Adapter | Native、OpenWiki MCP、可选 Local CLI |
| Governance | 授权、数据边界、审核、审计 |

## 3. 接入模式

| 模式 | 使用条件 | 实现 |
|---|---|---|
| Native | 允许内部 AI 和本地文件工具；不允许 MCP 或第三方程序 | Skill + Markdown + Git + 原生代码搜索 |
| OpenWiki MCP | 个人或经批准环境 | 本地 MCP 进程提供检索、生成、Claims、增量更新 |
| OpenWiki Local CLI | 企业批准第三方源码但不允许 MCP，且确有需要 | 自研薄 CLI 调用经过审查的内部函数，尚未实现 |

MCP 本身不等于外部网络服务；本地 MCP 也必须遵循公司政策。Local CLI 不得用于绕过禁止第三方组件或数据出境的政策。禁用外部 MCP 不代表模型推理离线；仅使用批准的模型、网络目的地、仓库与存储。禁止将公司知识同步至个人仓库。

三种模式共用基础知识结构，OpenWiki 的 OKF/Claims 扩展通过映射保存；未验证完整双向兼容前，不宣称无损互换。Native 不伪造 OpenWiki 的 verification stamp，不把 AI 自评当成程序化证明。

## 4. 知识范围与类型

作用域：user（用户偏好）、global（跨项目通用知识）、project（项目独有知识）、task（临时上下文和产物）。个人/企业属于更高层的信任域，作用域在信任域内部解析。默认不跨域、不自动将 task 提升为长期知识。

知识类型：项目地图、业务知识、功能卡片、技术知识、规则、架构决策、经验、验证方法、外部资料、用户偏好。Skill 描述方法；Rule 是约束；Knowledge 描述事实；Task State 描述运行状态；Evidence 是依据，分别维护。

## 5. 文件与分层规范

```text
knowbase/
  user/
    index.md
    preferences.md
  global/
    index.md
    engineering/
    experience/
  projects/
    <project-id>/
      index.md
      project-map.md
      features/
      business/
      architecture/
      rules/
      decisions/
      verification/
      experience/
```

每个知识单元提供 L0 摘要用于发现、L1 概览用于规划、L2 详情和来源用于执行。可以在单一 Markdown 中按章节实现，不强制重复保存三份文件。原始代码、Notion 文档等可保留在批准的源系统，仅存必要的引用和版本。任务状态与原始日志留在 Task Workspace。

示例（内部规范草案，并非已验证 OKF schema）：

```yaml
id: demo.message-recall
scope: project
project_id: demo
type: feature
title: 消息撤回
summary: 所有者且未超过时间窗口才能撤回
status: draft
sources:
  - type: git
    repository: demo
    commit: "<actual commit>"
    path: src/message.py
    symbol: can_recall
dependencies: []
last_reviewed: null
```

正文记录功能目标、入口、调用链、状态变化、异常场景、规则引用、已知限制。证据需要精确来源、版本和适当的片段定位；重要事实可以用 claim ID 关联。没有依据的推断标注待确认。密码、令牌、个人敏感信息不得写入知识卡片。

## 6. 知识生命周期

Bootstrap：项目注册后按需生成轻量项目地图及规则索引。
On-demand：任务需要某功能，先查索引，缺失/过期时探索源码或授权资料并生成候选。
Reflection：任务完成或失败后提炼可复用经验，不复制全部对话和日志。
Maintenance：基于 Git Diff、外部文档版本或反馈检查影响范围、重复与冲突。

状态：draft → reviewed → active；来源变化或发现冲突 → stale → review / archive。审核必须记录证据和责任主体。安全、资金、业务强制规则不得由 AI 自动覆盖。Git 可回滚。关联文件不变不能证明间接依赖未变；未知影响保守标记待核对。

## 7. 统一接口（提案）

search(scope, query, filters, limit)
read(knowledge_id, section, detail_level)
ensure(task_id, required_knowledge)
propose_update(knowledge_id, sources, changes)
verify(knowledge_id, source_revision)
publish(proposal_id, approval)
reflect(task_id)

接口由本地函数、CLI、MCP 或文件 Skill 实现。读取与写入权限分离；Adapter 声明能力，如 claim_validation、incremental_update、section_read、resume，不支持时显式返回限制。不得静默改用未授权的外部 Provider。

## 8. Skill 划分

| Skill | 目标 |
|---|---|
| knowledge-init | 初始化项目地图与知识索引 |
| knowledge-search | 查询摘要并选择局部知识 |
| feature-understanding | 直接探索源码，生成功能卡片 |
| knowledge-update | 基于来源版本和 diff 提议更新 |
| knowledge-verify | 独立核对关键事实及证据 |
| knowledge-reflection | 提炼可复用经验候选 |
| knowledge-maintenance | 检查冲突、失效及归档 |

遵循统一 SKILL.md 公共规范，一个 Session 聚焦一个主要目标。Skill 不硬编码 OpenWiki MCP 指令；由 Adapter 暴露可用能力。优先复用原生读文件、grep、Git；脚本须经授权。

## 9. 与软件开发 Workflow 的关系

PRD：查询产品规则和历史需求。
Design Contract：引用业务规则与跨端逻辑。
Contract Assessment / Decomposition：按需使用全局知识索引和依赖。
Platform Design：读取项目地图、局部功能卡片及实际源码；不全量注入知识库。
Dev / Verify：基于局部契约、规则和真实代码独立执行。
任务结束：按 Git Diff 更新受影响卡片，经验形成候选知识；发布前核对。

其他场景可以独立定义自己的 Flow。例如量化研究使用研究方法、数据口径、实验决策与失败经验，不强制使用代码功能卡片或 PRD。Knowbase 不决定业务流程。

## 10. 项目配置（示例）

```yaml
project: demo
knowbase:
  adapter: native
  root: ./knowbase
  update_mode: propose
  allowed_scopes: [project]
policy:
  allow_external_mcp: false
  allow_external_sync: false
  approved_model_provider: enterprise-approved
```

配置不是安全控制本身。实际通过系统权限、沙箱、网络策略及批准的模型接入强制约束。个人项目可以选择 openwiki-mcp；企业配置与凭据独立保存。单机首期同库写入使用互斥与版本检查，跨项目独立根目录，不引入分布式锁。

## 11. MVP 与验收

P0：Native 文件规范、知识索引、项目绑定、权限隔离、来源记录、按需生成和核对。
P1：OpenWiki MCP 集成、增量更新、程序化证据校验、反思提取。
P2：经批准的 Local CLI、中文检索增强及规模性能优化。
暂缓：图谱、向量数据库、全量知识建设、自动提升规则、分布式知识平台。

技术验证参见 OpenWiki 复用评估文档的 KB-01~18。Mac 第一轮使用合成样例，先验证本地 MCP 与 Native 两条路径，随后用个人项目对照设计准确率、检索效果、峰值上下文、总 Token、耗时、返工及过期知识误用。

本设计不改变总体架构 V0.3 的单机、动态 Skill 编排、多项目和多 Provider 原则。未执行源码改造，未验证 OKF 双向兼容、企业环境许可或双引擎实际效果。
