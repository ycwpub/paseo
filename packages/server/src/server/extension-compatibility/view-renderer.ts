import {
  ExtensionViewSchema,
  PersonaViewActionSchema,
  assertBoundedJson,
} from "../../../../protocol/src/extension-compatibility.js";
import type {
  PersonaViewComponent,
  PersonaViewSection,
  PersonaViewAction,
} from "../../../../protocol/src/extension-compatibility.js";
import { validatePersonaView } from "./persona.js";
import {
  validateDataModel,
  resolveItemBindings,
  evalBindableBoolean,
  applySetAction,
  evaluateActionValues,
} from "./view-expr.js";

export interface ViewElement {
  textContent: string | null;
  setAttribute(name: string, value: string): void;
  append(child: ViewElement): void;
  addEventListener(type: string, listener: () => void): void;
}

export type PersonaComponentHosts<T> = {
  [K in PersonaViewComponent["type"]]: (
    item: Extract<PersonaViewComponent, { type: K }>,
    action: (action: PersonaViewAction) => Promise<void>,
  ) => T;
};
/** Exhaustive native renderer port: all UI15 components retain their exact typed payloads. */
export function renderPersonaView<T>(
  input: unknown,
  hosts: PersonaComponentHosts<T>,
  section: (section: PersonaViewSection, children: T[]) => T,
  dispatch: (action: PersonaViewAction, values: Record<string, string>) => Promise<void>,
) {
  const view = validatePersonaView(input);
  let model: Record<string, unknown> = view.model ?? {};
  const checked = validateDataModel(model);
  if (!checked.ok) throw new Error(checked.error);
  let tail: Promise<void> = Promise.resolve();
  const action = (value: PersonaViewAction) => {
    const next = tail.then(async () => {
      assertBoundedJson(value, 128 * 1024);
      value = PersonaViewActionSchema.parse(value);
      if (value.set) {
        if (value.reply || value.open || value.push || value.pop || value.confirm || value.submit)
          throw new Error("Local action cannot carry remote effects");
        const result = applySetAction(model, value.set);
        if (!result.ok) throw new Error(result.error);
        model = result.model;
      } else await dispatch(value, evaluateActionValues(value.values, model));
      return;
    });
    tail = next.catch(() => {});
    return next;
  };
  const snapshot = () =>
    view.sections
      .filter((s) => s.visible === undefined || evalBindableBoolean(s.visible, model, true))
      .map((s) =>
        section(
          s,
          s.items
            .filter(
              (i) =>
                !("visible" in i) ||
                i.visible === undefined ||
                evalBindableBoolean(i.visible, model, true),
            )
            .map((i) => {
              const item = resolveItemBindings(
                i as unknown as Record<string, unknown>,
                model,
              ) as unknown as PersonaViewComponent;
              const host = hosts[item.type] as (
                item: PersonaViewComponent,
                action: (action: PersonaViewAction) => Promise<void>,
              ) => T;
              if (typeof host !== "function")
                throw new Error(`Missing native UI15 host: ${item.type}`);
              return host(item, action);
            }),
        ),
      );
  return { snapshot, action, model: () => structuredClone(model) };
}
/** DOM-compatible renderer with an injected scoped action dispatcher, never HTML/script evaluation. */
export function renderExtensionView(
  input: unknown,
  document: { createElement(tag: string): ViewElement },
  dispatch: (contribution: string, method: string) => Promise<void>,
  onError: (error: unknown) => void,
): ViewElement {
  const view = ExtensionViewSchema.parse(input);
  const render = (node: typeof view): ViewElement => {
    const tag = {
      row: "div",
      column: "div",
      text: "span",
      input: "input",
      button: "button",
    }[node.kind];
    const element = document.createElement(tag);
    element.setAttribute("data-extension-kind", node.kind);
    if (node.id) element.setAttribute("data-extension-id", node.id);
    if (node.kind === "input") element.setAttribute("value", node.text ?? "");
    else if (node.text) element.textContent = node.text;
    if (node.action) {
      const action = node.action;
      let running = false;
      element.addEventListener("click", () => {
        if (running) return;
        running = true;
        element.setAttribute("aria-busy", "true");
        void dispatch(action.contribution, action.method)
          .catch(onError)
          .finally(() => {
            running = false;
            element.setAttribute("aria-busy", "false");
          });
      });
    }
    for (const child of node.children ?? []) element.append(render(child));
    return element;
  };
  return render(view);
}
