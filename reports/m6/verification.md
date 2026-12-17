# M6 项目知识与经验沉淀验证报告

2026-12-17 · Asia/Shanghai · 日志内 ISO 时间使用 UTC

**结论：实施计划中的来源版本、过期检测、项目权限隔离和知识命中证据四项本机验收均通过。** 工作区和干净目录各通过 361 项测试。两轮独立宿主演练均在重启后由新工单命中 1 条项目指南和 1 条历史经验。默认分支产生新提交后，这 2 条旧记录均被排除。跨项目命中为 0。

## 运行结果

本机环境为 macOS arm64、Node.js 24.22.3、pnpm 11.7.0、SQLite 3.54.1、Git 2.54.0、TypeScript 6.0.3 和 Vitest 4.1.8。Core 基线 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` 的 18 项哈希与导入边界通过。归档替换了工作区和临时目录的绝对路径。

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| 工作区 pnpm check | 构建、类型检查和 12 个测试文件通过。361/361，Vitest 30.30 秒 | [全量日志](check.log) |
| 干净目录 | 排除 dist 与 node_modules 后复制源码，冻结锁文件离线安装。361/361，Vitest 31.62 秒。M4 CLI、M5 回环 SSH 与 M6 CLI 全部退出 0 | [独立环境日志](clean-check.log) |
| M6 与存储专项 | 9 项知识测试和 10 项存储测试通过，19/19，已计入全量 | [专项日志](matrix.log) · [知识测试](../../apps/host/tests/knowledge.spec.ts) · [存储测试](../../packages/storage/tests/store.spec.ts) |
| 独立宿主端到端 | 通过 Unix 套接字执行索引、查询、首次交付、强制重启、复用、过期、重建和退役 | [CLI 日志](cli.log) · [演练源码](../../apps/host/knowledge-demo.mjs) |
| 归档复核 | 两轮来源摘要、命中引用、交付指纹、跨工单复用与状态变更一致。故障恢复及两条返工记录复核通过 | [复核日志](replay.log) · [复核脚本](../../scripts/verify-m6.mjs) |

## 验收矩阵

依据[实施计划第 5 节](../../docs/SuperAgent_Implementation_Plan_v0.1.md)，并采用[研发工作流设计](../../docs/SuperAgent_Software_Development_Workflow_Design_v0.1.md)中回查对应版本源码的原则。

| 验收项 | 观测与断言 |
| --- | --- |
| 来源版本 | 从 Git 默认分支提交读取普通文件，记录仓库身份、commit、blob、路径和 SHA-256。未提交文本不会进入索引。重复建索引得到相同条目。拒绝符号链接、越界路径、非 UTF-8、NUL、超限文件和伪造元数据。 |
| 过期检测 | 查询时回查原始字节。默认分支推进、仓库来源改变、仓库不可用、验收规则变化和交付包损坏均阻止旧内容进入任务。旧工单不能使用晚于其冻结基线的索引。重建后可命中新版，退役后同版不能重新激活。 |
| 权限隔离 | 两项目使用相同仓库名、相同路径和相同关键词。分别只返回本项目记录。拒绝跨项目退役、个人任务和缺失项目。全局、项目、任务任一层不足时拒绝，撤销写权后重放旧索引请求仍被拒绝。移除 read_files 后不返回该文件。 |
| 命中证据 | 引用记录匹配词、分值、来源版本、行列与摘录摘要，借助 runId、attemptId、manifest 摘要与网关输入摘要关联具体执行。专用[离线子进程](../../examples/m6/check-references.mjs)核验收到的每个实际摘录与清单一致。未命中和未启用分别记录，强制重启后投影一致。 |
| 经验沉淀 | 在 M4 的独立验收及交付回执确认后，按规则记录来源。双仓样例首轮 refresh 和 consistency 失败，复验通过后得到 API 1 条、Web 2 条经验。两条返工经验同时关联失败与通过指纹。新任务命中后仍需独立验收。 |
| 事务恢复 | 在首条经验写入后、SQLite 提交前向专用宿主发送 SIGKILL。重启前读取数据库得到 0 条经验和 0 份回执。恢复、再次重启和重放请求后各 1 条，learned 事件 1 次。见[中断注入点](../../apps/host/tests/crash-publish.mjs)。 |
| 兼容与迁移 | 宿主 schema 2–6 升级至 7。模拟迁移冲突后数据库仍为 6，未留下半张新表。保留 M5 未知目标锁，禁止更新已写入的知识和退役记录。遇到版本 8 拒绝打开且文件字节不变。 |

## 如何追溯一次命中

在 [CLI 日志](cli.log) 中按 stage 顺序核对。source 给出项目 A 的 guide.txt 第 2 行及对应提交，initial 记录首单引用，delivery 将经验关联到同一工单的本地交付键、补丁摘要和验收指纹。reuse 是另一张工单，知识清单同时包含前两条引用。recovery 表明旧版本已退出检索，新版被退役。

| 追溯字段 | 工作区记录 |
| --- | --- |
| 指南所在提交 | `4a131f9871fbe13e49a16d68f3261992ddb1abaa` |
| 新版提交 | `6d74c1c403618d2366bbdec7f895a37b4cf161dc` |
| 经验 entryId | `55fa34c3b9fd9b56ecb8063e8cb25d24cd326aabaceec0dc8befa7478bccd99f` |
| 复用 runId | `ae1b77c5-bcea-4caa-bff7-fd06a7476966` |

## 复现与边界

```sh
pnpm install --frozen-lockfile
pnpm check
M6_EVIDENCE=1 pnpm exec vitest run apps/host/tests/knowledge.spec.ts packages/storage/tests/store.spec.ts --reporter=verbose
pnpm demo:m6
node scripts/verify-m6.mjs
(cd reports/m6 && shasum -a 256 -c SHA256SUMS)
```

最后两行仅检查归档证据。重新演练会创建独立目录和新运行标识。授权、命令和异常处理见 [M6 运行手册](../../docs/M6_operations.md)。

本轮使用临时 Git 仓库、离线执行器和真实本机子进程。知识默认关闭，需显式授权。当前支持不超过 64 KiB 的 Git 文本文件及启用 --learn 后生成的 M4 交付经验。检索采用标识符与汉字双字匹配，最多返回 5 条。过期按版本和证据变化判定，需要显式重建。没有批量导入旧任务、外部知识库或用户私有项目。测试证明了摘录到达执行器，未评测真实模型采纳率或业务收益。

按要求未进行 Claude Code 和外部测试服务器的真实验收。M5 回归仅使用本机回环测试端。上述两项真实验收继续保留。
