# M6 项目知识与历史经验手册

M6 帮助新任务定位已授权的源码、文档和以往通过独立验收的检查项。每个命中都能回到原版本。检索默认关闭，不影响现有工单和个人任务。知识命中不会放宽写入范围、改变验收标准、自动交付或触发部署。

## 快速复现

```sh
pnpm install --frozen-lockfile
pnpm demo:m6
```

[演练](../apps/host/knowledge-demo.mjs)在两个临时 Git 仓库中创建同名来源，使用独立宿主和 CLI。首单检索指南并交付。宿主强制重启后，新单同时命中指南和一条交付经验。随后提交新版指南，检查旧知识失效、重新索引和退役。需要本机 Unix 套接字，无需模型账户或远程服务器。

## 升级与授权

1. 按 [M4 备份手册](M4_operations.md)停机备份完整状态目录和配置。宿主事务升级 SQLite schema 2–6 至 7，新增知识条目和退役记录，保留旧回执与 M5 的未知目标锁。更高版本拒绝打开。回退时恢复成套旧备份，核实备份后发生的外部操作。
2. 在全局和目标项目的 permissions.allow 中加入 `knowledge.read`，保留 `repo.read`。索引、退役及交付经验写入另需两层均允许 `knowledge.write`。deny 优先。通过宿主协议显式提交 permissions 时，还必须在任务层包含相关能力。读写权限在建单时冻结，执行和查询时复核。撤权可能停止未结束的已授权任务。
3. 在项目 repositories 中保留稳定的 id、source_ref、绝对路径、default_branch 和 read_files。只授权可交给所用引擎的文件。不要索引密钥、令牌或敏感数据，验收规则的 requirement 和 hint 也可能进入后续任务。真实引擎会收到相关摘录。状态目录、任务产物、历史报告都按私有源码管理。
4. 按 [README](../README.md) 启动宿主。以下假定项目 A 已登记仓库 app，guide.txt 和 same.txt 均在 read_files，启用团队执行。项目名、仓库和路径按实际配置替换。每个新操作使用新 request-id，重发原命令才复用 ID。

## 建索引与查询

```sh
pnpm agentctl knowledge-index --project A --repo app --file guide.txt --request-id idx-1
pnpm agentctl knowledge-list --project A --repo app
pnpm agentctl knowledge-search --project A --repo app "离线重连 刷新缓存 RECALL_TOKEN"
```

索引从指定默认分支的 Git 提交读取单个普通 UTF-8 文件，最大 64 KiB。不读取未提交改动，不跟随符号链接，不接受调用方传入的正文、提交或摘要。相同来源版本重复建索引返回相同 entryId。知识表保存来源元数据和词项哈希，不另存完整源码。哈希不提供保密保证。

查询先按项目与仓库筛选，再用词项匹配，并从对应提交重新读取候选文件校验 blob 与 SHA-256。英文、数字和下划线组成标识符，忽略大小写，最长 80 字符。连续汉字按相邻双字匹配。每次查询最多取 64 个不同词项，每条记录仅返回匹配词项数最多的片段。长行按 400 个 UTF-16 单元切片，步长 320。按 score 降序、entryId 升序返回前 5 条。单个汉字和无关词可能没有命中。

hits 中的 commit、file、branch、blob 和从 1 起算的 line、column 用于定位原文。excerptDigest 是摘录 SHA-256，contentDigest 是源文件或经验原文 SHA-256。可在对应仓库用 `git show "$COMMIT:$FILE"` 复核。stale 统计词项匹配但来源复核未通过的条目，不含已退役项。完整状态使用 knowledge-list 查看。

## 任务命中与经验沉淀

```sh
pnpm agentctl submit --project A --repos app --workflow direct --knowledge --request-id read-1 "排查离线重连的缓存刷新"
pnpm agentctl status "$TICKET"
pnpm agentctl events "$TICKET"
pnpm agentctl export "$TICKET"
```

TICKET 取 submit 响应中的 ticketId。支持 direct、software 和 auto 工作流。只有绑定特定仓库的节点会直接检索。检索词来自当前节点目标及触发请求。未启用的任务、个人任务及无仓库的节点不直接注入条目。任务的仓库与文件范围受冻结配置和当前配置共同限制。

在 team.nodes[].attempt.manifest.knowledge 查 queryDigest、hits、stale。events 中的 knowledge.hit 或 knowledge.miss 通过 ref 指向 runId。export 中的 teamEvents 保留重规划之前的历史清单，可对照 runs[].manifest、inputDigest 和 projectionMatches。清单保留定位信息和摘要，实际摘录在独立的 untrustedReferences 中传入子进程，视为资料。命中只说明提供了上下文，不能证明模型采用了建议。

```sh
pnpm agentctl submit --project A --repos app --workflow direct --write --file same.txt --learn --request-id write-1 "更新离线重连的缓存刷新规则"
```

--learn 包含检索并要求团队写入权限和已配置的 M4 验收规则。按 [M4 流程](M4_operations.md)对该工单执行 verify 和 deliver。只有交付包核验成功并写入本地回执时才会按规则各记录一条 lesson。通过但尚未交付、失败、取消和结果未知均不产生经验。既有工单不会自动回填。

经验包含规则 ID、需求和检查建议摘要、来源工单、基线、补丁摘要、交付键、受验对象与验证指纹。曾经失败的同一规则额外关联首次失败指纹。可对照原工单 acceptance.history 核实。检查建议取自已授权规则，并不证明该建议是修复原因。多仓经验要求整组基线仍有效，任务检索还要求覆盖原交付全部仓库。独立验收仍须重新执行。

## 过期和退役

| 状态 | 操作 |
| --- | --- |
| current | 当前来源校验通过。源码结论仍以对应提交为准。 |
| HEAD_CHANGED | 默认分支或任务基线与历史提交不一致。核对新提交，使用新的请求 ID 执行 knowledge-index。经验需由新的有效交付生成。 |
| BINDING_CHANGED、SOURCE_UNAVAILABLE | 检查仓库身份、路径、来源引用、任务覆盖范围和 Git 可读性。不使用旧内容兜底。 |
| CRITERIA_CHANGED、EVIDENCE_CHANGED | 核查规则版本、交付包、验证记录及 PR 事实。缺少可信证据时保留历史，停止引用。 |
| INDEX_CHANGED | 来源摘要或条目标识冲突。隔离状态目录并核查一致性备份。 |
| retired | 已人工退役。保留原历史，不再命中。同一来源版本不能通过重复建索引恢复。 |

```sh
pnpm agentctl knowledge-retire --project A --repo app "$ENTRY_ID" --request-id retire-1
```

过期判断按版本和证据一致性进行，不设置固定天数。即使只改动同分支的其他文件，提交变化也会使旧条目失效。退役是停止后续引用，不能撤回已经发出的模型输入或删除历史证据。

## 主动任务推进

根据[总体架构第 9 节](SuperAgent_Architecture_Draft_v0.3.md)补充已有团队工单的推进流程。宿主默认只提供建议。通过 `pnpm demo:progress` 可在临时项目中演练自动验收、人工交付、重启和知识复用。无需模型账号。运行记录见[专项报告](../reports/m6/progress/verification.md)。

### 查看下一步

```sh
pnpm agentctl next --project A
```

列出该项目当前仍有权限的未结束团队工单。查询本身不启动验证、返工或交付。ticketId 为工单 ID，version 为当前计划版本，reason 说明等待或阻塞原因。autoVerify 表示工单具备自动验收授权。是否自动交付还取决于单独的开关。已结束工单的远程操作仍通过 doctor、status 和 events 查看。

| action | 建议 |
| --- | --- |
| wait | 等待计划、执行、输入处理或复验完成。PAUSED、TEAM_DISABLED 和 ENGINE_DISABLED 需要操作者确认后恢复。 |
| review | 只读任务或未配置验收规则的任务。查看 status 中的结果并人工复核。 |
| verify | 可按当前 version 发起独立验收。autoVerify 为 true 时由宿主轮询推进，避免重复手动提交。AUTO_VERIFY_DISABLED 表示自动权限已收回。 |
| deliver | 独立验收通过且复核有效。取返回的 version 和 subject，按 M4 命令人工交付。 |
| replan | 节点阻塞。查明失败原因，按当前版本显式重规划。 |
| inspect | 计划过期、规则漂移、补丁被修改、PR 事实冲突或返工达到上限。先查 status、events 和 export。 |
| reconcile | 存在不确定运行或发布。保留现场，按 M2、M4 手册核对。不要重新投递。 |

### 授权自动验收

全局及目标项目的 permissions.allow 都加入 `verification.auto`，两层均不能 deny。项目需有 M4 acceptance 和 required_checks。通过协议显式限制任务 permissions 时也必须包含此能力。只在确定要推进的团队写任务上指定 --auto-verify，例如以下使用两仓样例规则的请求。

```sh
pnpm agentctl submit --project A --workflow auto --repos api,web --write --file same.txt --auto-verify --request-id advance-1 "离线重连时以服务端状态为准"
pnpm agentctl next --project A
```

若还要沉淀经验，另行授权并指定 --learn。自动验收与知识开关相互独立。在真实引擎上，验收失败后按 M4 规则返工会产生新的模型调用。试运行时建议先使用 fake，保持 auto_delivery 为 false。

宿主每轮先处理在途结果和追加输入，再检查进入 review 的版本。首次自动验收以及返工后的自动复验写入 verification.automatic 事件，ref 为计划版本。acceptance.proactive 标记该验收链由宿主自动发起。已记录结果的版本不会因重启或重复轮询再次自动验收。验收前置检查失败时查看 acceptance.error，处理后可以显式 verify 或重规划。旧版候选和历史验收不能替代新版检查。

仅当建单时允许 auto_delivery 且自动验收、发布前仍满足相应开关与授权，才会自动发布本地交付包。后开 auto_delivery 不会扩大已绑定自动验收工单的自动发布范围。人工 verify 继续沿用 M4 的现行开关语义。主动推进不发起远程操作。

### 暂停和回退

暂停宿主可停止新派发与自动验收。撤销 verification.auto 可阻止后续自动验收和未开始的自动发布，工单可继续人工操作。已经发起的执行、返工和已发布的包不会被撤销。需要停止整个任务时使用 cancel 并核对清理结果。恢复授权后尚未验收的版本可再次由后台推进。旧工单没有自动授权时不会自动升级。此扩展沿用 schema 7。回退旧应用前从配置中移除新增能力，并按备份流程恢复兼容状态。
