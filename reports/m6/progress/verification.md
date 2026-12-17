# M6 主动任务推进专项验证报告

2026-12-17 · Asia/Shanghai · 事件时间使用 UTC

**本机离线验收通过。** 工作区及干净副本各通过 370 项测试，含 9 项新增专项测试。双仓样例首次验收失败后只重跑 Web 和集成节点，复验通过后生成 1 份本地回执、3 条经验和 0 条远程运行记录。两次独立宿主演练均验证了自动验收和人工交付可以分开启用。

[实施计划第 5 节](../../../docs/SuperAgent_Implementation_Plan_v0.1.md)列出的 M6 知识验收见[原报告](../verification.md)。本次按[总体架构第 9 节](../../../docs/SuperAgent_Architecture_Draft_v0.3.md)补充已有团队工单的主动推进。默认只给出下一步建议。操作、权限和回退见[运行手册](../../../docs/M6_operations.md#主动任务推进)。

## 执行记录

环境为 macOS arm64、Node.js 24.22.3、SQLite 3.54.1、pnpm 11.7.0、TypeScript 6.0.3 和 Vitest 4.1.8。两轮均通过 Core 的 18 项哈希及导入边界检查、构建和类型检查。日志中以占位符替换了本地工作区和临时目录路径。

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| 工作区全量 | 13 个测试文件，370/370，Vitest 用时 28.22 秒 | [check.log](check.log) |
| 干净副本 | 排除 node_modules 和 dist，冻结锁文件离线安装，复用 48 个包。370/370，Vitest 用时 28.80 秒。M4 CLI、原 M6 演练和主动推进演练均退出 0 | [clean-check.log](clean-check.log) |
| 专项复跑 | 9/9，19.74 秒。采集每例结束时的验收状态、指纹、审计事件、回执和经验计数 | [matrix.log](matrix.log) · [测试源码](../../../apps/host/tests/progress.spec.ts) |
| 独立宿主 | 通过本机 Unix 套接字提交写任务，只轮询查询，宿主完成 1 次验收。人工确认交付后强制重启，再提交只读任务 | [cli.log](cli.log) · [演练源码](../../../apps/host/knowledge-demo.mjs) |
| 归档复核 | 两轮的工单、验收对象摘要和回执一致。复核来源引用、复用与过期结果，以及双仓失败和通过两次的验收指纹 | [replay.log](replay.log) · [复核脚本](../../../scripts/verify-m6.mjs) |

## 关键断言

| 场景 | 结果 |
| --- | --- |
| 默认行为与项目隔离 | 未指定 `--auto-verify` 时，即使允许自动交付也不启动验收。查询不增加事件。另一个项目看不到该工单，已取消工单从建议中消失。 |
| 授权与撤权 | 只读任务申请自动验收、缺少规则、全局或项目拒绝、任务权限不含 `verification.auto` 均在建单前拒绝。撤权后可人工验收。返工期间撤权会阻止复验，重新授权后关闭交付开关，复验通过仍保留人工交付。 |
| 暂停、重启与输入 | 暂停期间不自动验收，重启后按版本去重。建单后开启自动交付不会扩大原授权。追加输入后只验收第 2 版，达到返工上限转人工检查。 |
| 规则、候选与 PR | 规则变化提示 `CRITERIA_CHANGED`。候选内容变化只记 1 次失效，未生成验收结果。PR 头摘要冲突时返回 `PR_HEAD_MISMATCH`，未发布。 |
| 双仓自动交付 | 明确授权自动验收、自动交付与学习。第 1 版退出码 1，第 2 版退出码 0，两版各 1 个 `verification.automatic` 事件。最终指纹等于第 2 版证据。重启对账后仍只有 1 份回执和 3 条经验。 |
| 人工交付与经验复用 | 独立宿主未收到手动 verify，`next` 返回 deliver，subject 与回执一致。SIGKILL 后重启，新工单命中 1 条指南和 1 条经验，跨项目命中 0 条。只读工单返回 review 和 READ_ONLY。源码更新后 2 条引用过期，命中为 0。 |

## 复现

在仓库根目录、依赖缓存可用且允许本机套接字的环境中运行。最后两条命令复核随报告归档的证据。

```sh
pnpm install --offline --frozen-lockfile
pnpm check
PROGRESS_EVIDENCE=1 pnpm exec vitest run apps/host/tests/progress.spec.ts --reporter=verbose
pnpm cli:m4
pnpm demo:m6
pnpm demo:progress
node scripts/verify-m6.mjs --progress
(cd reports/m6/progress && shasum -a 256 -c SHA256SUMS)
```

## 验收边界

本次使用临时 Git 仓库、离线执行引擎和本地制品。没有调用真实模型或连接外部测试服务器。Claude Code 和外部测试服务器真实验收继续保留。主动推进不会发起远程部署。撤销自动验收授权只阻止后续自动验收和未开始的自动发布，已经发起的执行、返工及已交付制品需要另行处置。
