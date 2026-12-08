import { getDesktopHost, type DesktopBrowserBridge } from "../host";
import type { BrowserWebviewProfileHost } from "./resident-webviews";

function isAttachedBrowserBridge(
  browser: DesktopBrowserBridge | undefined,
): browser is DesktopBrowserBridge & BrowserWebviewProfileHost {
  return (
    browser !== undefined &&
    typeof browser.profilePartition === "string" &&
    browser.profilePartition.startsWith("persist:") &&
    typeof browser.registerAttachedBrowser === "function"
  );
}

export async function prepareBrowserWorkspaceEgress(
  input: Parameters<NonNullable<DesktopBrowserBridge["prepareEgress"]>>[0],
  browser = getDesktopHost()?.browser,
): Promise<BrowserWebviewProfileHost> {
  if (!isAttachedBrowserBridge(browser)) {
    throw new Error("Electron browser profile bridge is unavailable");
  }
  if (!browser.prepareEgress) return browser;
  const profilePartition = await browser.prepareEgress(input);
  return { profilePartition, registerAttachedBrowser: browser.registerAttachedBrowser };
}
