export const USAGE_CLI_TOOL = {
  id: "usage",
  name: "usage",
  description: "查看调用归属账本并设置调用次数限额",
  source: "builtin",
  command: "paseo tool usage",
  usage: "paseo tool usage ls | limit --scope <scope> --subject <id> --max-calls <count> | unlimit",
  requirements: [],
  arguments: [],
  options: [],
} as const;
