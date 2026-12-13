export function cleanUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol))
    throw new Error("Only HTTP pages can be captured");
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  if (url.href.length > 2048) throw new Error("Page URL exceeds capture budget");
  return url.href;
}
function localEndpoint(value) {
  const url = new URL(value);
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw new Error("Pairing requires a credential-free loopback HTTP endpoint");
  return url.origin;
}
const codepoints = (value) => Array.from(value).length;
const textSize = (draft) =>
  codepoints(draft.quote) +
  codepoints(draft.note) +
  codepoints(draft.annotation?.text ?? "") +
  (draft.annotations ?? []).reduce((sum, annotation) => sum + codepoints(annotation.text), 0);
function validateAnnotation(a) {
  if (
    typeof a.selector !== "string" ||
    a.selector.length > 2048 ||
    typeof a.text !== "string" ||
    a.text.length > 8000 ||
    !a.rect ||
    !["x", "y", "width", "height"].every((key) => Number.isFinite(a.rect[key])) ||
    a.rect.width < 0 ||
    a.rect.height < 0
  )
    throw new Error("Invalid annotation");
  return { selector: a.selector, text: a.text, rect: { ...a.rect } };
}
function validateScreenshot(s) {
  if (
    !["image/png", "image/jpeg"].includes(s.mediaType) ||
    typeof s.data !== "string" ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(s.data) ||
    s.data.length % 4 ||
    (s.data.length * 3) / 4 > 1_000_000
  )
    throw new Error("Screenshot exceeds format or size budget");
  return { mediaType: s.mediaType, data: s.data };
}
function validateDraft(input) {
  if (
    !input ||
    typeof input.id !== "string" ||
    !input.id ||
    input.id.length > 256 ||
    !Number.isSafeInteger(input.createdAt) ||
    input.createdAt < 0
  )
    throw new Error("Invalid draft identity");
  for (const [field, limit] of [
    ["title", 1000],
    ["quote", 16000],
    ["note", 16000],
  ])
    if (typeof input[field] !== "string" || input[field].length > limit)
      throw new Error(`Invalid ${field} budget`);
  const draft = {
    id: input.id,
    url: cleanUrl(input.url),
    title: input.title,
    quote: input.quote,
    note: input.note,
    createdAt: input.createdAt,
  };
  if (input.annotation) draft.annotation = validateAnnotation(input.annotation);
  if (input.annotations) {
    if (!Array.isArray(input.annotations) || input.annotations.length > 16)
      throw new Error("Too many element annotations");
    draft.annotations = input.annotations.map(validateAnnotation);
  }
  if (input.screenshot) draft.screenshot = validateScreenshot(input.screenshot);
  if (textSize(draft) > 16000) throw new Error("Draft text exceeds batch budget");
  return draft;
}
const empty = () => ({
  drafts: [],
  receipts: [],
  pairing: null,
  login: null,
  binding: null,
  pending: null,
});
const binding = (pairing) => JSON.stringify([pairing.endpoint, pairing.ownerId, pairing.scopeId]);

/** One service worker serializes all mutations. A frozen attempt survives any worker lifetime. */
export class CaptureQueue {
  constructor(storage, transport = (url, options) => fetch(url, options)) {
    this.storage = storage;
    this.transport = transport;
    this.tail = Promise.resolve();
  }
  run(action) {
    const result = this.tail
      .catch(() => {})
      .then(async () => action((await this.storage.get()) ?? empty()));
    this.tail = result;
    return result;
  }
  async request(pairing, path, body) {
    const response = await this.transport(
      `${pairing.endpoint}/api/connector-runtime/browser/${path}`,
      {
        method: body ? "POST" : "GET",
        redirect: "error",
        signal: AbortSignal.timeout(15000),
        headers: {
          ...(pairing.token ? { authorization: `Bearer ${pairing.token}` } : {}),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
    );
    if (!response.ok) throw new Error(`Parent HTTP ${response.status}; drafts retained`);
    let size = 0;
    const chunks = [],
      reader = response.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 64000) throw new Error("Parent response exceeds budget");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async bind(state, endpoint, token) {
    endpoint = localEndpoint(endpoint);
    if (typeof token !== "string" || !token || token.length > 8192 || /[\r\n]/.test(token))
      throw new Error("Invalid parent bearer offer");
    const identity = await this.request({ endpoint, token }, "identity");
    if (
      identity.capability !== "connector_browser_v1" ||
      typeof identity.ownerId !== "string" ||
      !identity.ownerId ||
      typeof identity.scopeId !== "string" ||
      !identity.scopeId
    )
      throw new Error("Parent identity is not a capture capability");
    const pairing = { endpoint, token, ownerId: identity.ownerId, scopeId: identity.scopeId };
    if (
      (state.drafts.length || state.pending) &&
      state.binding &&
      state.binding !== binding(pairing)
    )
      throw new Error("Existing drafts belong to another pairing; discard them explicitly first");
    state.pairing = pairing;
    state.binding = binding(pairing);
    state.login = null;
    await this.storage.set(state);
    return { endpoint, ownerId: identity.ownerId, scopeId: identity.scopeId };
  }
  pair(endpoint, token) {
    return this.run((state) => this.bind(state, endpoint, token));
  }
  startPairing(endpoint) {
    return this.run(async (state) => {
      endpoint = localEndpoint(endpoint);
      const challenge = await this.request({ endpoint }, "pairing/start", {
        name: "Paseo Capture",
      });
      if (
        typeof challenge.id !== "string" ||
        !challenge.id ||
        challenge.id.length > 256 ||
        typeof challenge.secret !== "string" ||
        !challenge.secret ||
        challenge.secret.length > 8192
      )
        throw new Error("Invalid parent pairing challenge");
      if (!Number.isSafeInteger(challenge.expiresAt) || challenge.expiresAt <= Date.now())
        throw new Error("Parent pairing challenge expired");
      const url = new URL(challenge.authorizationUrl);
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.href.length > 2048 ||
        decodeURIComponent(url.href).includes(challenge.secret)
      )
        throw new Error("Invalid public authorization URL");
      const rows = challenge.qr?.rows;
      if (
        !Array.isArray(rows) ||
        rows.length < 1 ||
        rows.length > 177 ||
        rows.some(
          (row) => typeof row !== "string" || row.length !== rows.length || !/^[01]+$/.test(row),
        )
      )
        throw new Error("Parent did not provide a valid QR matrix");
      state.login = { ...challenge, endpoint };
      await this.storage.set(state);
      return this.publicLogin(state.login);
    });
  }
  publicLogin(login) {
    if (!login) return null;
    return { authorizationUrl: login.authorizationUrl, expiresAt: login.expiresAt, qr: login.qr };
  }
  finishPairing(number) {
    return this.run(async (state) => {
      const login = state.login;
      if (!login) throw new Error("No parent pairing challenge");
      if (login.expiresAt <= Date.now()) {
        state.login = null;
        await this.storage.set(state);
        throw new Error("Parent pairing challenge expired");
      }
      if (number !== undefined && (typeof number !== "string" || !/^\d{6}$/.test(number)))
        throw new Error("Enter the six-digit confirmation number");
      const result = await this.request(
        { endpoint: login.endpoint },
        `pairing/${number === undefined ? "poll" : "confirm"}`,
        { id: login.id, secret: login.secret, ...(number === undefined ? {} : { number }) },
      );
      if (result.state === "approved") {
        await this.bind(state, login.endpoint, result.token);
      } else if (["denied", "voided", "expired"].includes(result.state)) {
        state.login = null;
        await this.storage.set(state);
      } else if (!["pending", "scanned", "confirm"].includes(result.state)) {
        throw new Error("Invalid parent pairing state");
      }
      return { state: result.state };
    });
  }
  pollPairing() {
    return this.finishPairing();
  }
  confirmPairing(number) {
    return this.finishPairing(number);
  }
  cancelPairing() {
    return this.run(async (state) => {
      state.login = null;
      await this.storage.set(state);
    });
  }
  unpair() {
    return this.run(async (state) => {
      state.pairing = null;
      state.login = null;
      await this.storage.set(state);
    });
  }
  status() {
    return this.run(async (state) => ({
      drafts: state.drafts,
      pending: state.pending?.batchId ?? null,
      receipts: state.receipts,
      login: this.publicLogin(state.login),
      pairing: state.pairing
        ? {
            endpoint: state.pairing.endpoint,
            ownerId: state.pairing.ownerId,
            scopeId: state.pairing.scopeId,
          }
        : null,
    }));
  }
  add(input) {
    return this.run(async (state) => {
      if (!state.pairing) throw new Error("Pair with the parent before capturing");
      if (state.drafts.length >= 200) throw new Error("Draft queue is full");
      const draft = validateDraft(input);
      if (state.drafts.some((entry) => entry.id === draft.id))
        throw new Error("Duplicate draft identifier");
      state.drafts.push(draft);
      await this.storage.set(state);
      return draft.id;
    });
  }
  remove(id) {
    return this.run(async (state) => {
      if (state.pending?.drafts.some((draft) => draft.id === id))
        throw new Error("Draft is frozen in an upload attempt");
      state.drafts = state.drafts.filter((draft) => draft.id !== id);
      await this.storage.set(state);
    });
  }
  discard() {
    return this.run(async (state) => {
      state.drafts = [];
      state.pending = null;
      state.binding = state.pairing ? binding(state.pairing) : null;
      await this.storage.set(state);
    });
  }
  flush() {
    return this.run(async (state) => {
      if (!state.pairing) throw new Error("Parent is not paired");
      if (!state.pending) {
        const drafts = [];
        let text = 0,
          screenshots = 0;
        for (const draft of state.drafts) {
          const size = textSize(draft);
          if (
            drafts.length === 20 ||
            text + size > 16000 ||
            screenshots + Number(Boolean(draft.screenshot)) > 4
          )
            break;
          drafts.push(draft);
          text += size;
          screenshots += Number(Boolean(draft.screenshot));
        }
        if (!drafts.length) throw new Error("No drafts to upload");
        state.pending = { batchId: crypto.randomUUID(), drafts };
        await this.storage.set(state);
      }
      const receipt = await this.request(state.pairing, "batches", state.pending);
      const expected = state.pending.drafts.map((draft) => draft.id).sort();
      if (
        receipt.batchId !== state.pending.batchId ||
        receipt.status !== "committed" ||
        !Number.isSafeInteger(receipt.committedAt) ||
        receipt.committedAt < 0 ||
        !Array.isArray(receipt.draftIds) ||
        JSON.stringify([...receipt.draftIds].sort()) !== JSON.stringify(expected)
      )
        throw new Error("Invalid committed receipt; drafts retained");
      state.drafts = state.drafts.filter((draft) => !expected.includes(draft.id));
      state.receipts = [...state.receipts, receipt].slice(-100);
      state.pending = null;
      await this.storage.set(state);
      return receipt;
    });
  }
}
