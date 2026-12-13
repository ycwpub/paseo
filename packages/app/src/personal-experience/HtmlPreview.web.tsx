import { useMemo } from "react";
import { staticHtmlDocument } from "./html-safety.web";
const frameStyle = { width: "100%", height: 240, border: 0, background: "white" };
export function HtmlPreview({ html, title }: { html: string; title: string }) {
  const document = useMemo(() => staticHtmlDocument(html), [html]);
  return (
    <iframe
      title={title}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={document}
      style={frameStyle}
    />
  );
}
