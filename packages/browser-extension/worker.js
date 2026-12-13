import { CaptureQueue } from "./core.js";
import { cropScreenshot } from "./crop.js";

// local storage is never available to page scripts or injected capture code.
const ready = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
const queue = new CaptureQueue({
  async get() {
    await ready;
    return (await chrome.storage.local.get("captureQueue")).captureQueue;
  },
  async set(state) {
    await ready;
    await chrome.storage.local.set({ captureQueue: state });
  },
});
async function capture(note, screenshot, picker = false, selectedTab, selectionText) {
  if (!(await queue.status()).pairing) throw new Error("Pair with the parent before capturing");
  const tab = selectedTab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (!tab?.id || !tab.url?.startsWith("http")) throw new Error("Select an HTTP page first");
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: [picker ? "picker.js" : "content.js"],
  });
  if (!result?.result) throw new Error("Page capture did not return data");
  const draft = { ...result.result, id: crypto.randomUUID(), note, createdAt: Date.now() };
  if (selectionText !== undefined && draft.quote !== selectionText) {
    draft.quote = selectionText;
    delete draft.annotation;
  }
  const assertTab = async () => {
    const [active] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
    if (active?.id !== tab.id || active.url !== tab.url)
      throw new Error("Page changed during capture; nothing saved");
  };
  await assertTab();
  if (picker) screenshot = true;
  if (screenshot) {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
      format: "jpeg",
      quality: 45,
    });
    const match = /^data:image\/jpeg;base64,(.+)$/.exec(dataUrl);
    if (!match) throw new Error("Screenshot capture did not return JPEG");
    await assertTab();
    const rect = draft.crop ?? draft.annotation?.rect;
    draft.screenshot = rect
      ? await cropScreenshot(dataUrl, rect, draft.viewport)
      : { mediaType: "image/jpeg", data: match[1] };
  }
  return queue.add(draft);
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html"))
    return false;
  const actions = {
    pair: () => queue.pair(message.endpoint, message.token),
    startPairing: () => queue.startPairing(message.endpoint),
    pollPairing: () => queue.pollPairing(),
    confirmPairing: () => queue.confirmPairing(message.number),
    cancelPairing: () => queue.cancelPairing(),
    unpair: () => queue.unpair(),
    status: () => queue.status(),
    flush: () => queue.flush(),
    remove: () => queue.remove(message.id),
    discard: () => queue.discard(),
    capture: () =>
      capture(message.note ?? "", Boolean(message.screenshot), Boolean(message.picker)),
  };
  if (!Object.hasOwn(actions, message.action)) return false;
  void actions[message.action]()
    .then((value) => respond({ ok: true, value }))
    .catch((error) => respond({ ok: false, error: error.message }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "paseo-selection",
      title: "Save selection to Paseo drafts",
      contexts: ["selection"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
    chrome.contextMenus.create({
      id: "paseo-picker",
      title: "Pick elements or region for Paseo",
      contexts: ["page"],
      documentUrlPatterns: ["http://*/*", "https://*/*"],
    });
  });
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!["paseo-selection", "paseo-picker"].includes(info.menuItemId) || !tab) return;
  void capture("", false, info.menuItemId === "paseo-picker", tab, info.selectionText)
    .then(() => chrome.action.setBadgeText({ text: "" }))
    .catch((error) => {
      void chrome.action.setBadgeText({ text: "ERR" });
      void chrome.action.setTitle({ title: `Paseo Capture: ${error.message}` });
    });
});
