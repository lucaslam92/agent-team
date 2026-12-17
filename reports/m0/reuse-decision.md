# M0 验证报告与 Core 复用决定

2026-12-16 · [实施计划](../../docs/SuperAgent_Implementation_Plan_v0.1.md) · [能力矩阵](engine-capabilities.md) · [干净目录检查](clean-check.log) · [逐项测试记录](vitest.log)

**决定采用原版 Core，继续 M1。** 工作包 00–02 和 A01–A04 通过。03 已完成本机能力探测，Codex 的结构化输出、续接与本地中断已验证，Claude Code 当前未登录，真实调用待验证。M1 可独立推进。此结论限于单写者测试宿主和可对账的模拟执行器。

## 1. 核心问题的实验答案

在全新目录中，仅复制工作区源码、配置、脚本和锁文件，排除已有的 node_modules 与 dist，清空 NODE_PATH，限制 PATH 使 DSH 不可见。使用已填充的 pnpm 缓存离线安装，没有运行 DSH 服务、访问 GitHub 或调用外部模型。独立工程的构建、类型检查、测试及本地演示均成功。上游全量检查、真实引擎探测在另外的目录单独进行。

运行 `pnpm demo:m0` 后，同一条请求提交 10 次只产生一个 Ticket。SQLite 关闭时 Assignment 为 pending，重新打开后调度为 running，追加消息被投递、确认已读，模拟验收后任务进入 completed。真实 SIGKILL 恢复由单独的故障测试覆盖。

```text
submitted=10 tickets=1 assignment=pending
reopened assignment=running
effects=send,start,deliver,stop outcome=completed
```

| 工作包 | 已交付 | 结果 |
|---|---|---|
| 00 | [独立 Core](../../packages/core)、[SHA-256 清单](../../packages/core/upstream.json)、[校验脚本](../../scripts/verify-core.mjs) | 15 个源码文件、2 个测试文件、MIT 许可证与 Git 对象逐项一致，零源码补丁 |
| 01 | [宿主](../../apps/m0/src/host.ts)、[模拟端口](../../apps/m0/src/ports.ts)、[保护与复现用例](../../apps/m0/tests/host.spec.ts) | 内存和 SQLite 均通过接单、追问、已读、停止、重试、去重、迟到结果与 PR 保护 |
| 02 | [存储](../../packages/storage/src/index.ts)、[崩溃测试](../../apps/m0/tests/crash.spec.ts) | SAVEPOINT 嵌套事务、同事务待执行操作和回执，6 个真实进程中断点通过 |
| 03 | [探测记录](engine-probe.json)与[能力矩阵](engine-capabilities.md) | 建议先实现 Codex。Claude Code 登录及两种引擎可用范围仍需核验 |

## 2. 来源、依赖与基线

上游为 `deepseek-ai/dsh-superagent-prototype` 的 `8c32a9dc5d72c033816c6a8110b37f40cf94fba4`。使用 git archive 从本机固定提交导入，再以 git show 逐项比对 Git 对象和清单。上游工作树未修改。保留[原许可证](../../packages/core/LICENSE)。后续升级需要同时审阅快照差异、许可证、哈希和行为测试。

运行环境为 macOS arm64、Node 24.22.3、内置 SQLite 3.54.1、pnpm 11.7.0、TypeScript 6.0.3、Vitest 4.1.8、@types/node 24.10.1、Git 2.54.0。独立工作区仅有三个直接开发依赖。Core 生产代码唯一外部导入为 Node 内置 node:crypto，Storage 只依赖 Core 和 Node 内置模块。工作区锁文件中没有 DSH 与 Cordis 包。

| 检查范围 | 结果 | 证据 |
|---|---|---|
| 独立工程 | 6 个测试文件，284 次测试全部通过，构建与类型检查成功 | [干净目录日志](clean-check.log) |
| 上游固定快照 | 59 个文件，1,197 项通过，完整 typecheck、test、build 成功 | [上游复跑日志](upstream-check.log) |
| 本地 CLI | Codex 合成标记探测成功，Claude Code 仅确认版本与登录状态 | [探测输出](engine-probe.json) |

上游首次全量检查为 1,196 项通过、1 项失败。[首次日志](upstream-localized-failure.log)定位到 `tests/environment.spec.ts:93`，测试期待英文 Git 身份错误，系统返回中文。复跑只在临时 PATH 首位放置设置 LC_ALL、LANG、LANGUAGE 为 C 后调用原 Git 的脚本。未修改全局语言、Git 身份、上游代码或测试断言。该用例位于上游环境层，独立 Core 无此依赖。

### 284 次测试的构成

| 文件 | 次数 | 验证内容 |
|---|---:|---|
| packages/core/tests/core-engine.spec.ts | 113 | 原始内存引擎行为 |
| packages/core/tests/stage.spec.ts | 31 | 原始阶段与重试资格 |
| packages/storage/tests/upstream-sqlite.spec.ts | 113 | 只在测试模块中替换仓库构造器，使用 SQLite 内存库重跑原始 Engine 用例 |
| packages/storage/tests/store.spec.ts | 5 | 内外层回滚、同步事务限制、未知 schema 拒绝 |
| apps/m0/tests/host.spec.ts | 16 | 内存和 SQLite 各 7 项保护测试，加两个直接调用原版 Engine 的行为复现 |
| apps/m0/tests/crash.spec.ts | 6 | 真实子进程、磁盘 SQLite、独立调用日志和重启对账 |

其中有 144 个上游原始用例，113 次跨后端复跑，27 个新增测试执行。上游 1,197 项单独统计，避免把重复执行的案例当成独立场景。

## 3. A01–A04 验收

| 编号 | 结果与断言 |
|---|---|
| A01 | 通过。全新工作区按冻结锁文件离线安装、运行校验、构建和原测。独立包不访问相邻上游目录 |
| A02 | 通过。10 条同 ID 请求、重复评估结果，只有一条决定、一个 Ticket、一次外部启动和一次应答。相同 ID 修改内容被拒绝 |
| A03 | 通过。事务提交前没有外部调用，提交后恢复同一 Ticket。重启前后检查数据库之外的调用记录 |
| A04 | 通过。重试后旧运行的报告、已读和验收结果被记录为 stale，拒绝原因保留在 callback 表。新尝试保持原状态，当前身份才可继续 |

两个上游边界保留为可执行复现。原版 report 只收 ticketId，若转交旧 ready 会结束新尝试。原版 threadClosed 在最新报告为 progress 时也可能结束已绑定的 PR 任务。宿主在同一事务中核对当前 Ticket、Assignment、Run、输入版本和已读状态，另存 PR 外部事实。模拟 Worker 不能直接提交 ready 或 dropped，只有可信测试入口确认验收后才释放关闭事件。M0 仅演示一个模拟 PR 和一个逻辑 Run，真正的独立验收与多 PR 对账仍属后续工作。

## 4. 强制中断与对账证据

每个场景创建临时数据库并启动独立 Node 宿主进程。宿主在指定位置用 SIGKILL 终止。另一个进程把真实调用次数写入数据库外的 calls.jsonl，独立保存开始标记与结果。用相同目录启动全新进程对账，再重启确认结果不变。

| 中断位置 | 重启时观察与断言 |
|---|---|
| before-commit | 决策事务回滚，没有 Ticket 和外部调用。之前提交的评估操作仍在，重启后正常建单 |
| after-commit | Ticket 和启动意图已保存，尚无外部调用。重启后领取原操作 |
| after-claim | 已领取但模拟启动尚未发生。独立记录确认未执行，允许继续 |
| after-launch | 模拟进程已写启动标记后被终止，没有结果。连续两次恢复均返回 unknown，未再次启动。测试显式补入模拟回执后才继续 |
| before-result | 外部启动已有结果，宿主未应用回调。查询既有结果完成状态转换 |
| before-receipt | 外部应答已发送，宿主尚未记录。读取已有回执，不再发送 |

六种场景最终都只有一次 start 和一次 send，恢复到一个 running Assignment。这里的“已启动”表示得到模拟外部系统确认。真实供应商的副作用若无法查询，仍须保留 unknown，不承诺跨系统恰好一次执行。

## 5. 后续决策和限制

- **M1 建议维持 6–9 人日初估。** 保留 Core 原样和存储接口，优先补项目命名空间、授权前置、绑定冻结、目录锁与单实例宿主。当前采用全表扫描和单队列，unknown 会暂停后续调度。进入多项目阶段前改为按执行范围阻塞，并保证停止与核对操作可单独执行。
- **M2 暂按 8–12 人日估计。** 实施顺序为 Gateway、Codex、Claude Code、跨引擎接管。认证等待和供应商差异未计入。真实引擎的进程树取消、权限拒绝、成本、运行中消息消费和重启接管需要重新验证。
- **当前没有生产级隔离。** 测试身份固定，模拟验收只核对输入，不校验真实代码证据。不要将该宿主暴露到网络或用于无人值守仓库写入。此阶段不迁移上游数据库，不启用 GitHub 推送、自动合并和远程操作。
- **回退与复跑。** 所有阶段测试使用临时状态，不会转换用户工作区数据库。复跑按下列命令执行。若 hash 校验失败，应先比对固定 Git 对象，不要直接重算清单掩盖差异。schema 版本过新时拒绝打开写入。

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm demo:m0
pnpm exec vitest run apps/m0/tests/crash.spec.ts --reporter=verbose
pnpm probe
```

首次安装需要依赖来源，缓存已经存在时可加 `--offline`。真实 CLI 调用独立于上面的测试命令，参见[能力矩阵](engine-capabilities.md)。
