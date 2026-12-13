// Preserve the existing early polyfills, splash and router registration before native startup.
// oxlint-disable-next-line import/no-unassigned-import
import "../../index";
import { installNativeHost } from "./native-host-config";
installNativeHost();
