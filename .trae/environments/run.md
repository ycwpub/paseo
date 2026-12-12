# 协作工作台沙箱

使用当前 checkout 的 `packages/cli/dist/index.js dev up`。该命令为当前仓库创建专用 `.dev/agent-dock-sandbox`、独立 home 和 loopback 端口，复用当前 checkout 已运行的沙箱，输出 `url` 用于预览。无需关闭或重启正式版 6767。

首次运行先安装仓库声明的依赖、执行 `npm run build:server` 和 `npm run build:web --workspace=@getpaseo/app`。共享 node_modules 的 worktree 具有独立 Metro 缓存；资源有限时可使用 `NODE_OPTIONS=--max-old-space-size=8192 npm exec -- expo export --platform web --max-workers 2`（cwd 为 `packages/app`）。

`node packages/cli/dist/index.js dev env` 查看沙箱状态；`dev run <CLI 参数>` 在该 home 执行命令；`dev down --keep-data` 仅停止沙箱。保持外部机器人、通知、引擎安装和系统自启为显式操作。

完整页面验收：在 `packages/app` 执行 `PASEO_WORKBENCH_URL=<dev up 的 url> npm exec -- playwright test --config playwright.workbench.config.ts`。该测试连接既有沙箱，不启动新的 daemon。
