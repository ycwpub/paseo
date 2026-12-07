# 飞书绑定通道修复计划

**目标：** 群消息与替身任务的结算闭环沿用原机器人 Profile，消除提示词与执行环境的通道冲突。

**设计：** 当前 bytedcli 通过原生 lark-cli 执行飞书命令并保留进程环境。Paseo 继续使用官方私有 Profile 和文件 SecretRef；清空旧凭证别名。2026-12-07 按用户授权调整为 default bot / strict off，允许同一原生 shell 内继承该 Profile 的 bytedcli lark / 结算 CLI 按 CLI、Skill 与实际能力选择同一应用的 bot/user，缺少用户授权时遵循原生 CLI 流程。禁止换用其他机器人、应用、Profile 或重新 config init。结算仓库共用一个内部 Profile 环境处理器，绑定识别不再依赖 strict bot；两种 runner 仍经过既有角色与对象操作门禁，旧 strict bot 任务保持原身份限制。

- [x] 新增失败回归：旧凭证掩码、bot 模式、提示词、受管 Claude 环境传递。
- [x] 修正 Paseo 会话绑定和运行边界文档。
- [x] 在结算仓库新增共享 Profile 环境与执行门禁回归，修复 Bamboo / Argos / CLI 环境处理。独立复核发现正文参数误判和 Argos 群扫描预检遗漏，已修复；布尔选项复用操作门禁的同一事实源。
- [x] 256 项定向测试通过：Paseo 12 项，结算通道与操作门禁 185 项、既有 CLI 59 项。两仓整仓类型检查、Paseo server stack build、整仓 lint 与改动格式检查通过。实际 bytedcli 只读查询两个机器人，Bamboo / Argos 环境均保持原身份；两个闭环入口及 Argos 群扫描的实际进程预检通过。临时三种 Skill 安装可加载共享依赖，npm 发布清单包含新增文件。

证据：`/Users/bytedance/paseo/artifacts/lark-bound-cli-20261206/runtime-verification.json`。
结算修复工作树：`/Users/bytedance/.config/superpowers/worktrees/settle_ai_assistant/lark-bound-cli-20261206`，基准 `4380af4`。

本会话只修改隔离工作树，没有执行提交、合入、安装或重启运行中的产品；业务报警原认领与云端产物不变。并行会话已将结算修复提交为 `512bf2f`、`de6d258`、`797954c`，通过 `80f08fa` 合入其主开发分支；全局 CLI 尚无新增 Profile 模块。Paseo 修复仍未提交。
