import { renderQr } from "./qr.js";
const element = (id) => document.getElementById(id);
let pollTimer;
async function send(action, data = {}) {
  const response = await chrome.runtime.sendMessage({ action, ...data });
  if (!response?.ok) throw new Error(response?.error ?? "Worker unavailable");
  return response.value;
}
async function render() {
  const state = await send("status");
  clearTimeout(pollTimer);
  element("login").hidden = !state.login;
  if (state.login) {
    element("qr").replaceChildren(renderQr(state.login.qr.rows));
    element("authorize").href = state.login.authorizationUrl;
    pollTimer = setTimeout(async () => {
      try {
        const result = await send("pollPairing");
        element("login-state").textContent = result.state;
        if (["denied", "voided", "expired"].includes(result.state))
          element("status").textContent = `Parent pairing ${result.state}`;
      } catch (error) {
        element("status").textContent = error.message;
      }
      await render();
    }, 1500);
  }
  element("identity").textContent = state.pairing
    ? `${state.pairing.ownerId} / ${state.pairing.scopeId} at ${state.pairing.endpoint}`
    : "Not paired";
  element("drafts").replaceChildren(
    ...state.drafts.map((draft) => {
      const item = document.createElement("li"),
        text = document.createElement("span"),
        button = document.createElement("button");
      text.textContent = `${draft.title}: ${draft.quote.slice(0, 100)} ${draft.screenshot ? "(screenshot)" : ""}`;
      button.textContent = "Remove";
      button.addEventListener("click", () => act(() => send("remove", { id: draft.id })));
      item.append(text, button);
      return item;
    }),
  );
}
async function act(action) {
  try {
    const value = await action();
    element("status").textContent =
      value?.status === "committed"
        ? `Committed ${value.draftIds.length} drafts; receipt ${value.batchId}`
        : "Saved locally";
    await render();
  } catch (error) {
    element("status").textContent = error.message;
  }
}
element("pair").addEventListener("submit", (event) => {
  event.preventDefault();
  void act(async () => {
    await send("pair", { endpoint: element("endpoint").value, token: element("token").value });
    element("token").value = "";
  });
});
element("capture").addEventListener("click", () =>
  act(() => send("capture", { note: element("note").value })),
);
element("screen").addEventListener("click", () =>
  act(() => send("capture", { note: element("note").value, screenshot: true })),
);
element("picker").addEventListener("click", () =>
  act(() => send("capture", { note: element("note").value, picker: true })),
);
element("start-pairing").addEventListener("click", () =>
  act(() => send("startPairing", { endpoint: element("endpoint").value })),
);
element("confirm-pairing").addEventListener("click", () =>
  act(() => send("confirmPairing", { number: element("number").value })),
);
element("cancel-pairing").addEventListener("click", () => act(() => send("cancelPairing")));
element("flush").addEventListener("click", () => act(() => send("flush")));
element("unpair").addEventListener("click", () => act(() => send("unpair")));
element("discard").addEventListener("click", () => {
  if (
    confirm(
      "Discard all local drafts, including any unknown upload attempt? This cannot undo an already committed batch.",
    )
  )
    void act(() => send("discard"));
});
void render().catch((error) => {
  element("status").textContent = error.message;
});
