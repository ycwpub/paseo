# 会话分享设计

## 目标

为 Agent 会话增加只读分享能力：

- 将当前会话固化为不可变快照；
- 生成可点击的 HTTP 静态页面链接；
- 生成同一快照对应的纵向长图；
- 分享页面不加载 Paseo App、WebSocket、输入框或任何修改能力；
- 用户可以撤销已生成的分享。

## 默认范围

分享快照包含创建时已经持久化的当前 Agent 会话内容：

- 用户问题；
- Assistant 回答；
- 推理摘要；
- 工具调用名称和最终状态；
- 会话错误。

不包含运行时权限请求、环境变量、隐藏系统提示词、工具原始输入、认证信息或尚未提交的
流式内容。后续新增消息不会修改已有分享；再次分享会生成新的快照和链接。

## 存储

Server 在 `$PASEO_HOME/shares/` 下以每条分享一个 JSON 文件持久化。分享 ID 使用
`shr_` 加 32 字节随机 Base64URL 字符串，同时作为访问能力令牌。路径只能接受严格的分享
ID 格式，禁止目录穿越。

快照保存标题、Agent ID、创建时间和标准化消息数组。写入使用同目录临时文件加原子
rename。撤销分享会删除对应文件，之后 HTTP 页面和图片均返回 404。

## 静态页面与长图

Server 在 daemon 鉴权中间件之前注册两个仅 GET 路由：

```text
/share/:shareId
/share/:shareId/image.svg
```

路由仍经过 Host allowlist。分享 ID 是唯一访问凭据。

HTML 页面由 Server 直接渲染，不引用脚本、外部样式、远程字体或 API。响应设置禁止脚本、
表单、对象、Frame 和外部连接的 CSP，并设置 `X-Content-Type-Options`、
`Referrer-Policy` 和禁止索引头。所有用户内容在插入 HTML 前转义。

长图使用纯 SVG 文本布局，不增加原生图像依赖。Server 对中英文文本进行定宽换行，按
消息块计算总高度，生成单张纵向 SVG；浏览器可以直接查看或另存为图片。SVG 同样不包含
脚本、`foreignObject` 或外部资源。

## 协议与 URL

新增：

```text
agent.share.create.request / response
agent.share.delete.request / response
```

创建请求只传 `agentId`。Server 读取完整持久化时间线、生成快照并返回：

- `shareId`
- `title`
- `createdAt`
- `url`
- `imageUrl`

URL 使用当前 daemon 的 TCP 监听地址；通配监听地址对本机显示为 `127.0.0.1`。非 TCP
Host 返回可操作错误。新增可选 capability `agentConversationSharing`，旧 App/daemon
继续兼容。

## UI

Agent 会话顶部增加“分享”入口。点击打开“分享会话”弹窗：

1. “生成分享”创建新快照；
2. 成功后展示可选择、可复制的静态链接；
3. “查看静态页面”打开 HTTP 页面；
4. “打开长图”打开 SVG 图片；
5. “撤销分享”删除快照并关闭链接；
6. 创建、复制、打开和撤销失败均在弹窗内展示。

旧 Host 缺少 capability 时不展示分享入口。

## 测试

- 协议 schema 与可选 capability；
- 时间线到分享消息的过滤、合并与敏感字段排除；
- Store 原子创建、读取、撤销和路径校验；
- HTML/SVG 转义、无脚本/交互、长图高度；
- HTTP 路由成功、404、安全响应头；
- Session 创建/删除和 URL 生成；
- App 分享入口、弹窗状态和 RPC 接线回归；
- 定向 Vitest、lint、typecheck、format、Server 构建和分支预算检查。
