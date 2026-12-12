import type { PluginServerContext } from "@getpaseo/plugin/server";
import { workbenchDirectory } from "../store.js";
import { ChannelsService } from "./service.js";
import {
  channelsStateRpc,
  channelsConfigureRpc,
  channelsDiagnoseRpc,
  channelsPreferencesRpc,
  type NativeChannelsBridge,
} from "../../shared/channels.js";

export function contributeChannels(server: PluginServerContext): () => void {
  const service = new ChannelsService(workbenchDirectory(server));
  const bridge = (paseo: unknown) => (paseo as { channels?: NativeChannelsBridge }).channels;
  server.handle(channelsStateRpc, (input, { paseo }) => service.state(bridge(paseo), input.botId));
  server.handle(channelsConfigureRpc, async (input, { paseo }) => {
    await service.configure(bridge(paseo), input.botId, input.settings);
    return service.state(bridge(paseo), input.botId);
  });
  server.handle(channelsDiagnoseRpc, (input) => service.diagnose(input));
  server.handle(channelsPreferencesRpc, (input) => service.saveDiagnostic(input));
  return () => {};
}
