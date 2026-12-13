import { request, pairingProof, validateOffer } from "./client.js";

// Only extension-origin messages are accepted; no web page content listener or external messaging permission.
let serial = Promise.resolve();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL("popup.html"))
    return false;
  const task = serial.then(() => handle(message));
  serial = task.catch(() => {});
  task.then(
    (result) => reply({ ok: true, result }),
    (error) => reply({ ok: false, error: error.message }),
  );
  return true;
});
async function handle(message) {
  if (JSON.stringify(message).length > 2200000) throw new Error("Browser message exceeds bounds");
  const state = await chrome.storage.local.get({
    connection: null,
    drafts: [],
    attempt: null,
  });
  if (message.type === "pair") {
    const offer = validateOffer(message.offer);
    const token = await request(offer.endpoint, "pair", null, await pairingProof(offer));
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token))
      throw new Error("Invalid pairing response");
    await chrome.storage.local.set({
      connection: { endpoint: offer.endpoint, token, tlsPin: offer.tlsPin },
      attempt: null,
    });
    return { paired: true };
  }
  if (message.type === "queue") {
    if (state.drafts.length >= 20) throw new Error("Local draft limit reached");
    if (
      !message.draft ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(message.draft.id) ||
      !["https:", "http:"].includes(new URL(message.draft.url).protocol)
    )
      throw new Error("Invalid capture");
    await chrome.storage.local.set({
      drafts: [...state.drafts, message.draft],
    });
    return { queued: state.drafts.length + 1 };
  }
  if (message.type === "state")
    return {
      paired: Boolean(state.connection),
      drafts: state.drafts,
      attempt: state.attempt,
    };
  if (message.type === "remove") {
    if (state.attempt) throw new Error("Reconcile the pending send before removing drafts");
    await chrome.storage.local.set({
      drafts: state.drafts.filter((d) => d.id !== message.id),
    });
    return null;
  }
  if (!state.connection) throw new Error("Pair with your Paseo host first");
  const { endpoint, token } = state.connection;
  if (message.type === "site-request")
    return request(endpoint, "site-request", token, { origin: message.origin });
  if (message.type === "revoke") {
    await request(endpoint, "revoke", token, {});
    await chrome.storage.local.set({ connection: null, attempt: null });
    return null;
  }
  if (message.type === "send") {
    return sendBatch(state, message);
  }
  if (message.type === "receipt") {
    if (!state.attempt) return null;
    const receipt = await request(endpoint, "receipt", token, { id: state.attempt.id });
    await settleReceipt(state, receipt);
    return receipt;
  }
  throw new Error("Unknown browser action");
}
async function settleReceipt(state, receipt) {
  if (receipt && ["completed", "rejected"].includes(receipt.state)) {
    const sent = new Set(state.attempt?.draftIds ?? []);
    await chrome.storage.local.set({
      attempt: null,
      drafts:
        receipt.state === "completed" ? state.drafts.filter((d) => !sent.has(d.id)) : state.drafts,
    });
  }
}
async function sendBatch(state, message) {
  const { endpoint, token } = state.connection;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(message.destination))
    throw new Error("Destination ID required");
  // Durable ID before dispatch. A lost response is queried, never submitted twice automatically.
  if (state.attempt) return request(endpoint, "receipt", token, { id: state.attempt.id });
  if (!state.drafts.length) throw new Error("No drafts to send");
  for (const draft of state.drafts) await request(endpoint, "capture", token, draft);
  const attempt = {
    id: crypto.randomUUID(),
    draftIds: state.drafts.map((d) => d.id),
    destination: message.destination,
  };
  await chrome.storage.local.set({ attempt });
  const receipt = await request(endpoint, "send", token, attempt);
  await settleReceipt({ ...state, attempt }, receipt);
  return receipt;
}
