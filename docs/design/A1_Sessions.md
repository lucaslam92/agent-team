# A1 · 会话、输入与工具往返

[导航](../README.md) · [会话映射与原版工具清单](../Technical_Design.md#33-session-逐项映射) · 设计提案

## 适配契约

宿主管理逻辑会话和输入收件箱。适配器持有连接及引擎原生 ID。下表为拟议接口，首期使用隔离存储和测试处理器，A2 起接入正式宿主。相同契约分别验收两个引擎。

| 调用 | 要求与返回 |
|---|---|
| `health / capabilities / usage` | 返回版本、身份检查结果、可用工具通道、追加方式、恢复能力和用量。未验证的能力不能作为派发依据 |
| `create(grant, owner)` | 建独立会话，保存逻辑 ID、代次、原生 ID 和 [A0 许可](A0_Isolation.md)摘要 |
| `execute(session, inputIds)` | 空闲时领取有序输入，先保存启动意图。单会话只允许一个活跃主轮次 |
| `send(session, expectedTurn, inputId)` | 返回已受理、已在宿主排队、明确拒绝或结果未知。排队不算引擎已收到 |
| `stream / status` | 上报轮次、输入受理、工具请求、用量、错误和终态。保留原生引用，宿主追加本地事件序号 |
| `cancel(session, turn)` | 先撤执行权，再请求中断。终态与进程清理分开确认 |
| `resume(binding)` | 校验账号、信任范围和代次，核对原历史。无法确认则返回需对账，不自动新建空会话 |

**Codex**　按[官方协议](https://developers.openai.com/codex/app-server/)启动本地 stdio，每条连接执行一次 `initialize` 和 `initialized`。启用实验能力后在 `thread/start` 注册动态工具。读取循环独立于等待响应的调用，按消息类型区分客户端响应、服务端请求与通知。恢复时用 `thread/resume` 并分页核对 turns、items 和回执，重新验证旧工具。输入追加使用带 `expectedTurnId` 的 `turn/steer`。

**Claude Code**　独立适配器拟采用 [CLI 双向流](https://code.claude.com/docs/en/cli-reference)和 MCP。分别验证新建、同引擎恢复、输入确认、进程取消和回调身份。未证明能在当前轮追加时，只能声明排队或不支持。禁止把 Codex 的 thread ID 送入 Claude。两个引擎之间的交接见 [A4](A4_Recovery.md)。

## 从输入到确认

`queued → sending → accepted → consumed` 分别表示待发、已发待证、受理、处理确认。发送后失联进入 `unknown`。持久键为逻辑会话、代次和输入 ID。保留所属责任期、输入来源、摘要、顺序和目标轮次。

1. 轮次启动证据必须与当前连接、会话代次和唯一待启动记录相符。若工具先到，先尝试绑定可信轮次，无法唯一关联时拒绝业务动作并对账。
2. Router 在受理后调用 `candidateDelivered`。Worker 的首次任务卡单独确认 `assignmentStarted`。后续输入按实际受理集合调用 `inputsDelivered`。追加成功不等待第二个启动事件。
3. 模型显式确认输入或业务调用带回已处理 ID。宿主逐一验证当前责任期和已受理集合，在事务中确认 `inputsRead`。子任务结果另记消费状态。用户可见的 ack 不承担内部确认。
4. 当前轮已结束且明确未接收时，可将输入排到下一轮。超时只能先查历史与本地记录。客户端消息 ID 仅供关联。轮次结束调用 `turnEnded` 并释放名额，工单可继续等待。

## 业务工具桥

`dynamicTools` 和 MCP 共用同一组角色处理器。每会话只启用一条通道。动态工具的执行入口是服务端 `item/tool/call`，普通文本和 item 通知都不能触发动作。MCP 用专属进程和短期能力绑定定位调用者，不能可靠定位时拒绝写操作。

| 步骤 | 处理 |
|---|---|
| 识别 | 从受信连接取得会话、代次、责任期和轮次。记录调用 ID、工具名和规范化参数摘要。RPC id 仅用于返包 |
| 校验 | 按角色白名单和参数 Schema 解析，再核验来源、当前授权、输入版本和业务前置条件。根目录和执行身份不采信模型参数 |
| 提交 | 查调用回执和业务动作键。同号异参拒绝。已撤权时不能重放旧数据。首次成功将决定、回执和待办同事务提交，批量路由按独立候选提交 |
| 应答 | 原 RPC id 返回 `success` 和 `contentItems`。长任务只返回受理号。参数错误返回可修正字段，权限错误不泄漏其他域内容 |

例如 Worker 调用 `delegate` 仅需给出目标、角色、材料引用与所需证据。响应 `{"accepted":true,"delegationId":"D1","revision":1}` 表示宿主已记账。实际结果经 [A3](A3_Delegation.md) 重新投递。回包丢失按 [A4](A4_Recovery.md) 恢复。

## 验收

按[实施计划](../Implementation_Plan.md) S1～S5 分别记录随机标记、恢复、追加与取消、工具校验及旁路隔离。额外模拟回调早到、同号异参、响应丢失和跨轮新调用 ID。每次都核对收件箱、有效动作数和终态。换用 MCP 后整组重测，客户端主动调工具不能替代模型自主选择。
