# U2b 查询协议与关闭兼容性验收

U2b 实现与 shutdown 修复均已停止并关闭，全新独立 SPEC、QUALITY 均 PASS。
本结论限于查询协议、客户端和关闭兼容性；CLI/App U3 正在实现，B01/B02 产品验收尚未完成。

## 源码与审查

- 原实现 24 个去重用例，关闭修复 11 个去重用例，共 35 个用例。
  两位审查者各自检查源码和运行产物，复用匹配最终 hash 的测试证据，没有重新执行产品测试。
- 最终 28 文件清单 `/tmp/paseo-botmux-u2b-final-source-sha256.txt`，
  SHA256 `fde6493fb7d35dbfae8504ec26b9f59f84ccdbf0b7eb893204b36e27dd0f249f`。
- shutdown 实现 SHA256
  `2810bf49ac1b21dd9e373b85e4774d0ead1cdbc51111778690c57d6706f48d04`。
- 规格审查 `/tmp/paseo-botmux-review-tasks/U2b-spec-review.log`；
  质量审查 `/tmp/paseo-botmux-review-tasks/U2b-quality-review.log`。

同一账本提供七类筛选、UTC 日期、分组、排名和费用覆盖信息。
`usageAnalytics` 缺失时客户端直接返回不支持，不发送 RPC。
告警认领先持久写入 unknown，再授予呈现权限；完成请求绑定实际 Session 与物理连接。
运行中正常断线保留原 reconnect grace，daemon 关闭期间不创建新的 grace timer。

## 双平台实际 daemon

| 平台  | 原始产物                                                | 实际 daemon PID | 退出                                        |
| ----- | ------------------------------------------------------- | --------------- | ------------------------------------------- |
| macOS | `/tmp/paseo-botmux-usage-runtime-macos-v3/summary.json` | 15066、15331    | 两次 exit0，无 signal，子进程回收、端口关闭 |
| Linux | `/tmp/paseo-botmux-usage-runtime-linux-v5/summary.json` | 28733、28754    | 两次 exit0，无 signal，子进程回收、端口关闭 |

每端使用实际 bootstrap daemon、真实 WebSocket、两个客户端和同一独立 HOME 重启。
每端为 26 次请求尝试：24 个保存的成功关联响应，以及 2 个断言拒绝的完成请求。
summary 中旧字段 `rpcResponses:26` 是请求序号，不能解读为 26 个成功响应；
拒绝请求的原始错误 payload 未保存在这批 transcript 中。

物理账本权限 0600，已定价总额精确为 0.3 USD，其中 billed 0.1、Provider list estimate 0.2。
unknown price 0.7 单列，不计入预算；已知 input30，缺失与未知覆盖可区分。
七类归属筛选、双客户端原子认领、foreign completion 拒绝、重启后已认领告警不重发、
clear/set 保留历史均通过。关闭后资源列表不是同步为空；实际自然退出证明最终清理完成。

## Linux 环境与实际 PTY

系统 `/usr/bin/node` 24.19.0 缺少 TypeScript 支持，曾使源码 terminal worker
报 `ERR_NO_TYPESCRIPT`。使用专用目录中的官方 `node@24.19.0` 修复环境，
无需改产品源码：
`/home/bytedance.guest/paseo-botmux-node-runtime/node_modules/.bin/node`。

两端实际 worker、PTY、独立输出行、shell 物理写文件、kill/remove 和自然退出通过：
`/tmp/paseo-botmux-terminal-worker-smoke-macos-v2.log`、
`/tmp/paseo-botmux-terminal-worker-smoke-linux-v2.log`。
Linux v5 daemon stderr 已无 `ERR_NO_TYPESCRIPT`。

这些运行使用公开账本接口写入受控原生样本，没有远端模型推理、真实 OS 告警或实际 App 界面验收。
CLI 验收脚本已在两端完成语法检查，尚待 U3 停止后编译和运行。
冻结 checker 最近一次为 275，超过硬上限 264；目标 100、overlay0 和 checker 身份不变，
最终职责抽离与全功能验收仍未完成。
