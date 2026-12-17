# Super Agent 环境配置与远程操作专项设计 V0.2

日期：2026-12-14｜状态：设计提案，未实测｜关联：总体架构 V0.3

本专项定义远程执行边界。当前 M5 用法见 [M5 手册](../operations/M5_operations.md)，方案 A 默认关闭远程操作。

## 1. 目标与范围
集中开发、分布部署、远程操作工具化。所有 Agent 在同一台开发主机运行，不建设分布式计算平台。后端、Android、iOS、Web 共用本地工具链；远端机器只承载服务或测试依赖，不要求安装 AI 或 Runner。远程操作为可选扩展，核心任务执行不依赖其存在。

## 2. 架构与职责
```mermaid
flowchart TD
 W[Worker 项目助理] --> T[Dynamic Team Runtime]
 T --> L[Local Execution / Agent Providers]
 P[Project Registry] --> L
 P --> O[Remote Operations Toolkit]
 L --> O
 O --> A[API / Web / Worker 服务]
 O --> B[数据库与测试服务]
```
| 模块 | 职责 |
|---|---|
| Environment Config | 本地工具链、逻辑环境、组件绑定、服务器引用 |
| Local Execution | 工作目录、进程、并发限制、日志与产物 |
| Server Directory | 已注册连接入口、凭证引用、允许访问的项目 |
| Remote Operations Toolkit | 授权后的连接、传输、部署、状态、日志、健康检查、验证 |
| Governance | 执行授权、凭据隔离、审批、审计、互斥 |

无需独立节点调度器、环境匹配引擎或分布式运行时。部署操作优先复用已有脚本、CI/CD、容器工具。

## 3. 配置模型
全局配置登记服务器，项目配置绑定环境及服务，任务只选择已授权目标。配置版本随 Ticket 固定，权限取全局、项目、任务、角色和目标的交集，配置不得自行扩大授权。所有示例均为占位，不是实际服务器信息。

```yaml
servers:
  api-test:
    transport: ssh
    host: api.example.invalid
    credential_ref: secrets/api-test
  web-test:
    transport: ssh
    host: web.example.invalid
    credential_ref: secrets/web-test
```

```yaml
project: example-app
repositories:
  backend: /path/to/backend
  android: /path/to/android
  ios: /path/to/ios
  web: /path/to/web
local:
  required_tools: [git, docker, jdk, android_sdk, xcode, node]
environments:
  development:
    execution: local
  staging:
    services:
      api:
        server: api-test
        deploy_script: deploy/api.sh
        healthcheck: /health
        rollback_script: deploy/rollback-api.sh
      web:
        server: web-test
        deploy_script: deploy/web.sh
  production:
    enabled: false
    approval_required: true
```
实际配置需按组件记录工具版本、服务端点、授权路径、部署驱动、测试账号引用、健康探针和已验证回滚策略。iOS 需要具备 macOS/Xcode；缺失工具链时阻塞并报告，不自动安装。注册成功不意味着可达或已授权。

## 4. 本地执行与隔离
每个 Ticket 使用独立工作区和状态目录；并行修改同一仓库时使用独立 Git worktree 或明确串行写入。项目级依赖隔离采用现有虚拟环境、容器等工具。简单并发上限控制 CPU/内存竞争；端口、真机、模拟器及部署目标按需互斥。Runtime 单写者管理状态；命令执行具有超时、取消和进程清理。工作目录隔离不等同于安全沙箱，必要时使用 OS 权限或容器限制。

## 5. 远程工具契约（M5）
首选 SSH/SFTP 与已有 CI/CD API；对 Codex、Claude Code 通过适配的 CLI/Tool/MCP 暴露能力。AI 提出操作，执行层解析配置并检查授权，使用受限账户执行。优先参数化操作而非无限制 shell。

| 操作 | 最小行为 |
|---|---|
| probe | 检查连接、主机身份、服务及权限 |
| transfer | 受控目录上传/下载，校验摘要 |
| deploy | 调用批准的脚本或流水线，绑定不可变版本 |
| service_status / logs | 读取服务状态及脱敏日志 |
| health / verify | 检查接口、依赖及测试结果 |
| rollback | 仅执行已批准且可验证的回滚方案 |
| remote_exec | 仅限显式授权的操作范围；不默认开放任意命令 |

请求记录 project_id、ticket_id、task_id、attempt_id、target_id、操作、参数、授权引用、超时和幂等键。结果记录 execution_id、退出状态、日志引用、产物、开始/结束时间及实际目标。网络中断可能产生 unknown，先核对远端状态，不盲目重试。远程取消能力依赖具体适配器，不承诺 SSH 断开即终止进程。

## 6. 部署与验证闭环
项目助理按需生成开发、构建、制品生成、测试部署、健康检查、联调及交付任务。所有 Agent 本地运行，部署目标可以多台服务器。各客户端可基于已确认 API 契约并行开发，统一连接对应测试环境。产物记录 commit、版本、摘要及证据路径；跨机器受控传输。部署前检查目标与旧版本，获取目标互斥锁；部署后验证健康及业务功能。失败时由项目助理结合证据决定修复、阻塞或授权回滚，数据库不可逆变更另行审批。无独立验证证据不得标记交付完成。

## 7. 权限与安全
- 凭证仅保存引用，不进入 Prompt、任务文件或日志；执行层通过合法认证使用秘密。
- SSH 校验主机身份，采用受限账户、目录及操作策略；防止 Agent 通过直接网络、原始 shell 或读取密钥绕过限制。
- 测试部署须在项目明确授权范围内；系统安装、生产部署、删除数据、数据库迁移及真实交易默认拒绝或要求单独审批。
- 同一部署目标互斥；未知执行状态不得直接释放锁并启动第二次部署，须先核实旧操作已结束。
- AlphaForge 研究、数据库验证、paper 和实盘权限隔离；远程访问不自动授予交易权限。

## 8. 实施与验收
| 阶段 | 内容与验收 |
|---|---|
| M0 | 验证上游本地 Executor、工作目录和状态回调，不要求远程服务器 |
| M1 | 项目及本地环境配置、独立工作区、缺失工具检测、权限及日志 |
| M2–M4 | 本地多引擎与动态团队闭环；并行隔离、取消、恢复、独立验收 |
| M5 | 可选 SSH/部署工具；验证授权测试目标、部署互斥、摘要校验、健康检查、故障对账、回滚及未授权拒绝 |
| M6 | 项目知识与经验沉淀，不引入分布式基础设施 |

核心验收不依赖远程账号；M5 如无测试服务器或权限则标记未验证，不将模拟结果视为真实部署通过。

## 9. 延期与未决事项
延期：Node Agent、Remote Runner、节点注册心跳、动态机器选择、分布式资源租约、多节点 Agent Session。仅在单机明显不足或出现真实远程开发需求时重新评估。当前待确定本地主机及工具版本、实际服务器清单、现有 CI/CD、凭据存储、具体部署和回滚脚本；不预设存储或远程协议之外的基础设施。

本次为设计收敛，未安装工具、连接服务器或执行部署。