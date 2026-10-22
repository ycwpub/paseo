# 工具列表页面与 CLI 工具目录

用户要求：“增加工具列表页面，可以看到内置的，或者自定义的工具，比如 paseo tool pull-master”。

## 界面

在“设置 → Host → 工具”增加独立页面和可直接访问的 Host 路由。页面显示该 Host 的工具名称、说明、内置/自定义来源、调用命令、使用方式和运行依赖。支持按名称/说明/命令搜索、来源筛选、刷新和复制调用命令。页面沿用现有设置工具栏与返回交互，窄屏自动换行。

列表 RPC 由当前 Host 返回；切换 Host 时缓存按 serverId 隔离。离线、加载失败和旧 Host 未声明能力时显示明确状态，不在客户端伪造远端工具。新增可选 `cliToolCatalog` 能力，只读目录请求不执行脚本。

## 单一事实源

`packages/protocol/src/tools/cli-tool-catalog.ts` 维护内置 CLI 工具元数据、目录 DTO 和自定义注册配置 Schema。CLI 的 pull-master 命令声明及服务端目录都从这份注册表取名称、说明、用法、依赖，避免前端硬编码工具列表。Python 源码继续只存在于 CLI 命令目录，构建复制逻辑保持不变。

这是可通过 `paseo tool` 调用的确定性命令目录；MCP 和 Agent 运行时工具继续使用其现有目录和页面。

## 自定义工具

新增 Host 本地注册文件 `$PASEO_HOME/tools.json`，默认 `~/.paseo/tools.json`。初始文件可以不创建；不存在时只展示内置工具。配置示例：

```json
{
  "tools": [
    {
      "id": "print-summary",
      "name": "打印汇总",
      "description": "打印指定目录的汇总",
      "command": ["python3", "/absolute/path/summary.py"],
      "usage": "paseo tool print-summary -- /path/to/project",
      "requirements": ["Python 3"]
    }
  ]
}
```

自定义 ID 必须为小写字母开头的字母/数字/连字符，禁止覆盖内置 ID 或目录命令 ls/list。拒绝重复 ID、空执行程序和无效结构。注册命令使用 argv 数组，经 `spawn` 直接启动，不做 shell 拼接；运行参数追加至配置参数后，stdout/stderr 原样继承、退出码透传。带命名选项的工具参数使用 `--` 分隔，避免与 Paseo 全局输出参数冲突。

服务端和 CLI 复用同一文件读取模块。读取只发生在列表查询或自定义执行前，无长期缓存；修改文件后刷新即可看到新目录。配置错误时列表保留内置工具并显示自定义配置错误；执行内置工具不受错误配置影响。文件路径相对于指定 Host；自定义 executable/script 的存在性由执行时的实际进程错误报告。

本次页面提供查看和复制；自定义注册通过 JSON 文件完成，不增加运行按钮、权限豁免或编辑器。

## 接口与 CLI

- `cli_tools.list.request/response`：返回工具数组、注册文件绝对路径和可空配置错误。
- SDK `listCliTools()`：关联请求并透传目录响应。
- `paseo tool ls [--json]`：输出同一目录，JSON 沿用现有 CLI 输出方式。
- `paseo tool --home <path> ls`：查询显式本地 home；默认读取 PASEO_HOME 或 ~/.paseo。
- `paseo tool <custom-id> -- <args...>`：本地执行注册命令，保持空格、特殊字符和参数边界。
- `paseo tool pull-master <directory> [--remote <name>] [--json]`：原有语义、参数和退出码保持一致。

## 验证与交付

聚焦测试覆盖目录校验、坏配置兼容、实时读取、CLI 列表、自定义真实子进程参数与退出码、pull-master 真实 Git 回归、Session/SDK 请求响应、Host 路由/缓存/搜索。使用隔离真实 daemon 和浏览器验证列表与复制，避免只用组件 Mock 声称端到端通过。

在独立 worktree 开发，验证后整合回 feature_paseo，更新功能库存和工具文档。临时数据库、缓存和调试脚本放工作区外。保留无关未跟踪技能；不自动提交、打包、安装或重启现用 daemon。
