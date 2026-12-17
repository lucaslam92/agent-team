# M4 本地交付与恢复手册

## 启用与验收

沿用 [README 的启动方式](../../README.md#运行自己的宿主)。先用 `pnpm demo:m4` 在两个临时仓库跑完整流程。独立宿主与 CLI 用 `pnpm cli:m4`。仅 `pnpm live:m4` 需要已登录的 Codex 和系统沙箱，调用模型会消耗额度。实例均使用合成数据并清理临时目录。指定一个尚不存在的 `M4_SAMPLE` 目录可保留演示包。

1. 打开全局 `team_enabled` 和 `engine_enabled`，保持 `auto_delivery: false`。在项目中把 [acceptance.json](../../examples/m4/acceptance.json) 整个对象放到 `acceptance`，将项目的 `required_checks` 设为 `["authority","refresh","consistency"]`。演示使用 api、web 两仓和同一相对路径 same.txt。替换实际规则与授权文件后再提交。真实执行还需按 M2 手册配置引擎和写权限。
2. 通过 `--workflow auto --repos api,web --write --file same.txt` 提交团队任务。每个仓库恰有一个写者。项目规则在绑定时冻结，每个参与仓库至少要有一条 equals 规则。每条规则均必验，额外的必验 ID 必须存在于规则表中。structure 为宿主保留项。个人任务、只读任务和未配置规则的旧工单不会被自动升级为可交付。
3. `path: []` 比对整个 UTF-8 文件，包含末尾换行。非空数组沿 JSON 键逐级读取。equals 支持字符串、数值和布尔值，matchesRepo 使用对端文件相同路径的值。规则 repo 指定出错时要修改的一端，hint 是给该端的返工建议。规则不执行项目脚本或自定义命令。这个范围适合配置与契约检查，业务代码的完整测试仍须另行设计。
4. 从 status 读取 team.planVersion 和 team.phase。review 时触发独立验证。命令收件成功仅表示请求已受理，结果以 status 为准。提交相同请求时复用原 request-id，新操作更换 ID。

```sh
pnpm agentctl verify "$TICKET" --expected-version "$VERSION" --request-id verify-1
pnpm agentctl status "$TICKET"
pnpm agentctl export "$TICKET"
```

以 `acceptance.history` 查看每次实际运行的规则、命令摘要、退出码、失败项及指纹。M3 的节点检查记录保留产出时的 pending 快照。M4 的通过结论只适用于整个受验版本。自动返工后重新读取 `acceptance.version` 和 `acceptance.subjectDigest`，仅当 phase 为 passed 且没有 warning 时交付。

```sh
pnpm agentctl deliver "$TICKET" --expected-version "$VERSION" --subject "$SUBJECT" --request-id deliver-1
pnpm agentctl status "$TICKET"
pnpm agentctl events "$TICKET"
```

显式开启全局 auto_delivery 后，verify 和其自动复验通过可直接排队交付。关闭开关可阻止尚未开始的自动发布。对已发起的发布仍须核对回执。默认保持人工交付，单独进入 review 不发起验收或交付。M6 可另行授权 [--auto-verify](M6_operations.md#主动任务推进) 自动发起验收。

## 核查交付

状态目录下 `deliveries/<acceptance.receipt.key>/` 含每仓补丁、report.json、verify.cjs、input.json 和 receipt.json。补丁基于冻结的默认分支提交，工作树保持 detached，未创建新提交，head 等于 base，变更由 patchDigest 标识。交付不会推送、开 PR、部署或修改原仓库。包中包含原始文件片段、完整候选和用户规则，按私有源码管理。

核对 status 显示 delivered、integrity 为 confirmed、ended.outcome 为 completed，并用数据库回执 artifacts 核对文件 SHA-256。只在受信且核验过的包中执行报告的 reproduce 命令。它复跑最终规则，历史失败的运行标识与退出码在 tests 中。未声明的业务行为不计入 coverage。

在干净的目标仓库先核对 HEAD 与报告对应 base 相同，执行 `git apply --check "$PATCH"` 后按需 `git apply "$PATCH"`。未应用的补丁可直接弃用。已应用的补丁先 `git apply --reverse --check "$PATCH"`，确认无冲突后再 `git apply --reverse "$PATCH"`。保留原交付目录作为凭据。

## 诊断与人工处理

先检查 `pnpm agentctl doctor` 中的 delivery、pending 和 unresolved，再用 status、events 和 export 查看对应工单与运行详情。

| 信号 | 处理 |
| --- | --- |
| MISSING_CHECK、NO_CRITERIA、CRITERIA_CHANGED | 核查错误中的规则或仓库、绑定快照和当前配置。规则确需变化时新建工单，不沿用旧证据。 |
| HEAD_CHANGED、CANDIDATE_CHANGED、PATCH_SCOPE、STALE_PLAN | 停止交付。对照冻结基线与候选文件。基线变化时重新提交，计划变化时对新版重新验收。 |
| reworking、manual | 只重跑失败规则指向的写者及其依赖下游。每单 maxRework 为 0–2，另受 M3 总预算约束。同样的补丁和失败组合提前停止。检查 failed 或 blocked 原因，人工修复依赖后使用 replan 指定节点，再显式 verify。人工重规划不会重置自动返工计数。 |
| MERGED_UNVERIFIED、PR_MANUAL、PR_HEAD_MISMATCH、PR_INCOMPLETE | 仅模拟外部事实。先人工核实所有仓库、PR 和最新修订，再录入真实对应的模拟结果。禁止通过伪造合并事件清除告警。 |
| publishing、unknown、RECONCILIATION_REQUIRED | 暂停派发，保留数据库、工作树、临时发布目录和原键目录。对照原交付键、manifest 与文件集核查。只能从可信备份恢复完全相同的内容。恢复运行后用 reconcile 复核，宿主不会重发不确定的发布。若缺失或无法证明一致，继续人工对账，禁止删除账本或重新投递。 |
| BUNDLE_CHANGED | 已完成工单的现存文件与历史回执不符。保留异常现场，隔离受损包并从可信备份恢复。已完成事实不会撤销或自动补发。 |

模拟命令示例为 `pnpm agentctl pr-fact "$TICKET" --repo api --pr 1 --revision 1 --head "$PATCH_DIGEST" --outcome merged --request-id pr-1`。同一仓库和 PR 以递增 revision 表达 open、merged 或 closed，重新打开也用 open。模拟匹配使用补丁 SHA-256，普通提交 SHA 可以记录但无法证明补丁匹配。若录入了模拟 PR，所有仓库均须有匹配且已合并的事实才允许本地交付。真实 GitHub 渠道尚未接入。

## 一致性备份和恢复

1. 先关闭接单与自动交付，确认没有在途模型进程、待发送操作和未对账发布，再执行 `pnpm agentctl pause --request-id backup-pause`。确认 paused 后用 Ctrl+C 停止唯一宿主。保留工单 export、回执和应用版本清单。
2. 把整个状态目录和项目配置复制到受限备份目录，保留权限、符号链接及可能存在的 SQLite WAL 文件，不跟随符号链接。macOS 可用 `umask 077` 后执行 `cp -a "$STATE" "$BACKUP/state"` 与 `cp -p "$CONFIG" "$BACKUP/projects.json"`，BACKUP 必须是新建的私有目录并位于状态目录之外。不要把备份写入源码仓库。
3. 恢复前停机，把现有目录整体移到隔离位置，恢复到原绝对路径，保持同一用户和原仓库身份。避免在旧状态上合并复制。先用对应版本打开，保持暂停，检查 doctor、export 的 projectionMatches、事件序号、运行 ID、outbox 与交付键。启动时从不可变团队事件重建任务投影，验收和交付使用同一份 SQLite 备份中的账本。
4. 比对备份时间点之后可能已经发生的操作。存在不确定结果时维持暂停，先核实实际交付和外部进程。确认一致后执行 `pnpm agentctl resume --request-id restore-resume` 和 `pnpm agentctl reconcile --request-id restore-check`，最后恢复接单。演练覆盖停机一致性快照，不能保证任意过期快照自动识别之后的外部效果。
5. M4 宿主将 schema 2、3、4 事务升级至 5。M5 版本升级至 6，当前 M6 版本升级至 7，详见 [M6 运行手册](M6_operations.md)。更高版本拒绝打开。回退应用时恢复升级前成套备份，禁止手改 user_version 或仅回退 SQLite 文件。
