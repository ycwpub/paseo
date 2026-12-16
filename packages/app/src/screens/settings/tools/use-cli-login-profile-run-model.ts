import { useEffect, useState, useSyncExternalStore } from "react";
import {
  openCliLoginProfileRunModel,
  type CliLoginProfileRunRuntime,
} from "./cli-login-profile-run-model";

export function useCliLoginProfileRunModel(runtime: CliLoginProfileRunRuntime) {
  const [model] = useState(() => openCliLoginProfileRunModel(runtime));
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  useEffect(() => {
    void model.start();
    return () => model.close();
  }, [model]);
  const { profile, gateway, enabled, refreshKey } = runtime;
  useEffect(() => {
    model.applyRuntime({ profile, gateway, enabled, refreshKey });
  }, [model, profile, gateway, enabled, refreshKey]);
  return { model, state };
}
