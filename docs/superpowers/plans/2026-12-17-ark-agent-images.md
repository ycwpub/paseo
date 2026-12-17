# 方舟模型图片能力修复

目标：Codex、Claude Code、TRAE CLI、OpenCode 接入支持视觉的方舟模型时保留图片输入。

设计：连接测试保留文本连通性与真实上游身份检查，增加由程序生成的随机四色 PNG 图片探测，正确识别才新增 image 能力。图片探测在实际 Agent 使用的协议及代理上执行。图片探测失败不影响文本连接，不覆盖已有手动能力；未知模型默认仅文本。原生目录使用当前选择模型的能力，禁止从默认模型继承图片能力。

实施：使用 writing-plans、测试驱动与完成前验证流程，在本 worktree 内直接执行；用户已授权实施，不提交、合并、安装或重启共享 daemon。

- [x] 在 `ark-native-config.test.ts` 覆盖 Codex/TRAE 目录、OpenCode attachment/modalities，以及多模型隔离。
- [x] 在 `model-gateway/verification.test.ts` 覆盖三种图片协议、随机图片识别、未知模型、失败保留已有能力，以及代理身份与路径。
- [x] 执行新测试，确认因能力丢失失败。
- [x] 新增 `model-gateway/image-capability.ts`，生成随机四色 PNG、构造各协议请求、仅比较模型可见回复。
- [x] 修改 `verification.ts` 在连通性检查后探测实际传输路径；本地代理继续从上游获取模型身份。
- [x] 修改 `ark-native-config.ts` 传递选中模型的图片能力至各原生配置。
- [x] 实测发现 Codex/Claude 自动携带的思考参数被 LiteLLM 拒绝：补充选中模型的 supports_vision/supports_reasoning，验证后刷新其代理路由，兼容旧路由快照。
- [x] 执行 298 项 Ark/代理回归、全仓类型检查、lint 与格式检查。
- [x] 使用隔离的 Agent 目录和测试代理验证真实 Codex、Claude/TRAE 图片请求；OpenCode 未安装 CLI，已验证配置和真实 Chat Completions 图片协议。

验收记录：`/Users/bytedance/paseo/ark-agent-images-20261217/verification.md`。
