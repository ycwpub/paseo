export function staticHtmlDocument(html: string): string {
  const document = new DOMParser().parseFromString(html, "text/html");
  const allowed = new Set([
    "P",
    "DIV",
    "SPAN",
    "H1",
    "H2",
    "H3",
    "H4",
    "UL",
    "OL",
    "LI",
    "TABLE",
    "TBODY",
    "THEAD",
    "TR",
    "TD",
    "TH",
    "STRONG",
    "EM",
    "B",
    "I",
    "BR",
    "HR",
    "PRE",
    "CODE",
    "BLOCKQUOTE",
  ]);
  for (const node of document.body.querySelectorAll("*")) {
    if (!allowed.has(node.tagName)) {
      node.remove();
      continue;
    }
    for (const attribute of node.getAttributeNames()) node.removeAttribute(attribute);
  }
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'none'; form-action 'none'">${document.body.innerHTML}`;
}
