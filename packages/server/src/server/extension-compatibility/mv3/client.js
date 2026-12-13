export function validateOffer(value) {
  const offer = JSON.parse(value);
  const challenge = JSON.parse(offer.challenge);
  const endpoint = new URL(offer.endpoint);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.origin !== offer.endpoint ||
    endpoint.username ||
    endpoint.password ||
    challenge.endpoint !== offer.endpoint ||
    challenge.id !== offer.id ||
    challenge.tlsPin !== offer.tlsPin ||
    !/^sha256:[a-f0-9]{64}$/.test(offer.tlsPin) ||
    challenge.expires !== offer.expires ||
    offer.expires <= Date.now() ||
    typeof offer.secret !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(offer.secret) ||
    value.length > 8192
  )
    throw new Error("Invalid or expired pairing offer");
  return offer;
}
const base64 = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
export async function pairingProof(offer) {
  const keys = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  return {
    offerId: offer.id,
    secret: offer.secret,
    publicKey: base64(await crypto.subtle.exportKey("spki", keys.publicKey)),
    signature: base64(
      await crypto.subtle.sign(
        "Ed25519",
        keys.privateKey,
        new TextEncoder().encode(offer.challenge),
      ),
    ),
  };
}
export async function request(endpoint, method, token, params) {
  if (new URL(endpoint).protocol !== "https:") throw new Error("Browser bridge requires HTTPS");
  const response = await fetch(`${endpoint}/_paseo/extensions/browser/${method}`, {
    method: "POST",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(10000),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(params),
  });
  if (!response.ok) throw new Error(`Browser bridge denied (${response.status})`);
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024) throw new Error("Browser bridge response exceeds bounds");
  return JSON.parse(text);
}
export function captureDocument(document, location, selection, annotation) {
  const url = new URL(location.href);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw new Error("This page cannot be captured");
  return {
    id: crypto.randomUUID(),
    url: url.href,
    title: document.title.slice(0, 2048),
    selection: String(selection).slice(0, 32000),
    annotation: annotation.slice(0, 16000),
    at: Date.now(),
  };
}
