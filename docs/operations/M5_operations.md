# M5 测试环境部署与恢复

M5 在 [M4 本地交付](M4_operations.md)之后由宿主所有者显式调用。工单的 completed 只表示原交付完成，远程结果单独记录在 status.remote。没有 remote_targets 或建单未指定目标时，不能追加远程操作。auto_delivery 不触发远程写入。

## 在本机复现

使用仓库指定的 Node.js、pnpm，另需 Python 3、POSIX 文件锁、可监听的本机回环端口。完整演练还使用 /usr/bin/ssh 和 Unix 套接字。ssh2 只用于临时测试端，单独锁定在 examples/m5 中，不进入宿主运行依赖。

```sh
pnpm install --frozen-lockfile
pnpm check
npm ci --prefix examples/m5 --ignore-scripts --no-audit --no-fund
pnpm demo:m5
```

[演练程序](../../apps/host/remote-demo.mjs)创建临时仓库、密钥和仅监听 127.0.0.1 的 SSH 与 HTTP 服务，使用独立宿主和 CLI。它主动终止自己启动的宿主，重启后确认原部署，再回滚并清理临时目录。没有安装系统服务，也不读取个人 SSH 配置或模型登录态。

## 授权测试目标

1. 先按 M4 手册停机备份。M5 宿主将 schema 2–5 事务升级至 6。当前 [M6 宿主](M6_operations.md)升级至 7。回退应用时恢复整套旧备份，同时单独核查备份之后的远端变更。禁止仅降低 user_version。
2. 在全局配置根节点添加数组 remote_targets，参考 [target.json](../../examples/m5/target.json) 的单个目标对象。project、repo、file 必须对应项目、仓库和授权文件。只支持 test、一个目标一个受限账户、每张工单一个目标。示例域名不可用，部署前由责任人确认实际机器和测试数据边界，配置标签本身不能证明机器用途。
3. 全局和项目 permissions.allow 都加入所需能力。remote.read 为前提，写入另需 remote.transfer、remote.deploy 或 remote.rollback。任一 deny 生效。operations 再限制目标可做的操作。任务级 permissions 可进一步收窄。建单冻结授权，后续提权不会使旧工单增加能力。只有私有宿主套接字的操作者可调用，Worker 无远端工具、原始 shell 或凭据。
4. 在私有状态目录的 credentials/ 下放置专用密钥和独立的已核验 known_hosts，例如 api-test.key 和 api-test.hosts，均属宿主用户，权限 0600，无链接。文件名前缀取 credential_ref。非默认端口使用 `[主机]:端口` 格式。通过可信渠道核实主机公钥。宿主使用非交互公钥认证，禁用代理、转发与自动接受主机密钥。
5. 目标端使用专用非特权账户、独占目录和预先审核的 [m5_target.py](../../scripts/m5_target.py)。SSH 公钥只允许固定命令，例如 `restrict,command="/usr/bin/python3 -I /opt/approved/m5_target.py serve /srv/m5-api"`，路径按目标实际环境替换。脚本由管理员维护。禁止交互登录和其他写入途径。客户端只发送固定命令 auto-dev-m5 和结构化标准输入。无需常驻 Agent。

目标根目录由专用账户持有，权限 0700，位于支持 flock 和原子替换的本机文件系统。首次在空目录用该账户执行 `python3 -I /opt/approved/m5_target.py init /srv/m5-api < approved-baseline.txt`，初始数据须经批准。放入如下 target.json。这里 port 是目标本机的服务 HTTP 端口，宿主配置中的 port 是 SSH 端口。

```json
{
  "id": "api-test",
  "project": "A",
  "environment": "test",
  "port": 8080,
  "operations": ["probe", "service_status", "logs", "health", "verify", "transfer", "deploy", "rollback"]
}
```

本驱动部署一个不超过 64 KiB 的受验 UTF-8 数据文件。服务读取 state.json 的 current，再只读加载 releases/ 下同名内容，按版本变化重新加载。服务须在 127.0.0.1 上提供 /health 和 /verify，返回 HTTP 200 与 `{"ok":true,"digest":"实际生效字节的 SHA-256"}`。前者检查服务与依赖，后者运行服务自己的非破坏性业务断言。每次请求超时 1 秒，不跟随重定向。接口必须依据实际运行状态报告摘要，不能照抄目标指针。参考 [测试服务](../../apps/host/tests/remote-fixture.mts)。现有脚本不执行构建、重启、数据库迁移、生产发布或交易。

## 操作顺序

在按 [README](../../README.md) 启动的宿主上，用 M4 团队写任务建单时加 `--target api-test`，例如下列命令。项目需已为相应文件配置验收规则。示例使用离线适配器，真实目标须事先核实文件内容与权限。

```sh
pnpm agentctl submit --project A --workflow direct --repos api --file same.txt --write --target api-test --request-id m5-new "更新测试配置"
```

按 M4 流程 verify、deliver。确认 acceptance.phase 为 delivered、integrity 为 confirmed、没有 warning。令 TICKET 为工单 ID，SUBJECT 为 acceptance.receipt.subjectDigest。以下每行都须单独执行。每个远程命令返回 executionId 后，通过 `pnpm agentctl status "$TICKET"` 在 remote 中按该 ID 查结果。等待 succeeded 再继续。重发相同命令复用原请求 ID，新操作另用新 ID。

```sh
pnpm agentctl remote "$TICKET" probe --target api-test --request-id m5-probe
pnpm agentctl remote "$TICKET" transfer --target api-test --subject "$SUBJECT" --request-id m5-transfer
```

检查 probe 的 result.healthy 和 result.verified，并将 result.revision 存作 PREVIOUS。transfer 复核受验包、上传并下载相同制品核对 SHA-256。deploy 要求同工单同目标已有该制品的成功传输。目标端再次校验字节、当前修订和旧版两个探针，随后原子切换版本和回执，再检查新版两个探针。保存本次 deploy 的 executionId 为 DEPLOYMENT。

```sh
pnpm agentctl remote "$TICKET" deploy --target api-test --subject "$SUBJECT" --previous "$PREVIOUS" --request-id m5-deploy
pnpm agentctl remote "$TICKET" service_status --target api-test --request-id m5-status
pnpm agentctl remote "$TICKET" health --target api-test --request-id m5-health
pnpm agentctl remote "$TICKET" verify --target api-test --request-id m5-verify
pnpm agentctl remote "$TICKET" logs --target api-test --request-id m5-logs
```

核对 result.current 与制品 artifact 一致，revision 等于部署 executionId。current 为内容摘要，revision 为防止版本往返后重复切换的修订标识。logs 仅返回最近 20 次写请求的动作名，具体成功或失败见 events 和 export。远程原始输出、探针响应体与密钥不入账。

## 异常与回滚

| 观测 | 处理 |
| --- | --- |
| REMOTE_DENIED、BINDING_CHANGED、NOT_APPROVED、BUNDLE_CHANGED | 核查全局、项目、任务和目标授权及验收包。新配置与旧工单不匹配时重新建单。禁止绕过验收或改写历史回执。 |
| TARGET_LOCKED、running | 通过 doctor.remote 核对占用者。超时由宿主终止本地 SSH。必要时执行 `pnpm agentctl remote-stop "$TICKET" "$EXECUTION" --request-id m5-stop`，这不能证明远端已停止。 |
| unknown | 同目标保持互斥，不自动重发。保留两端目录和账本，核对授权、主机身份、连接和服务，再执行 `pnpm agentctl reconcile --request-id m5-check`。它会对所有仍有授权的未知操作发起对账，以后续状态为准。断网、撤权、证据不符都保留锁。 |
| NOT_APPLIED | 目标持有独占锁时没有原回执，已登记该键失效，迟到请求无法生效。检查原因，重新探测后才可用新请求 ID 发起新操作。 |
| REMOTE_REJECTED | 目标已明确拒绝本次变更。核查当前修订、旧版健康、制品摘要和回滚来源。 |
| UNHEALTHY、VERIFY_FAILED | 检查 result.applied。若为 true，版本已切换，按下方步骤人工回滚。回滚自身失败时停止后续操作，保留现场并交由环境负责人处理。 |

暂停可阻止新上传和部署，仍允许核查、对账和有权限的显式回滚。回滚只接受同一工单、同一目标已生效的部署 ID，目标必须仍处于该次部署，恢复其前一版并重新核对摘要、健康与业务结果。禁止传入任意版本或脚本。

```sh
pnpm agentctl remote "$TICKET" rollback --target api-test --deployment "$DEPLOYMENT" --request-id m5-rollback
pnpm agentctl status "$TICKET"
pnpm agentctl events "$TICKET"
```

确认回滚 result.current 等于部署 result.before，healthy 和 verified 均为 true。若历史或实际版本无法证明一致，继续隔离目标，核对两端备份、历史和实际服务。不得删除账本、改目标名绕过锁或直接重发。目标历史与旧制品保留在测试目录，本版本不自动清理。
