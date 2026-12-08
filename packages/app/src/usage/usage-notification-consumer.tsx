import { useEffect } from "react";
import { sendOsNotification } from "@/utils/os-notifications";
import { useUsageBinding, type UsageBinding } from "./usage-binding";
import { subscribeUsageAlerts } from "./usage-alert-source";

export function useUsageAlertSubscription(binding: UsageBinding | null, onChange?: () => void) {
  const liveSupported = binding?.client.supportsUsageLiveAlerts?.() === true;
  useEffect(() => {
    if (!binding || !liveSupported) return;
    let mounted = true;
    const stop = subscribeUsageAlerts({
      ...binding,
      isCurrent: () => mounted && binding.isCurrent(),
      present: sendOsNotification,
      onChange,
    });
    return () => {
      mounted = false;
      stop();
    };
  }, [binding, liveSupported, onChange]);
}

export function UsageNotificationConsumer({ serverId }: { serverId: string }) {
  const { binding } = useUsageBinding(serverId);
  useUsageAlertSubscription(binding);
  return null;
}
