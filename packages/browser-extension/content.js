(() => {
  const selection = window.getSelection();
  const quote = selection?.toString() ?? "";
  if (quote.length > 16000) throw new Error("Selection exceeds capture budget");
  let annotation;
  if (selection?.rangeCount && quote) {
    const range = selection.getRangeAt(0),
      rect = range.getBoundingClientRect();
    let element =
      range.startContainer.nodeType === Node.ELEMENT_NODE
        ? range.startContainer
        : range.startContainer.parentElement;
    const path = [];
    while (element && element !== document.documentElement && path.length < 8) {
      const tag = element.tagName.toLowerCase();
      const siblings = Array.from(element.parentElement?.children ?? []).filter(
        (sibling) => sibling.tagName === element.tagName,
      );
      path.unshift(`${tag}:nth-of-type(${siblings.indexOf(element) + 1})`);
      element = element.parentElement;
    }
    annotation = {
      selector: path.join(" > "),
      text: quote.slice(0, 8000),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    };
  }
  return {
    url: location.href,
    title: document.title.slice(0, 1000),
    quote,
    viewport: { width: innerWidth, height: innerHeight },
    ...(annotation ? { annotation } : {}),
  };
})();
