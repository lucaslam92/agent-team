# OpenWiki 源码复用与技术验证评估 V0.1

> 历史资料 · 保留原评估和验收依据。当前方案见[文档导航](../README.md)。

日期：2026-12-15
状态：模块级源码静态初评；所有运行验证 NOT_RUN。
上游：https://github.com/langchain-ai/openwiki
关联：Super Agent 总体架构 V0.3、Skill 兼容专项 V0.1、Knowbase 架构 V0.1。

## 1. 结论与复用边界

优先采用独立组件集成，不 fork，不引入第二套通用 Agent 编排引擎。个人环境优先验证 OpenWiki 本地 MCP 与现有 Codex / Claude Code 的协作；企业环境保留无 MCP、无 OpenWiki 的 Native Skill 基线。OpenWiki 的知识文件、事实证据、页面生成和增量更新有较高复用价值。外部知识源和公司数据的处理必须遵循批准的网络、模型、软件及数据政策。

本次读取 main 分支关键源码及 README；package.json 声明 0.9.0、MIT、Node >=22.22.0。尚未固定完整仓库 commit、完整依赖许可审核、安装或执行测试；npm 发布版本不假定与 main 一致。以下为静态证据，不是生产能力验收。

## 2. 源码模块逐项评估

| 模块与入口 | 已观察到的实现 | 建议 |
|---|---|---|
| src/generation/repository-run.ts | begin/plan/next/submit/finish 生命周期，页面提交先验证文件及 Claims，再记录完成；finish 检查 pending、处理 skipped、同步索引、保存 checkpoint，最后删除运行状态 | 通过 MCP 复用；知识任务状态作为 Ticket 的内部状态，不替代通用 Runtime |
| src/generation/page-jobs.ts | 页面计划规范化、必要修订任务、Claim reconciliation | 复用页面级任务拆分；不把业务 Workflow 写入该模块 |
| src/generation/run-state.ts | .run.json、schema version、planning/generating、pending/skipped/complete、PageJob 目标和 seedPaths | 复用恢复机制；并发与进程隔离需实测 |
| src/integrations/core/protocol.ts | Zod 定义十个 MCP 工具，检索与知识生成协议 | 主要集成边界 |
| src/integrations/core/session-manager.ts | HostSessionManager 调用 repository-run 函数，维护单活动 run | 每个活动 run 独立实例或串行写入，不能假设共享进程支持多项目并发 |
| src/retrieval/wiki.ts | 按 Markdown 章节检索、内存 SQLite FTS5、BM25、源码路径与词覆盖排序 | 直接复用；中文效果和大库性能需测试 |
| src/claims/brains/code/runtime.ts | ClaimSession、ClaimsStore、RepositoryEvidenceResolver、preflight、finalize | 代码知识证据复用；非代码证据尚未统一 |
| src/agent/wiki-finalizer.ts | Mermaid、索引、链接、来源与生成 provenance 校验 | 优先复用确定性处理 |
| src/connectors/registry.ts | git-repo、notion、google、slack、x、custom-mcp 等注册 | 按需启用，注册不等于认证可用 |
| src/ingestion/ingestion.ts | 部分来源先确定性采集，再调用 runOpenWikiAgent 进行 local-wiki 综合 | 与 Code Wiki 外部 Agent 路径不完全相同；先不依赖 |
| src/agent/repository-runner.ts | 原生 DeepAgents 规划与页面 worker | 不主动引入通用调度；按需验证 |
| CLI / Visualizer | 安装和操作入口、可视化 | CLI 用于验证；可视化非核心 |

证据链接：
- https://github.com/langchain-ai/openwiki/blob/main/src/generation/repository-run.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/generation/run-state.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/generation/page-jobs.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/integrations/core/protocol.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/integrations/core/session-manager.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/retrieval/wiki.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/claims/brains/code/runtime.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/agent/wiki-finalizer.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/connectors/registry.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/ingestion/ingestion.ts
- https://github.com/langchain-ai/openwiki/blob/main/src/agent/repository-runner.ts

检索实现使用 title/description/heading/prose/identifiers 的 BM25 权重 8/4/6/1/3，并优先路径匹配和查询词覆盖。不是向量数据库。证据校验能确认来源、版本和持久化，不证明所有语义结论正确。页面更新保留未重新生成页面的历史检查点，不应将整个 Wiki 无条件标为最新。

## 3. MCP 与无 MCP 的复用方式

MCP 接口：openwiki_list_workspaces、openwiki_list_wikis、openwiki_search、openwiki_read、openwiki_begin、openwiki_submit_plan、openwiki_next_page、openwiki_inspect_page_claims、openwiki_submit_page、openwiki_finish。

无 MCP 的 Local Adapter 属于拟研发方案：可评估直接调用 beginRepositoryRun、submitRepositoryPlan、nextRepositoryPage、submitRepositoryPage、finishRepositoryRun、searchWiki、readWikiSections。它们是源码内部函数，并非承诺稳定的公共 SDK；需锁定 commit、解耦实例状态、实现持久化恢复和输入验证。不要假设每次启动一个 CLI 进程就能恢复原有内存 Session。首期企业方案优先 Native Skill，不以改造 Local CLI 为前置条件。

## 4. macOS M0 实操指南

仅使用个人授权的无敏感数据测试仓库。不要在公司源码目录试装。以下命令基于已核对的上游 README；本机实测尚未执行。

### 4.1 环境检查与安装

```bash
node --version
npm --version
git --version
command -v codex
command -v claude
npm view openwiki version engines license
```

Node 版本须满足实际安装包要求（当前 main 要求 >=22.22.0）。若不满足，使用自己已有的 Node 版本管理器安装满足要求的版本，避免覆盖公司管理的环境。

```bash
export OPENWIKI_TELEMETRY_DISABLED=1
npm install -g openwiki
openwiki --help
openwiki integrations list
npm list -g openwiki --depth=0
```

安装依赖和使用模型可能联网；关闭匿名统计不等于离线。记录 npm 安装的确切版本，必要时使用 npm install -g openwiki@<已确认版本> 重现。不要记录登录令牌。CLI 模型认证使用已有官方登录方式；不得假定所有订阅额度或企业权限可复用。

### 4.2 建立隔离样例

```bash
TEST_ROOT="$(mktemp -d "$HOME/openwiki-m0.XXXXXX")"
cd "$TEST_ROOT"
git init
mkdir -p src
printf '# Wiki M0\nSynthetic repository, no confidential data.\n' > README.md
cat > src/message.py <<'PY'
def can_recall(owner: bool, age_seconds: int) -> bool:
    return owner and 0 <= age_seconds <= 120
PY
git add README.md src/message.py
git commit -m "test: synthetic wiki fixture"
```

若 Git 提示缺少身份，按自己的测试仓库配置身份，不必修改全局设置。保留 TEST_ROOT 路径。该样例故意简单，真实大型仓库成本与准确度需另外测试。

### 4.3 项目级集成

在样例仓库内执行：

```bash
openwiki integrations install codex --project .
openwiki integrations install claude --project .
openwiki integrations list --project .
git status --short
```

安装器可能生成本地 MCP、Skill 和项目指令配置。检查 diff、配置及启动命令后再授权，确认 MCP 是本地进程而非未知外部服务。不要盲目提交配置文件。重新启动对应 Agent 会话，从项目目录运行 codex 或 claude，要求使用 OpenWiki 为当前仓库初始化代码知识，覆盖 can_recall 的权限、时间边界、代码证据。具体调用方式以实际安装 Skill 提示为准，不假定 slash 命令适用于所有非交互模式。

记录 MCP 工具是否可见、是否实际调用 begin/plan/page/finish、生成路径、Claims 及源版本；检查 git status、git diff、生成的 Markdown 和索引。用另一引擎查询既有知识，要求定位规则和源码，不先重建整个 Wiki。

### 4.4 增量更新和失效测试

```bash
python3 - <<'PY'
from pathlib import Path
p = Path("src/message.py")
p.write_text(p.read_text().replace("<= 120", "<= 60"))
PY
git add src/message.py
git commit -m "test: change recall window"
```

让已集成的 Agent 更新 Wiki 并查询新规则。检查旧知识是否标记过期或被修订、Claims 是否指向新证据、未更新页面是否保留旧 checkpoint。不要把源码改变后仍返回旧规则的情况判作通过。

### 4.5 清理与无 MCP 对照

```bash
openwiki integrations uninstall codex --project .
openwiki integrations uninstall claude --project .
openwiki integrations list --project .
git status --short
```

保留测试产物供评审，先不删除目录。若要做 Native 对照，在另一个干净测试副本启动 Agent，确保无 OpenWiki MCP 暴露；使用本地 read/grep/Git 与知识 Skill 生成同样卡片，核对源码证据，执行同样的 120→60 变更。此模式是我们的拟实现方案，不是 OpenWiki 原生无 MCP 的等价实现。

## 5. 验收矩阵

所有项目初始 NOT_RUN。每次记录安装包版本、Node/CLI 版本、源 commit、引擎、配置、实际命令、产物路径、失败原因；敏感凭据与原始公司资料禁止外传。

| ID | 验证 | 通过条件 |
|---|---|---|
| KB-01 | 安装 | CLI 可运行，依赖版本有记录 |
| KB-02 | Codex 建设 | 生成可读 Wiki、页面和证据 |
| KB-03 | Claude Code 建设 | 独立测试副本成功，非仅口头声称 |
| KB-04 | 跨引擎复用 | 另一引擎读取同一已生成知识并核对源码 |
| KB-05 | 定向功能建设 | 确认能否只更新目标功能；若不支持标记限制 |
| KB-06 | 增量更新 | 120→60 后正确更新，不误标旧页面 |
| KB-07 | Claims 失效 | 修改/删除来源后检测失效 |
| KB-08 | MCP 检索 | search/read 返回相关章节与来源 |
| KB-09 | 多项目 | 独立目录、无跨项目泄露、同库写入串行 |
| KB-10 | OKF | 自定义功能卡片可读取，未知字段处理明确 |
| KB-11 | 非代码知识 | 只用合成资料，验证独立执行路径 |
| KB-12 | 经验沉淀 | 任务经验形成候选知识，未经审核不提升为规则 |
| KB-13 | 中文检索 | 用预设问题检查召回和错误结果 |
| KB-14 | 成本 | 记录耗时、Token（可得时）、上下文峰值及质量 |
| KB-15 | 依赖与安全 | 固定 commit、许可审计、网络行为与凭据隔离 |
| KB-16 | Native 无 MCP | 同样功能卡片可通过本地 Skill 生成、读取、更新 |
| KB-17 | 中断恢复 | 中断后恢复且不重复完成或错误标记 |
| KB-18 | 企业 Local CLI 可行性 | 仅静态评估后独立验证，不作为首期阻塞条件 |

## 6. 实验与研发裁决

首轮在 Mac 只做 KB-01/02/04/06/08/16；之后补 Claude 独立生成、恢复与隔离。采用相同需求及源版本，对比原生代码探索、Native 卡片、OpenWiki 卡片三种方式；衡量定位准确、需求遗漏、上下文峰值、总成本、过期知识误用。没有运行证据之前，不将任何适配标为已完成。

不默认引入图谱、向量数据库、OpenWiki 原生 Agent 调度或个人知识外部连接器。若现有 MCP 能满足个人代码 Wiki，保持上游不改；若企业禁止 MCP，采用 Native；仅当程序化证据校验的收益明确且政策允许时再评估 Local CLI。
