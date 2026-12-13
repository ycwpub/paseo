import { validateOffer } from "./client.js";
const el = (id) => document.getElementById(id);
const message = async (value) => {
  const reply = await chrome.runtime.sendMessage(value);
  if (!reply?.ok) throw new Error(reply?.error || "Browser worker unavailable");
  return reply.result;
};
async function refresh() {
  const state = await message({ type: "state" });
  el("drafts").replaceChildren();
  for (const draft of state.drafts) {
    const li = document.createElement("li");
    li.textContent = `${draft.title}: ${draft.selection || draft.annotation}`;
    const remove = document.createElement("button");
    remove.textContent = "Remove";
    remove.disabled = Boolean(state.attempt);
    remove.addEventListener("click", () =>
      action(async () => {
        await message({ type: "remove", id: draft.id });
      }),
    );
    li.append(remove);
    el("drafts").append(li);
  }
}
async function action(operation) {
  try {
    el("status").textContent = JSON.stringify(await operation()) || "Done";
    await refresh();
  } catch (error) {
    el("status").textContent = error.message;
  }
}
el("pair").addEventListener("click", () =>
  action(async () => {
    const value = el("offer").value;
    const offer = validateOffer(value);
    if (!(await chrome.permissions.request({ origins: [`${offer.endpoint}/*`] })))
      throw new Error("Host permission denied");
    return message({ type: "pair", offer: value });
  }),
);
el("capture").addEventListener("click", () =>
  action(async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab?.id) throw new Error("No active tab");
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      args: [el("annotation").value],
      func: (annotation) => {
        const url = new URL(location.href);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
          throw new Error("Unsupported page");
        return {
          id: crypto.randomUUID(),
          url: url.href,
          title: document.title.slice(0, 2048),
          selection: String(window.getSelection()).slice(0, 32000),
          annotation: annotation.slice(0, 16000),
          at: Date.now(),
        };
      },
    });
    const draft = result[0]?.result;
    if (!draft) throw new Error("No capture result");
    if (el("screenshot").checked) {
      draft.screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, {
        format: "jpeg",
        quality: 60,
      });
      if (draft.screenshot.length > 2 * 1024 * 1024)
        throw new Error("Screenshot too large; capture without image");
    }
    return message({ type: "queue", draft });
  }),
);
el("site").addEventListener("click", () =>
  action(async () => {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    return message({ type: "site-request", origin: new URL(tab.url).origin });
  }),
);
for (const type of ["send", "receipt", "revoke"])
  el(type).addEventListener("click", () =>
    action(() => message({ type, destination: el("destination").value })),
  );
refresh().catch((error) => {
  el("status").textContent = error.message;
});
