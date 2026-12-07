# 飞书任务机器人绑定实施计划

**目标：** 替身与群消息任务的 CLI 使用任务对应的机器人；改绑后的旧任务不得切换机器人执行。

**设计：** `paseo.lark.botId` / `paseo.lark.appId` 使用既有受保护标签命名空间；普通 Agent 不能自行创建或改写。插件会话回调完成后，为 provider 配置独立的临时 lark-cli Profile，通过官方文件 SecretRef 读取私有凭证，原生 CLI 自行获取和续期机器人令牌。密钥不进入运行环境、launchEnv、提示词或插件会话记录。目录权限 0700，文件权限 0600；会话关闭、替换成功或启动失败时清理。进程异常退出时可能残留临时私有目录，仍受文件权限保护。复用替身 Agent 必须匹配两个受保护标识。群任务保存可选 App ID 快照；替身复用已有 delivery authority 的 App ID，重试、延迟执行与启动恢复在读消息前核对。旧群任务缺少快照时仍核对机器人 ID；没有受保护 Agent 绑定的旧会话拒绝执行，历史浏览可继续。

**边界：** 绑定覆盖保留会话环境的 provider 原生 shell 中的 lark-cli，实测版本为 1.0.100。当前安装的 bytedcli 0.120.0 将进程环境传给原生 lark-cli，可继承同一 Profile；此前“不读取这些环境变量”的结论已撤回。2026-12-07 用户明确授权身份策略改为 default bot / strict off：继续固定任务原机器人和应用，允许按 CLI、Skill 与实际能力使用同一应用的已授权用户身份，缺少授权则遵循原生 CLI 流程。结算 CLI 也必须保留绑定 Profile，禁止换机器人、应用、Profile 和重置认证；旧 strict bot 任务仍拒绝 user。修复记录见 [闭环通道计划](2026-12-06-lark-bound-cli.md)。宿主代执行终端、子 Agent、独立 MCP 和显式覆盖 Profile 的调用不自动继承绑定，不声称任意工具均可强制绑定。受管 Claude 复用 default bot / strict off 与空凭证掩码，不扩大 PATH、原生工具或 Project 网络权限；没有 shell 能力时不能使用 CLI。保持宿主个人 OAuth、操作授权、自动回发和 `paseo lark history` / `paseo substitute reply` 的现有权限边界。临时 Profile 不复制宿主用户令牌，关闭后清理该 Profile；新会话需要重新取得其用户授权。

- [x] 新增会话适配器测试：宿主凭证掩码、并发、恢复解析、机器人删除及 App ID 变更拒绝、密钥不传入插件记录、临时凭证清理、历史浏览。
- [x] 实现 `lark-agent-bot-binding.ts`，bootstrap 接入会话适配器；任务创建写入受保护非敏感标签，替身复用校验绑定，验证普通 Agent 无法伪造。
- [x] 新增任务 admission 测试，保存群任务 App ID 快照；群任务准备与重试、替身重试/延迟/恢复在读取前核对原始机器人。私聊扫描传递源 App 快照，任务创建与复用前复验；两条异步改绑竞态用例通过，独立复核确认闭合。
- [x] 166 个定向测试通过；最终公共身份解析器的 127 个频道测试复验通过。server stack build、最终 server rebuild、整仓 typecheck / lint 通过，lint 为 0 warnings / 0 errors。
- [x] 编译适配器并发启动两个真实 lark-cli 1.0.100 只读查询，`GET /open-apis/bot/v3/info` 均成功；两个 App ID 和返回的 `open_id` 分别匹配，未发送消息。原生 Profile 机制由匹配版本上游源码核验，未替换受管 CLI。

**本次证据：** `/tmp/paseo-lark-bot-binding-runtime-result.json`、`/tmp/paseo-lark-bot-binding-final-tests.log`、`/tmp/paseo-lark-bot-binding-final-channel-tests.log`、`/tmp/paseo-lark-bot-binding-build.log`、`/tmp/paseo-lark-bot-binding-server-rebuild.log`、`/tmp/paseo-lark-bot-binding-typecheck.log`、`/tmp/paseo-lark-bot-binding-lint.log`。运行中的正式版、测试版和主 daemon 未由本任务替换或重启；源码合入不代表运行中任务已部署此优化。
