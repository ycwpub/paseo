(() => {
  const completion = Promise.withResolvers();
  let finished = false;
  globalThis.__paseoCapturePickerCancel?.();
  const host = document.createElement("div");
  host.id = "paseo-capture-picker";
  host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML =
    '<style>.bar{position:absolute;bottom:8px;right:8px;padding:12px;background:white;color:black;border:2px solid #234;pointer-events:auto;font:14px system-ui}.box{position:absolute;border:2px solid #1675c1;box-sizing:border-box;pointer-events:none}button{margin:4px}</style><div class="bar"><div>Click element; Shift-click multiple. Arrows: parent, child, siblings.</div><div>Enter: save. Escape: cancel. Space: interact with page.</div><button id="inspect">Inspect</button><button id="region">Region</button><button id="save">Save</button><button id="cancel">Cancel</button><div id="info"></div></div><div id="boxes"></div>';
  document.documentElement.append(host);
  let current = null,
    selected = new Set(),
    region = null,
    start = null,
    mode = "inspect",
    passthrough = false;
  const listeners = [];
  function listen(type, handler) {
    window.addEventListener(type, handler, true);
    listeners.push([type, handler]);
  }
  const own = (event) => event.composedPath().includes(host);
  const stop = (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const rectOf = (element) => {
    const r = element.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  };
  function redraw() {
    root.querySelector("#boxes").replaceChildren();
    const rects = region
      ? [region]
      : [...new Set([...selected, ...(current ? [current] : [])])].map(rectOf);
    for (const rect of rects) {
      const box = document.createElement("div");
      box.className = "box";
      box.style.cssText = `left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px`;
      root.querySelector("#boxes").append(box);
    }
    root.querySelector("#info").textContent = region
      ? `${Math.round(region.width)} x ${Math.round(region.height)}`
      : `${selected.size} selected; ${current?.tagName ?? "hover an element"}`;
  }
  function selector(element) {
    const parts = [];
    while (element && element !== document.documentElement && parts.length < 32) {
      const tag = element.tagName.toLowerCase();
      if (element.id && document.querySelectorAll(`#${CSS.escape(element.id)}`).length === 1) {
        parts.unshift(`#${CSS.escape(element.id)}`);
        break;
      }
      const siblings = [...(element.parentElement?.children ?? [])].filter(
        (s) => s.tagName === element.tagName,
      );
      parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(element) + 1})`);
      element = element.parentElement;
    }
    return parts.join(" > ").slice(0, 2048);
  }
  function finish(value) {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    for (const [type, handler] of listeners) window.removeEventListener(type, handler, true);
    host.remove();
    delete globalThis.__paseoCapturePickerCancel;
    completion.resolve(value);
  }
  function save() {
    const elements = [...selected].filter((element) => element.isConnected);
    if (!region && !elements.length) return;
    const annotations = elements.map((element) => ({
      selector: selector(element),
      text: (element.innerText ?? element.textContent ?? "").slice(0, 8000),
      rect: rectOf(element),
    }));
    const rects = region ? [region] : annotations.map((a) => a.rect);
    const x = Math.max(0, Math.min(...rects.map((r) => r.x))),
      y = Math.max(0, Math.min(...rects.map((r) => r.y)));
    const right = Math.min(innerWidth, Math.max(...rects.map((r) => r.x + r.width))),
      bottom = Math.min(innerHeight, Math.max(...rects.map((r) => r.y + r.height)));
    if (right <= x || bottom <= y) {
      root.querySelector("#info").textContent = "Selection is outside the viewport";
      return;
    }
    finish({
      url: location.href,
      title: document.title.slice(0, 1000),
      quote: "",
      annotations,
      crop: { x, y, width: right - x, height: bottom - y },
      viewport: { width: innerWidth, height: innerHeight },
    });
  }
  root.querySelector("#cancel").addEventListener("click", () => finish(null));
  root.querySelector("#save").addEventListener("click", save);
  root.querySelector("#region").addEventListener("click", () => {
    mode = "region";
    current = null;
    selected.clear();
    region = null;
    redraw();
  });
  root.querySelector("#inspect").addEventListener("click", () => {
    mode = "inspect";
    region = null;
    redraw();
  });
  listen("mousemove", (event) => {
    if (passthrough || own(event)) return;
    if (mode === "region" && start) {
      const x = Math.max(0, Math.min(innerWidth, event.clientX)),
        y = Math.max(0, Math.min(innerHeight, event.clientY));
      region = {
        x: Math.min(start.x, x),
        y: Math.min(start.y, y),
        width: Math.abs(x - start.x),
        height: Math.abs(y - start.y),
      };
    } else if (mode === "inspect")
      current = document.elementFromPoint(event.clientX, event.clientY);
    redraw();
  });
  listen("mousedown", (event) => {
    if (passthrough || own(event) || event.button !== 0) return;
    stop(event);
    if (mode === "region") start = { x: event.clientX, y: event.clientY };
  });
  listen("mouseup", (event) => {
    if (!passthrough && !own(event)) {
      start = null;
      stop(event);
    }
  });
  listen("click", (event) => {
    if (passthrough || own(event)) return;
    stop(event);
    if (mode !== "inspect") return;
    current = document.elementFromPoint(event.clientX, event.clientY);
    if (!current) return;
    if (event.shiftKey) {
      if (selected.has(current)) selected.delete(current);
      else if (selected.size < 16) selected.add(current);
    } else selected = new Set([current]);
    redraw();
  });
  function navigate(direction) {
    if (!current) return;
    const next = {
      parent: current.parentElement,
      child: current.firstElementChild,
      prev: current.previousElementSibling,
      next: current.nextElementSibling,
    }[direction];
    if (next && next !== host) {
      current = next;
      selected = new Set([next]);
      redraw();
    }
  }
  listen("keydown", (event) => {
    if (event.code === "Space" && !own(event)) {
      passthrough = true;
      stop(event);
      return;
    }
    if (event.key === "Escape") {
      stop(event);
      finish(null);
      return;
    }
    if (event.key === "Enter") {
      stop(event);
      save();
      return;
    }
    const direction = {
      ArrowUp: "parent",
      ArrowDown: "child",
      ArrowLeft: "prev",
      ArrowRight: "next",
    }[event.key];
    if (direction && !own(event)) {
      stop(event);
      navigate(direction);
    }
  });
  listen("keyup", (event) => {
    if (event.code === "Space") {
      passthrough = false;
      stop(event);
    }
  });
  listen("wheel", (event) => {
    if (!passthrough && !own(event) && mode === "inspect") {
      stop(event);
      navigate(event.deltaY < 0 ? "parent" : "child");
    }
  });
  const timer = setTimeout(() => finish(null), 120000);
  globalThis.__paseoCapturePickerCancel = () => finish(null);
  redraw();
  return completion.promise;
})();
