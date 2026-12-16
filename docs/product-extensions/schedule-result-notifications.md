# 定时任务结果通知

新建或编辑定时任务时，在「结果通知」选择飞书用户身份、飞书机器人或企业微信机器人。发送身份来自当前主机的渠道配置；接收对象必须属于该身份能访问的会话。旧任务默认不通知。

飞书用户使用个人目录中的数字会话 ID，可以按名称查找；飞书机器人使用 `oc_` 开头的 `chat_id`，已有群聊目录按机器人 App 隔离。企业微信单聊填写 `userid`，群聊填写 `chatid`。切换主机或身份后重新选择接收对象。

通知条件支持每次、正则匹配时、正则不匹配时。正则搜索整个最终结果，使用首个匹配；要完整匹配请添加 `^` 和 `$`。标志支持 `i/m/s/u`，不得重复。通知内容选择全文、匹配内容或模板。模板支持 `${taskName}`、`${result}`、`${status}`、`${error}`、`${match}`、`${1}`、`${2}` 与 `${groups.name}`，不存在的捕获组替换为空。

例如最终结果为 `异常：磁盘剩余 3GB`，表达式 `异常：(?<detail>.+)`，模板 `任务 ${taskName}：${groups.detail}`。结果为 `正常` 时，配置「正则匹配时通知」会跳过。用「最终结果样例 → 试匹配」查看判定、捕获组和通知文本；试匹配不会发送消息。

Agent 使用该轮最终回答，Bash 使用终止后的 stdout，Workflow 使用终态结果；工具活动和 stderr 不参与匹配。失败且没有最终结果时使用终态错误。配置在每轮开始时冻结，运行中编辑仅影响下一轮。正则超时或空通知文本会记录原因。

运行历史分别展示任务执行状态与通知回执：已发送、已跳过、发送失败、结果未知。通知失败不会改变任务执行结果，也不会重跑任务。平台发送结果未知、Daemon 重启时的在途通知不自动重发；请在目标会话核对。企业微信通知使用官方 `aibot_send_msg` 主动 Markdown 消息，复用已连接机器人的 ACK 队列。

CLI 用 `schedule create/update --result-notification '<JSON>'` 传入同一配置，`none` 关闭通知。不传此选项的更新保留已有配置。需要主机支持 `scheduleResultNotifications`。

```json
{
  "destination": {
    "channel": "wecom",
    "botId": "<Paseo 机器人 key>",
    "chatId": "<userid 或 chatid>"
  },
  "condition": "matches",
  "pattern": "异常：(?<detail>.+)",
  "flags": "s",
  "content": "template",
  "template": "任务 ${taskName}：${groups.detail}"
}
```
