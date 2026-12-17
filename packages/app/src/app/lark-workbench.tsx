import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { WorkbenchScreen } from "@/lark-workbench/screen";

export default function LarkWorkbenchRoute() {
  return (
    <HostRouteBootstrapBoundary>
      <WorkbenchScreen />
    </HostRouteBootstrapBoundary>
  );
}
