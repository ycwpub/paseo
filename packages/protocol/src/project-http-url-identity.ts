/** Browser-safe WHATWG host identity. Keeps IPv6 brackets and never folds IP families. */
export function canonicalProjectHttpHost(input: string): string | null {
  const host = input.trim();
  if (!host || /[\\/?#@%\s]/u.test(host)) return null;
  if (host.startsWith("[")) {
    if (!/^\[[^\]]+\]$/u.test(host)) return null;
  } else if (/[:[\]]/u.test(host)) {
    return null;
  }
  try {
    const url = new URL(`http://${host}/`);
    // Check after IDNA conversion, which also maps Unicode dots and fullwidth '*'.
    if (url.hostname.endsWith("..")) return null;
    const canonical = url.hostname.toLowerCase().replace(/\.$/u, "");
    if (canonical === "*" && host !== "*") return null;
    return canonical || null;
  } catch {
    return null;
  }
}

/** Input is canonical. Restrictive candidates only; never use for allow or TLS identity. */
export function projectHttpDenyHostAliases(host: string): readonly string[] {
  if (/^\d+\.\d+\.\d+\.\d+$/u.test(host)) {
    const [a, b, c, d] = host.split(".").map(Number) as [number, number, number, number];
    return [host, `[::ffff:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}]`];
  }
  const mapped = /^\[::ffff:([0-9a-f]+):([0-9a-f]+)\]$/u.exec(host);
  if (!mapped) return [host];
  const high = Number.parseInt(mapped[1]!, 16);
  const low = Number.parseInt(mapped[2]!, 16);
  return [host, `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`];
}

/** One RFC 3986 unreserved ASCII view. Reserved escapes and query bytes stay untouched. */
export function projectHttpUnreservedPath(path: string): string {
  return path.replace(/%([0-9a-f]{2})/giu, (escape, hex: string) => {
    const character = String.fromCharCode(Number.parseInt(hex, 16));
    return /^[a-z0-9._~-]$/iu.test(character) ? character : escape;
  });
}
