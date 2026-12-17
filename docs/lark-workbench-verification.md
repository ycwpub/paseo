# 飞书工作台验证记录

实现阶段基线：`8acbd83b9`。集成目标为主仓 `/Users/bytedance/paseo/paseo` 的 `feature_paseo` 分支。以下记录保留实现阶段测试与审查范围；正式版安装与 daemon 重启另行记录。

## 已验证范围

- 前端需求审查通过。Chromium 工作台测试 8 项通过，状态模型测试 4 项通过。
- 前端质量审查发现的列宽累计位移、重新关注排除项和 AI 事件重复刷新均已复现并修复。新增组件回归 3 项通过，使用实际 PanResponder 与 React Query 验证连续拖动、重新关注、在途合并、末尾刷新及卸载清理。前端类型和相关文件 lint、格式检查通过，质量复审通过。
- 初版后端定向测试 130 项、协议测试 12 项、客户端测试 2 项通过。已有个人身份套件修正过时测试桩后 42 项通过。
- 初版依赖包构建、全仓类型检查、lint 和格式检查通过。
- 后端需求八项最终复审通过。旧 pending/running 任务重开后保留原消息归属，非 send 操作的异步错误进入统一响应包装；新增真实存储重开和失败响应用例 9 项先失败后通过，受影响 3 文件、33 项回归通过。第一轮修复后另有 8 文件、88 项通过。
- 独立后端质量审查发现的并发首次绑定、并发配置丢更新和发送回执降级三个问题均已修复，最终复核通过。绑定与配置使用真实并发及文件重开验证，8 项先失败后通过，最终两文件 9 项和受影响五文件 26 项通过；发送缓存写入失败与较新版本缓存竞争两项先失败后通过，服务回归 17 项通过。缓存写入失败还直接验证重开后回执保留成功；版本竞争的持久性由相同落账路径及重开实现复核确认。
- 最后质量修复后的完整 server 构建、server 类型和受影响测试文件类型检查通过。最终全仓类型检查通过，lint 为 0 警告、0 错误，格式检查通过，补丁空白检查通过。
- 额外检查既有 Bash/任务列表套件，基线与当前代码各为 48 项通过、8 项失败、1 项原有跳过。八项失败名称逐一相同，涉及 Project 策略、保留字段与未触发任务记录；没有新增跳过。它们不是本次新增回归，但不能据此宣称所有飞书后端测试通过。

## 头像与用户资料增量

- 前端受影响的 Chromium 文件 13/13 通过。最后按测试名称仅运行新增 5 项，5 项通过、8 项未选中；没有增加代码中的跳过。覆盖名称和真实图片元素、资料请求目标、加载/失败/重试、本人发出的私聊使用实际对方身份、账号与迟到响应隔离，以及 390×844 窄屏无横向溢出。
- app 类型检查通过，7 个相关前端文件 lint 为 0 警告、0 错误，格式检查通过。前端需求和质量复核均通过；头像失败降级及资料读取不刷新消息有静态接线证据，没有虚称全部入口、网络失败及 React Query 失效均有独立浏览器用例。桌面及窄屏资料卡截图来自模拟资料与头像，不是实际飞书账号截图。
- 后端资料 18 项、独立个人协议编码 12 项及受影响的服务 17 项、存储 9 项，共 56/56 通过。另有旧头像/发送者类型 lookup 定向 2/2、协议新增 2/2、客户端资料及 RPC 3/3 通过。资料读取、失败重试、部门权限和完整性、账号版本切换、并发合并、重启恢复、缓存写失败不丢消息、发送者类型及缺姓名短缓存均有定向回归。
- 已核对安装飞书 147 的真实协议描述，部门读取使用个人连接的 `PULL_USER_PROFILE_V2`（5031）。只接受可见、可访问且名称完整的部门路径，缺失、隐藏、无权限或用户 ID 不匹配明确报错。私聊对方来自真实非本人消息或既有私聊历史识别；没有从本人猜对方。
- 资料缓存按账号和凭证版本隔离，持久化仅保存白名单资料和到期元数据；旧版本在途结果不会污染新版本。预览使用有界批量查询，部门只在显式资料请求时读取，成功缓存五分钟，失败短缓存且点击可重试。
- 拥有方 client/server 正常构建、生成验证器、官方 server 类型检查，以及按各包实际 Node 类型分别执行的新测试类型检查均通过。初次混合测试配置残留的 `async-storage.ts:87` 诊断与不含新增测试的混合基线逐字相同；改用各包实际配置后通过，没有改动该旧文件或降低断言。最后 11 个后端/协议/客户端文件 lint、格式检查通过。父代理最新全仓类型检查、lint 通过。
- 后端需求复核发现的唯一 P2 已修复并复核通过：私聊当前页只有本人发送且会话名称/头像缺失时，接口返回同账号已确认对方的真实资料。新增 7 项先失败后通过，修复后资料 25 项和服务 17 项共 42/42 通过；覆盖 list/messages、缓存/实际解析、本人/群聊/跨账号/其他消息页排除及 100 人查询上限。最后修复后的 server 构建、官方和新测试类型、两文件 lint/格式均通过；父代理重新执行的全仓类型检查通过。
- 后端质量复核发现的两项资料保留问题已修复：缓存落盘失败时返回本次成功读取的字段并提示安全错误；过期刷新缺失用户或字段时保留同账号、同凭证版本的已知姓名、头像和邮箱。目录 seed 与直接存储写入也保留基本字段，明确部门权限错误保持有效。新增 13 项真实服务与临时文件回归，先为 7 项失败、6 项通过，修复后 13/13 通过；其余 25 项仅由测试名称过滤，没有新增代码跳过。
- 最后受影响资料 38 项、服务 17 项和存储 9 项共 64/64 通过。覆盖返回字段、实际缓存写失败、落盘与重启、错误短缓存，以及另一账号、凭证更新和断开连接时不得返回旧资料。后端正常构建、官方及新增测试类型检查、三文件 lint/格式检查通过。真实硬件故障及实际个人资料仍未验收。
- 原质量代理关闭复核通过，两项 P2 均关闭，本次两项复核无未解决 P1/P2；前后端需求与质量复核均已通过。最后修复后的全仓类型检查通过，lint 为 0 警告、0 错误，格式及补丁空白检查通过；四个后端源码哈希与最终冻结清单一致。

## 历史事项与搜索增量

- 新增独立「历史事项」导航，桌面和窄屏均可访问，只展示当前账号已完成人工事项，保留查看原文和恢复操作。原有分类保持，导航现为九项。
- 原搜索仅过滤前端已加载消息；现通过 messages action 的可选 search 查询全部账号缓存，在分类、完成状态和搜索匹配之后分页。正文、用户、会话及会议标题均可匹配，已缓存资料姓名保持账号与凭证版本隔离。输入长度上限 1000 字符，保留原始内容，清空恢复当前分类；不自动读取平台完整历史。
- 协议新增用例先失败后通过，最终协议文件 12/12。存储新增三项先失败后通过，最终存储文件 12/12，覆盖 105 条较新非匹配消息之前的旧缓存命中、匹配结果分页、历史事项与普通消息、字段匹配、空白及跨账号排除。受影响资料 38 项、服务 17 项另有 55/55 通过。
- 前端新增三项 Chromium 行为用例先因缺失入口失败，修复后通过，最后整个浏览器文件 16/16。实际 useWorkbench 与 React Query 的回归验证搜索范围切换重置分页及迟到结果隔离；状态模型、查询及原组件质量回归合计 9/9。没有新增代码跳过。
- client 正常构建同步 protocol/relay 声明，server 正常构建通过。本轮按源码与定向证据自行核对需求和实现，没有新增独立代理审查；头像轮的独立审查和冻结清单仅代表当时版本。
- 最终全仓类型检查、lint（0 警告、0 错误）、格式及补丁空白检查通过，server/protocol 受影响测试文件按各包真实配置的类型检查通过。首轮类型检查发现测试 initialProps 推断过窄，修正明确类型后 app 类型及查询回归复验通过；生成文件在全仓类型检查再生后由格式脚本处理，最终格式通过，没有手改生成逻辑。
- 当前实现为分类导航、消息列表、原始消息和 AI 面板的桌面布局，窄屏切换详情。用户参考图为飞书 @我/话题/AI 界面，布局方向相近，头像样式、关注名单、工具栏与排版仍采用 Paseo 组件，未宣称完全复刻。新截图来自模拟消息的组件测试，不是实际飞书个人账号截图。
- 新截图：`/Users/bytedance/paseo/lark-workbench-preview-20261217/history-wide.png`、`/Users/bytedance/paseo/lark-workbench-preview-20261217/search-wide.png`、`/Users/bytedance/paseo/lark-workbench-preview-20261217/history-narrow.png`。
- 本轮红绿与回归日志：`/tmp/paseo-lark-workbench-search-{protocol,store,app,browser}-red-20261217.log`、`/tmp/paseo-lark-workbench-search-{protocol,store,app,browser}-green-20261217.log`；最终受影响回归：`/tmp/paseo-lark-workbench-search-{store,browser,app}-final-20261217.log`、`/tmp/paseo-lark-workbench-search-server-regression-20261217.log`。拥有方构建：`/tmp/paseo-lark-workbench-search-{client,server}-build-20261217.log`。
- 本轮最后全仓检查：`/tmp/paseo-lark-workbench-search-{typecheck,lint,format-check,diff-check}-verified-20261217.log`；新增测试类型：`/tmp/paseo-lark-workbench-search-{server,protocol}-test-types-20261217.log`；app 类型及最后查询回归：`/tmp/paseo-lark-workbench-search-app-typecheck-20261217.log`、`/tmp/paseo-lark-workbench-search-query-verified-20261217.log`；最后控件三项复验：`/tmp/paseo-lark-workbench-search-browser-verified-20261217.log`（13 项由名称过滤）。早期失败日志保留，不代表最终状态。

## 日志与预览

- Chromium：`/tmp/paseo-lark-workbench-browser-additions-green-20261217.log`。
- 前端质量回归：`/tmp/paseo-lark-workbench-frontend-quality-green-20261217.log`；前端类型：`/tmp/paseo-lark-workbench-app-quality-typecheck-20261217.log`。
- 个人身份：`/tmp/paseo-lark-identity-harness-final-20261217.log`。
- 后端复审定向回归：`/tmp/paseo-lark-review-focused-final-20261217.log`。
- 最后两项修复的红绿证据：`/tmp/paseo-lark-review-final-two-red-20261217.log`、`/tmp/paseo-lark-review-final-two-green-20261217.log`；受影响回归：`/tmp/paseo-lark-review-final-two-regression-20261217.log`。
- 既有套件基线比较：`/tmp/paseo-lark-review-baseline-comparison-20261217.log`，原始日志 `/tmp/paseo-lark-review-legacy-head-20261217.log` 与 `/tmp/paseo-lark-review-legacy-current-20261217.log`。
- 后端初版：`/tmp/paseo-lark-workbench-server-tests-20261217.log`。
- 协议：`/tmp/paseo-lark-workbench-protocol-tests-20261217.log`。
- 客户端：`/tmp/paseo-lark-workbench-client-tests-20261217.log`。
- 全仓：`/tmp/paseo-lark-workbench-typecheck-20261217.log`、`/tmp/paseo-lark-workbench-lint-20261217.log`、`/tmp/paseo-lark-workbench-format-check-20261217.log`。
- 最终全仓检查：`/tmp/paseo-lark-workbench-final-typecheck-20261217.log`、`/tmp/paseo-lark-workbench-final-lint-20261217.log`、`/tmp/paseo-lark-workbench-final-format-check-20261217.log`。
- 后端需求复审：`/tmp/paseo-lark-backend-spec-rereview-20261217.md`；逐项修复证据：`/tmp/paseo-lark-review-evidence-20261217.md`。
- 后端质量审查：`/tmp/paseo-lark-backend-quality-20261217.md`。发送缓存红绿：`/tmp/paseo-lark-workbench-send-cache-red-20261217.log`、`/tmp/paseo-lark-workbench-send-cache-green-20261217.log`；服务回归：`/tmp/paseo-lark-workbench-send-cache-regression-20261217.log`。
- 并发绑定与配置红绿：`/tmp/paseo-lark-quality-bindings-configure-red-20261217.log`、`/tmp/paseo-lark-quality-bindings-configure-green-20261217.log`；受影响回归和最终新增用例：`/tmp/paseo-lark-quality-bindings-configure-regression-20261217.log`、`/tmp/paseo-lark-quality-bindings-configure-final-20261217.log`。
- 质量修复构建与类型：`/tmp/paseo-lark-quality-bindings-configure-build-20261217.log`、`/tmp/paseo-lark-quality-bindings-configure-typecheck-20261217.log`、`/tmp/paseo-lark-quality-bindings-configure-test-types-20261217.log`；完整证据：`/tmp/paseo-lark-quality-bindings-configure-evidence-20261217.md`。
- 桌面与窄屏截图：`/Users/bytedance/paseo/lark-workbench-preview-20261217/wide.png`、`/Users/bytedance/paseo/lark-workbench-preview-20261217/narrow.png`。
- 新增资料卡前端红绿和受影响回归：`/tmp/paseo-lark-workbench-profile-browser-red-20261217.log`、`/tmp/paseo-lark-workbench-profile-browser-green-20261217.log`、`/tmp/paseo-lark-workbench-profile-browser-regression-20261217.log`；最后新增 5 项：`/tmp/paseo-lark-workbench-profile-browser-final-20261217.log`。
- 新增资料卡 app 检查：`/tmp/paseo-lark-workbench-profile-app-typecheck-20261217.log`、`/tmp/paseo-lark-workbench-profile-app-lint-20261217.log`、`/tmp/paseo-lark-workbench-profile-app-format-check-20261217.log`。
- 新增资料卡前端需求与质量报告：`/tmp/paseo-lark-workbench-profile-frontend-spec-20261217.md`、`/tmp/paseo-lark-workbench-profile-frontend-quality-20261217.md`。
- 新增资料卡桌面与窄屏截图：`/Users/bytedance/paseo/lark-workbench-preview-20261217/profile-wide.png`、`/Users/bytedance/paseo/lark-workbench-preview-20261217/profile-narrow.png`。
- 新增资料后端最终回归：`/tmp/paseo-lark-workbench-profile-server-tests-final-20261217.log`、`/tmp/paseo-lark-workbench-profile-lookup-regression-final-20261217.log`；协议与客户端：`/tmp/paseo-lark-workbench-profile-protocol-tests-final-20261217.log`、`/tmp/paseo-lark-workbench-profile-client-tests-final-20261217.log`。
- 新增资料正常构建：`/tmp/paseo-lark-workbench-profile-client-build-final-20261217.log`、`/tmp/paseo-lark-workbench-profile-server-build-final-20261217.log`；官方 server 类型：`/tmp/paseo-lark-workbench-profile-typecheck-final-20261217.log`；独立新测试类型：`/tmp/paseo-lark-workbench-profile-{server,protocol,client}-test-types-final-20261217.log`。
- 新增资料后端 lint/格式：`/tmp/paseo-lark-workbench-profile-lint-final-20261217.log`、`/tmp/paseo-lark-workbench-profile-format-check-final-20261217.log`；完整协议、缓存和类型基线证据：`/tmp/paseo-lark-workbench-profile-contract-20261217.md`。
- 新增资料父代理全仓类型与 lint：`/tmp/paseo-lark-workbench-profile-root-typecheck-20261217.log`、`/tmp/paseo-lark-workbench-profile-root-lint-20261217.log`。
- 私聊边界修复红绿与回归：`/tmp/paseo-lark-workbench-counterpart-red-20261217.log`、`/tmp/paseo-lark-workbench-counterpart-green-20261217.log`、`/tmp/paseo-lark-workbench-counterpart-regression-20261217.log`；最后拥有方检查：`/tmp/paseo-lark-workbench-counterpart-{build,typecheck,test-types,lint,format-check}-20261217.log`。
- 资料增量后端需求初审与关闭复核：`/tmp/paseo-lark-workbench-profile-backend-spec-initial-20261217.md`、`/tmp/paseo-lark-workbench-profile-backend-spec-20261217.md`；最后修复后的父代理全仓类型：`/tmp/paseo-lark-workbench-profile-root-typecheck-final-20261217.log`。
- 资料增量最后全仓规范、格式和补丁检查：`/tmp/paseo-lark-workbench-profile-root-lint-final-20261217.log`、`/tmp/paseo-lark-workbench-profile-root-format-check-verified-20261217.log`、`/tmp/paseo-lark-workbench-profile-diff-check-verified-20261217.log`。
- 资料缓存质量初审与关闭复核：`/tmp/paseo-lark-workbench-profile-backend-quality-initial-20261217.md`、`/tmp/paseo-lark-workbench-profile-backend-quality-20261217.md`；新增红绿与受影响回归：`/tmp/paseo-lark-workbench-profile-quality-{red,green,regression}-20261217.log`。
- 资料缓存修复拥有方检查：`/tmp/paseo-lark-workbench-profile-quality-{build,typecheck,test-types,lint,format-check}-20261217.log`；最终源码冻结：`/tmp/paseo-lark-workbench-profile-quality-source-freeze-20261217.log`；完整实现证据仍追加在上述 contract 中。
- 最后缓存修复后的全仓检查：`/tmp/paseo-lark-workbench-profile-integration-{typecheck,lint,format-check,diff-check}-20261217.log`。此组为最终源码检查，较早的 profile-root 与 counterpart 检查保留为历史记录。

最终说明、验证记录、审查报告和日志快照保存在 `/Users/bytedance/paseo/lark-workbench-preview-20261217/`，其中 `evidence/` 保留原始证据文件。

## 验收边界

实现阶段测试使用隔离临时目录、模拟个人协议和 Chromium，没有向真实飞书聊天发送测试消息，没有验证真实模型输出，没有运行移动端原生验收，也没有停止或重启共享 `6767` daemon。集成与正式版安装按照用户后续授权执行，不改变这些测试的验收范围。

头像、名称、邮箱与部门需要使用真实个人账号补充验收，特别是头像网络加载和部门可见权限。模拟资料卡与个人协议编码测试通过不等同于真实账号资料已经验收。

AI 上下文为当前会话/话题最近已缓存的最多 500 条消息；列表勾选消息不会单独限制 AI 来源范围。Project 注册表目前没有独立模型默认字段，需要可用的账号/会话 Provider 或模型场景。历史覆盖受平台权限、可访问边界及每轮五分钟预取预算限制。工作台账本与话题竞争保证限于单个 daemon 持有同一 home，不保证多个 daemon 并发写入同一 home。

## 真实账号验收步骤

1. 在「渠道 / 飞书」进入工作台配置，分别开启两个个人账号；从主导航进入工作台，切换账号核对消息、关注名单、完成状态和草稿隔离。
2. 设置「群成员关注规则」的任一指定成员和人数阈值。用真实成员数小于、等于阈值及成员读取不完整的群聊检查：只有第一种命中；手工关注仍独立生效。
3. 设置「@全体归类规则」的发送者和人数阈值。核对指定发送者、大群非指定发送者、小群非指定发送者三种结构化 @全体消息；仅指定发送者或人数条件成立时进入 @群聊事项，普通同名文字不命中。
4. 核对机器人私聊独立导航，以及消息列表上方关注用户与群聊的筛选、添加、取消和重新添加。阅读消息后事项仍未完成；人工完成、恢复后跨分类保持一致。
5. 在专用测试聊天核对发送目标与回执；配置默认及会话专属 Project/模型，核对真实 Agent 输出。对同一源话题配置竞争自动任务，核对胜出、接管、待审核与重启恢复；此步骤需要单独安排隔离运行环境。
6. 核对私聊对方、群聊与发送者、关注名单及原始消息的名称头像；点击用户读取邮箱和部门。检查本人发出的私聊仍指向对方，资料不可见时有明确提示，失败后可重试。切换账号或关闭资料卡后，旧请求结果不得再次显示。
7. 人工完成一条事项后进入「历史事项」，应能查看原文并恢复；恢复后该事项离开历史页。分别在事项分类和「全部消息」搜索正文、用户、会话或会议标题，确认较早缓存也能命中；清除搜索后恢复该分类，切换账号不显示原账号结果。
