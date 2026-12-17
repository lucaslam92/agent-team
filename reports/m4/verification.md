# M4 独立验收、返工与交付验证报告

2026-12-17 · Asia/Shanghai · 日志中的 ISO 时间使用 UTC

**结论**　实施计划 40、41 和 A16–A20 在本地补丁交付范围内通过。工作区与独立干净目录各跑通 341 项测试。真实 Codex 两次从需求生成两个仓库的补丁、独立验收并交付，两次补丁逐字节一致。首轮失败与局部返工使用离线适配器注入。Claude Code 真实验收按要求保留，M2 双引擎验收仍未关闭。GitHub 仅模拟 PR 事实，没有对外发布或部署。

## 实测结果

环境为 macOS arm64、Node 24.22.3、pnpm 11.7.0、SQLite 3.54.1、Git 2.39.5、TypeScript 6.0.3、Vitest 4.1.8。上游 Core 基线 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` 的 18 项哈希和导入边界通过。

| 验证 | 结果 | 记录 |
| --- | --- | --- |
| 工作区 pnpm check | 10 个文件，341/341 通过，Vitest 26.62 秒 | [全量日志](check.log) |
| 独立目录离线安装与 pnpm check | 排除 dist 和 node_modules 后复制源码，冻结锁文件，下载 0 个包。341/341 通过，Vitest 36.33 秒 | [干净环境日志](clean-check.log) |
| M4 与存储专项 | 13 个交付用例和 8 个存储用例，21/21 通过，已计入全量 | [断言、事件、指纹与状态](matrix.log) |
| 兼容回归与 CLI | M0、M1 演示，M2 系统隔离探针，M3 团队演示，含 M3 重启用例的 M4 CLI 和 M4 离线演示全部退出 0 | [独立宿主记录](clean-check.log) |
| 归档后复核 | 三个包的文件摘要、受验对象摘要、补丁摘要均一致，复跑最终验证器各 4 项通过 | [重放记录](replay.log) |

## 退出条件与故障注入

| 编号 | 核验结果 |
| --- | --- |
| A16 | 拒绝实现者运行 ID、自报证据、缺失结果、错误指纹与过期对象。必验规则缺失返回 MISSING_CHECK 和规则名。调整规则、修改候选文件、推进源分支提交、暂停后追问和换版均阻止旧证据交付。已交付文件被改动时显示 BUNDLE_CHANGED，保留历史结果。 |
| A17 | Web 读取缓存导致 refresh 和 consistency 失败。复用另外 4 个节点，只重跑 client-web 和 integration。复验通过后可人工交付，显式开启自动交付也只写一份回执。补丁和失败不变时返工 1 次即转人工，持续变化但仍失败时返工 2 次后停止，累计 3 份失败证据。重启未增加运行。 |
| A18 | 提前 merged 只记录 MERGED_UNVERIFIED。重复事件去重，冲突与过期修订被拒绝。混合关闭、重开、head 不匹配不会使工单完成。独立 CLI 核对模拟 head 后仍须交付并核对本地回执。 |
| A19 | 子进程在目录发布后、写入 SQLite 回执前收到 SIGKILL。重启后原补丁 inode 不变，仅有一个目录和一条回执。另一轮篡改补丁后停在 unknown，禁止重发，恢复原字节再 reconcile 才确认。 |
| A20 | 停机复制整个状态目录，恢复后删除 team_state 投影，依靠团队事件重建。团队状态、运行、事件、outbox 和验收记录摘要均与备份前一致。验证 schema 2、3、4 升级至 5；版本 6 拒绝打开，文件字节未变。 |

[交付测试源码](../../apps/host/tests/delivery.spec.ts) · [崩溃注入点](../../apps/host/tests/crash-publish.mjs) · [迁移与回退测试](../../packages/storage/tests/store.spec.ts)

## 两仓库交付证据

样例 recall-v1 使用两个独立临时 Git 仓库，原始文件分别为 A 和 B。目标是在消息撤回后，两端离线恢复均采用服务端状态。[规则快照](../../examples/m4/acceptance.json) 覆盖结构、API 权威来源、Web 刷新和跨仓库一致性。每个仓库只修改 same.txt。真实引擎经 macOS 系统沙箱运行，Gateway 只接收结构化文件提案。宿主在独立工作树生成补丁，最终版本还在临时 Git 索引中从基线应用并比对受验字节。独立验证进程只接收副本和规则，没有仓库写权。每次演示都额外在临时原仓库运行 git apply --check、应用、检查业务字段、反向应用并确认工作树干净。

| 运行 | 节点和验收 | 可检查产物 |
| --- | --- | --- |
| [离线返工](offline.log) | 6 个初始节点加 2 个重跑节点。验证退出码 1 → 0，最终 completed | [失败与复验明细](offline-bundle/report.json) · [回执](offline-bundle/receipt.json) |
| [Codex 首轮](codex.log) | 6 个节点成功，首次验收通过。适配器记录输入 82,258、输出 631 tokens | [报告](codex-bundle/report.json) · [回执](codex-bundle/receipt.json) |
| [Codex 复跑](codex-repeat.log) | codex-cli 0.160.1，6 个节点成功，首次验收通过。输入 82,337、输出 689 tokens | [报告](codex-repeat-bundle/report.json) · [回执](codex-repeat-bundle/receipt.json) · [API 补丁](codex-repeat-bundle/api.patch) · [Web 补丁](codex-repeat-bundle/web.patch) |

两次真实任务有独立的工单、运行和交付键。API 补丁 SHA-256 均为 `8b4c1e3458d4cc62f56673597f3bbc85d3a32b7816fc9dd9fc07ab2ed5315e48`，Web 均为 `4e9042f9094fc027b2d573613a159e4a036f99d596c951e9ed0d04d6fe5a9ae1`。没有生成远端提交。每份回执绑定该次验收指纹和包内文件摘要。

## 复现与边界

```sh
pnpm install --offline --frozen-lockfile
pnpm check
M4_EVIDENCE=1 pnpm exec vitest run apps/host/tests/delivery.spec.ts packages/storage/tests/store.spec.ts --reporter=verbose
pnpm demo:m4
pnpm cli:m4
(cd reports/m4/codex-repeat-bundle && node --permission -e "$(cat verify.cjs)" < input.json)
```

离线安装需要本地缓存。真实复跑另用 `pnpm live:m4`，需要 macOS 沙箱和已登录的固定版 Codex，会消耗额度。Claude 配置的隔离探针只使用合成数据。没有执行 Claude 真实会话。

自动交付默认关闭。验收支持团队写入流程中每仓一个已授权文本文件的全文或 JSON 规则，未覆盖任意项目测试脚本、完整消息产品行为、真实 PR 回执或远程部署。备份演练限停机一致性快照。配置、对账、人工升级、回退和恢复步骤见 [M4 运行手册](../../docs/M4_operations.md)。
