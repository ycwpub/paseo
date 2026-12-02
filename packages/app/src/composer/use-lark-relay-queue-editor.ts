import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { LarkRelayQueueEditor, type LarkRelayQueueEditorPorts } from "./lark-relay-queue-editor";

export function useLarkRelayQueueEditor<Draft>(
  serverId: string,
  agentId: string,
  ports: LarkRelayQueueEditorPorts<Draft>,
) {
  const active = useRetainedPanelActive();
  const portsRef = useRef(ports);
  portsRef.current = ports;
  const binding = useMemo(() => {
    const latest = { current: portsRef.current };
    const editor = new LarkRelayQueueEditor(agentId, {
      mutate: (request) => latest.current.mutate(request),
      readDraft: () => latest.current.readDraft(),
      showEdit: (text) => latest.current.showEdit(text),
      restoreDraft: (draft) => latest.current.restoreDraft(draft),
      publishStatus: (status) => latest.current.publishStatus(status),
      scheduleRenewal: (expiry, renew) => latest.current.scheduleRenewal(expiry, renew),
      failureMessage: () => latest.current.failureMessage(),
    });
    return { serverId, latest, editor };
  }, [serverId, agentId]);
  binding.latest.current = ports;
  const { editor } = binding;
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  useEffect(() => {
    if (!active) {
      editor.dispose();
      return;
    }
    editor.activate();
    return () => editor.dispose();
  }, [active, editor]);
  return { editor, state };
}
