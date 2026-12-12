import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contributeCompanion } from "./server/companion/index.js";
import { contributeBoards } from "./server/boards/index.js";
import { contributeRouter } from "./server/router/index.js";
import { contributeNotifications } from "./server/notifications/index.js";
import { contributeRecovery } from "./server/recovery/index.js";
import { contributeCreative } from "./server/creative/index.js";
import { contributeChannels } from "./server/channels/index.js";
import { contributeRuntime } from "./server/runtime/index.js";

export default function contribute(server: PluginServerContext): () => void {
  const cleanups: Array<() => void> = [];
  try {
    for (const domain of [contributeCompanion, contributeBoards]) cleanups.push(domain(server));
    cleanups.push(contributeRouter(server, server.paseo));
    cleanups.push(contributeNotifications(server));
    cleanups.push(contributeRecovery(server, server.paseo));
    for (const domain of [contributeCreative, contributeChannels, contributeRuntime])
      cleanups.push(domain(server));
  } catch (error) {
    cleanups.toReversed().forEach((cleanup) => cleanup());
    throw error;
  }
  return () => cleanups.toReversed().forEach((cleanup) => cleanup());
}
