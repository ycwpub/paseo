/** Render only a bounded matrix supplied by the parent's authorization scheme. */
export function renderQr(rows) {
  if (
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 177 ||
    rows.some(
      (row) => typeof row !== "string" || row.length !== rows.length || !/^[01]+$/.test(row),
    )
  )
    throw new Error("Invalid parent QR matrix");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${rows.length + 8} ${rows.length + 8}`);
  svg.setAttribute("width", "184");
  svg.setAttribute("height", "184");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Parent authorization QR code");
  svg.setAttribute("shape-rendering", "crispEdges");
  const background = document.createElementNS(svg.namespaceURI, "rect");
  background.setAttribute("width", "100%");
  background.setAttribute("height", "100%");
  background.setAttribute("fill", "white");
  const path = document.createElementNS(svg.namespaceURI, "path");
  const cells = [];
  rows.forEach((row, y) =>
    [...row].forEach((cell, x) => {
      if (cell === "1") cells.push(`M${x + 4} ${y + 4}h1v1h-1z`);
    }),
  );
  path.setAttribute("d", cells.join(""));
  path.setAttribute("fill", "black");
  svg.append(background, path);
  return svg;
}
