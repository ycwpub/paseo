# Bash 群消息处理器的 Agent 参数验收

需求：Bash 处理器也能配置 Agent，供 AI 黑白名单判断使用。

实现：模型提供方、模型、权限级别、智能等级、助手/团队和自动归档为 AI/Bash 公共参数。
静态规则不创建 Agent；需要 AI 判断时先运行所选 Agent，通过后执行 Bash。
黑名单优先；判断不匹配遵循任务列表范围，判断失败可重试。
新能力通过 `larkGroupMessageProcessorBashAgent` 门控，旧宿主保留草稿并提示升级。

## 运行证据

通过服务端 50 项、表单 53 项、协议 82 项和相关 Chromium 4 项测试，共 189 项。
App、服务端、协议类型检查及本轮定向 lint 通过。

- 使用本机真实 Codex（0.169.0），真实 AgentManager、真实脚本进程与隔离任务存储。
  AI 白名单通过后脚本写入 `real-agent-approved`；命中 AI 黑名单后脚本不执行。
  核对隔离 `channels/lark-group-processor-tasks.json` 的任务状态和输出文件实际字节。
  核对 Agent 实际存储中的 `archivedAt`：成功后开启自动归档时归档，关闭时保留。
- 真实 Bash 测试覆盖监听、扫描、失败重试、原配置落盘、Project 目录和空输出。
- Provider 失败或无效判断结果不执行 Bash；暂停、删除任务、编辑/停用/删除处理器和服务停止
  均取消所拥有的过滤 Agent，迟到通过结果不能启动 Bash。
- 归档收尾期间修改处理器曾使已完成任务变为暂停。定向复现后补充终态保护：
  取消操作仅影响待执行或运行中的任务，保留成功、失败和跳过状态。
- Chromium 实际编辑页验证 Bash Agent 参数可见、修改/保存/重开、AI/Bash 切换保留输入、
  旧宿主门控，以及既有 AI/替身 Agent 参数操作。
  截图：`/Users/bytedance/paseo/artifacts/lark-bash-rule-agent-20261209/bash-agent-settings.png`。

## 验证命令与日志

仓库根目录：`/Users/bytedance/paseo/paseo`。
验收日志副本保存在 `/Users/bytedance/paseo/artifacts/lark-bash-rule-agent-20261209/logs/`，
文件名与下表一致；浏览器失败截图保存在同级 `browser-failures/`。

| 检查                                     | 日志                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| 实际 Codex、Bash、规则判断与两种存储测试 | `/tmp/paseo-bash-agent-final-service.log`                                         |
| 表单定向测试                             | `/tmp/paseo-bash-agent-form.log`                                                  |
| 协议定向测试                             | `/tmp/paseo-bash-agent-protocol.log`                                              |
| Chromium 相关四项测试                    | `/tmp/paseo-bash-agent-browser-targeted.log`                                      |
| 服务端、App、协议类型检查                | `/tmp/paseo-bash-agent-final-*-types.log`                                         |
| lint                                     | `/tmp/paseo-bash-agent-final-lint.log`、`/tmp/paseo-bash-agent-terminal-lint.log` |
| 终态保护修复前失败复现                   | `/tmp/paseo-bash-agent-terminal-red.log`                                          |

服务端定向命令：

```bash
cd packages/server
PASEO_REAL_BASH_RULE_AGENT=1 npx vitest run \
  src/server/channels/lark/lark-channel-service.bash.test.ts \
  src/server/channels/lark/lark-group-processor-rule-agent.test.ts \
  src/server/channels/lark/lark-group-message-processor-task-store.test.ts \
  src/server/channels/lark/lark-group-message-processor-store.test.ts --bail=1
```

较宽的浏览器文件运行曾在既有「group editor adds, saves, reloads and removes regex and Python prompt variables」
用例点击 Python 弹层时超时。未修改该用例或共享验证配置；相关四项浏览器测试单独通过。
完整日志：`/tmp/paseo-bash-agent-browser.log`。不据此声称完整浏览器测试文件通过。

## 交付范围

2026-12-09 合并验证补充：接入真实 `ProjectAutoArchiveSettings`、
`createProjectAutoArchive`、AgentManager 和 Codex 后复现了规则 Agent 设置为后台、
导致共享归档策略跳过的问题。规则 Agent 改为与普通群处理 Agent 一致的非后台会话，
任务未完成时仍由 `isProjectAutoArchiveProtected` 保护。
开启自动归档并设 0 天时完成后归档，关闭时保留；新存储实例复核磁盘中的 `archivedAt`。
修复前失败日志：`/tmp/paseo-allmerge-bash-archive-red-confirmed.log`；
修复后服务端及归档定向 73 项通过：`/tmp/paseo-allmerge-bash-archive-green.log`。

本次按用户要求提交并合入 `feature_paseo`；未安装、未重启正式 daemon。
验收没有发送真实飞书消息；使用隔离存储和测试消息适配器。
现用 6767 daemon PID 为 33234，保持运行。
分支上游文件预算维持现有 435/100、冻结上限 435，未调整预算配置。
