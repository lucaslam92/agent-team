# Super Agent Skill 兼容专项设计 V0.1

日期：2026-12-14｜状态：设计草案，待双引擎实测
关联文档包括[总体架构](../Architecture.md)、[软件开发工作流](Software_Development.md)和[会话适配](A1_Sessions.md)。

## 1. 目标与范围

一份 Skill 源码兼容 Claude Code、Codex，并预留 DeepSeek 等模型或 Harness 的接入能力。Skill 是通用能力，不属于特定业务 Workflow。Role 仅为可选配置模板，不作为必需调度单位。首期单机运行，不建设分布式 Skill 服务，不自研完整 Coding Agent。

核心原则：Skill 编写一次，Provider 分别适配，Workflow 统一调度，Runtime 统一治理。兼容文件格式不等于兼容运行语义，更不代表执行准确度一致。

## 2. 规范与兼容边界

采用 Agent Skills 开放规范作为可移植基线，以 SKILL.md 的 name、description 为最小公共元数据；目录支持 scripts、references、assets。保持渐进式加载。平台专属扩展不得成为通用 Skill 的隐式依赖。

| 项目 | Claude Code | Codex | 统一策略 |
|---|---|---|---|
| Skill 内容 | SKILL.md | SKILL.md | 单一源文件 |
| 项目发现目录 | .claude/skills/ | .agents/skills/ | Adapter 生成或映射 |
| 用户发现目录 | ~/.claude/skills/ | ~/.agents/skills/ | 探测、记录并尽量隔离 |
| 显式调用 | /skill-name | $skill-name | Adapter 按实际 CLI/SDK 接口验证 |
| 项目指令 | CLAUDE.md | AGENTS.md | 统一规则来源，保留原生规则 |
| 子 Agent、Hooks、权限 | 专属机制 | 专属机制 | Runtime 协议与 Provider 映射 |
| 会话恢复 | 原生机制 | 原生机制 | 同引擎恢复；跨引擎重建 |

以上目录和交互语法是设计参考，实际行为须按安装版本、启动方式、工作目录及官方接口实测。交互命令不假定可直接用于非交互 SDK。

## 3. 模块边界

```mermaid
flowchart TD
 R[Canonical Skill Repository] --> S[Skill Registry]
 W[Worker / Project Assistant] --> S
 W --> T[Task Execution Spec]
 S --> T
 T --> V[Resolver and Policy Validation]
 V --> A[Claude Code Adapter]
 V --> B[Codex Adapter]
 V --> C[Generic Adapter - later]
 A --> O[Task Workspace and Evidence]
 B --> O
 C --> O
```

- Registry：索引 Skill 的 ID、版本、内容摘要、能力标签、依赖、来源与权限需求，不直接执行。
- Resolver：解析指定 Skill、依赖、版本、适用 Provider 与授权；缺失或不兼容时明确阻塞。
- Context Builder：装配当前任务目标、必要规则、契约及引用索引，控制上下文预算。
- Provider Adapter：创建 Session、映射 Skill 发现与激活、权限、参数、事件和恢复。
- Worker Runtime：管理流程、状态、重试、验证、交接与调度；不把这些职责写入通用 Skill。
- Governance：强制权限、脚本信任、凭据隔离、审计、预算。

## 4. 源码与目录约定

```text
agent-team/
  skills/
    common/
    software-development/
      contract-decomposition/
        SKILL.md
        references/
        scripts/
        assets/
    quantitative-research/
  workflows/
  providers/
    claude-code/
    codex/
  config/
    skill-registry.yaml
```

示例 SKILL.md：

```markdown
---
name: contract-decomposition
description: 将复杂逻辑设计契约拆成总纲和可独立设计的功能契约。
---

# 目标
保持业务逻辑完整性，降低单个详细设计 Session 的上下文压力。

# 输入
原始需求索引、Master Design Contract。

# 方法
识别功能边界、共享逻辑和依赖，生成子契约并检查覆盖情况。
仅在需要时读取 references 中相关资料。

# 输出
overview.md、dependency-map.yaml、features/。
```

Skill 不内置具体 CLI 的 slash 命令、模型名称、会话启动方式、项目私有路径或凭据。标准之外的 Provider 专属元数据集中于适配配置，不复制业务正文。

## 5. 注册、版本与依赖

```yaml
id: software-development/contract-decomposition
version: 1.0.0
source: skills/software-development/contract-decomposition
entrypoint: SKILL.md
capabilities: [contract-decomposition]
providers: [codex, claude-code]
requires:
  tools: [workspace.read, workspace.write]
  skills: []
trust: reviewed
```

Registry 元数据是内部协议，不直接写入原生 Frontmatter。执行时锁定源码版本与内容哈希，记录脚本及引用资源清单。依赖应明确、无循环；默认不递归注入依赖全文。外部来源须经过审核授权，禁止未经授权下载并执行脚本。项目级与全局同名 Skill 不允许静默覆盖，使用命名空间及显式优先级。

## 6. Task Execution Spec

```yaml
task_id: design-003
objective: 拆分大型逻辑设计契约
provider: codex
session: isolated
skills:
  mode: explicit
  primary:
    id: software-development/contract-decomposition
    version: 1.0.0
context:
  required: [master-contract.md]
  on_demand: [prd.md, shared-rules.md]
permissions:
  repository: read_only
  task_workspace: read_write
outputs: [overview.md, dependency-map.yaml, features/]
verification: contract-coverage
```

上述为内部配置示例。Role/Profile 可以提供默认配置，但不强制绑定多个 Skill；最终解析后的执行规格才是调度依据。权限取全局、项目、任务及 Provider 能力的交集，Skill 不能扩大权限。

## 7. 加载策略与上下文预算

| 模式 | 行为 | 应用 |
|---|---|---|
| Explicit | 指定主要 Skill，仅激活所需内容 | 已确定的 Workflow 节点，默认 |
| Selective | 提供少量候选，按需激活 | 动态分析任务 |
| Discovery | 查询 Registry 元数据，不加载全文 | 项目助理规划 |

绑定表示可使用，激活表示本次实际加载。一个 Session 聚焦一个主要推理目标；多个重型 Skill 应优先拆成独立任务或 Session，使用持久化产物交接。引用资料按需读取，脚本按授权执行。记录 Skill 索引、指令、任务输入、工具结果及上下文消耗（引擎能提供时），预留代码探索、推理和输出预算；超预算时拆分任务或重建 Session，不静默丢弃强制规则。

## 8. Adapter 实现策略

P0 优先验证原生 Skill 加载：在隔离任务工作空间将选定标准 Skill 映射到各引擎支持的目录，使用官方 CLI/SDK 创建 Session。映射优先采用受控复制或只读挂载，避免修改原始仓库及用户全局配置。

必须检查父目录、项目目录、用户级配置的自动发现行为。如果无法证明无关 Skill 已隔离，不得宣称严格隔离；可采用经验证的最小配置启动或显式读取选定 SKILL.md 的兼容模式，并标记执行模式差异。显式读取并不天然禁用原生自动发现。

Claude 专属 context: fork、agent、allowed-tools、动态命令注入、$ARGUMENTS 等不能作为公共语义；由 Runtime 独立 Session、结构化参数、工具授权和 Context Builder 实现。Codex 专属元数据及工具配置同样留在 Adapter。无法安全映射的能力须拒绝执行或请求调整，不做静默降级。

统一输出至少记录 task_id、attempt_id、provider、provider_version、session_id、skill_id/version/hash、激活证据、状态、产物、错误及资源用量（若可获得）。模型声称已使用 Skill 不等于实际激活证据。

## 9. Rule 与项目指令

规则统一维护在项目配置或知识库，按任务引用。保留仓库原有 CLAUDE.md、AGENTS.md，不覆盖源文件；发现规则冲突时记录并阻塞关键任务，等待裁决。规则用于约束行为，Skill 用于描述方法，真正的权限由沙箱、操作系统或受控工具强制执行，不依赖 Prompt。原生配置、继承范围及优先级必须进行实测。

## 10. 会话恢复和引擎切换

同 Provider 优先使用经验证的原生 resume；跨 Provider 不转换私有 Session 历史，而从 Task Workspace 的任务状态、版本锁、上下文清单、契约、产物和交接记录重建。恢复前检查工作区版本、未完成副作用、权限及输出完整性，防止重复提交或部署。认证使用官方支持方式；不读取或复制其他 CLI 的私有登录令牌。

## 11. 国产模型扩展

原生支持 Agent Skills 的 Harness 可增加对应 Adapter；只有模型 API 的 Provider 则需要独立的执行循环、工具调用、上下文管理和状态恢复能力。Generic Adapter 可复用标准 Skill 内容，但不得把文本注入等同于完整 Agent Harness。首期优先 Codex 和 Claude Code，DeepSeek 原有能力按 M0 复用结果接入。

## 12. 验证矩阵

| ID | 测试 | 通过条件 |
|---|---|---|
| SK-01 | 同一 Skill 的双引擎识别 | 两端识别同一版本及入口 |
| SK-02 | 显式激活 | 有可核验激活记录或兼容加载证据 |
| SK-03 | references 按需读取 | 必需资料可读，无关资料无需预加载 |
| SK-04 | scripts 执行 | 授权脚本成功，越权脚本拒绝 |
| SK-05 | 无关 Skill 隔离 | 检查用户级、父目录和项目级发现，记录实际范围 |
| SK-06 | 参数与规则传递 | 结构化输入完整，规则冲突可检测 |
| SK-07 | 产物与事件 | 统一状态、输出校验、失败可追踪 |
| SK-08 | 恢复与切换 | 从持久化状态恢复，不重复副作用 |
| SK-09 | 权限与凭据 | 越权文件、工具操作被阻断，日志无凭据 |
| SK-10 | 双引擎质量对照 | 固定需求、代码版本、Skill 版本及预算，记录覆盖率、缺陷、返工、上下文峰值、总 Token、耗时 |
| SK-11 | Skill 版本变更 | 运行中更新 Registry 不影响已锁定任务 |
| SK-12 | 不支持的能力 | 明确失败或申请调整，不静默跳过 |

所有测试初始状态为 NOT_RUN；尚未安装、启动或实测双引擎。SK-10 不预设两者质量相同；结果须保存原始证据和版本信息。

## 13. 实施计划与非目标

- M0：探测实际 CLI/SDK 版本、原生发现、显式激活、权限、事件和恢复接口。
- M1：建立最小 Skill Registry、版本锁及工作空间装配契约。
- M2：实现 Codex / Claude Code Adapter，跑通 SK-01 至 SK-09、SK-11、SK-12。
- M3–M4：接入动态编排与独立验证，使用软件开发 Workflow 执行 SK-10 对照实验。
- 后续：国产模型适配、专属能力扩展、Skill 推荐和沉淀机制。

首期不做复杂推荐算法、自动生成 Skill、完整自研 Harness、分布式运行。专项设计补充现有四份文档，不替代总体架构，不将开发特有流程写入通用 Runtime。

## 14. 规范参考

- Agent Skills Specification：https://agentskills.io/specification
- Claude Code Skills：https://code.claude.com/docs/en/skills
- Codex Skills：https://developers.openai.com/codex/skills

具体能力以 M0 锁定的官方文档和实际安装版本为准。
