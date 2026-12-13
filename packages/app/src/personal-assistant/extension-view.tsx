/* oxlint-disable react-perf/jsx-no-new-function-as-prop, react-perf/jsx-no-new-object-as-prop -- Validated UI15 forms bind declared actions to local values. */
/* oxlint-disable react/no-array-index-key, complexity -- Protocol arrays lack required IDs; a changed immutable view remounts its renderer. Branches follow the closed UI15 union. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Image, Linking, View, type DimensionValue } from "react-native";
import {
  PersonaViewSchema,
  assertBoundedJson,
  type PersonaViewView,
  type PersonaViewAction,
  type PersonaViewComponent,
  type PersonaViewFormulaTerm,
  type PersonaViewRowControl,
} from "@getpaseo/protocol/extension-compatibility";
import { Button, Card, Choices, Feedback, Input, Panel, Row, Text } from "./ui";
import { errorMessage } from "./rpc";
import {
  applySetAction,
  evalBindableBoolean,
  evalBindableString,
  evaluateActionValues,
  resolveItemBindings,
  validateModel,
} from "./view-model";
import { confirmDialog } from "@/utils/confirm-dialog";
import { HtmlPreview } from "../personal-experience/HtmlPreview";
import { ViewGraphic } from "./view-graphic";

export async function openViewUrl(raw: string) {
  const url = new URL(raw);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password)
    throw new Error("不安全的链接，未打开");
  await Linking.openURL(url.href);
}
function initialValues(view: PersonaViewView) {
  const values: Record<string, string> = {};
  for (const section of view.sections)
    for (const item of section.items) {
      if (
        (item.type === "field" || item.type === "composer" || item.type === "segmented") &&
        item.value !== undefined
      )
        values[item.name] = item.value;
    }
  return values;
}
export function ExtensionView({
  view: input,
  disabled,
  dispatch,
}: {
  view: PersonaViewView;
  disabled: boolean;
  dispatch(action: PersonaViewAction, values: Record<string, string>): Promise<void>;
}) {
  let view: PersonaViewView | undefined,
    invalid = "";
  try {
    assertBoundedJson(input, 256 * 1024);
    view = PersonaViewSchema.parse(input);
    validateModel(view.model);
  } catch (e) {
    invalid = errorMessage(e);
  }
  return view ? (
    <ValidatedView key={JSON.stringify(view)} view={view} disabled={disabled} dispatch={dispatch} />
  ) : (
    <Feedback error={invalid} />
  );
}
function ValidatedView({
  view,
  disabled,
  dispatch,
}: {
  view: PersonaViewView;
  disabled: boolean;
  dispatch(action: PersonaViewAction, values: Record<string, string>): Promise<void>;
}) {
  const [values, setValues] = useState(() => initialValues(view));
  const [model, setModel] = useState(view.model ?? {});
  const [pages, setPages] = useState<PersonaViewView[]>([view]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const page = pages.at(-1)!;
  const text = (v: unknown) => evalBindableString(v, model);
  const visible = (v: unknown) => v === undefined || evalBindableBoolean(v, model);
  const field = (name: string, value: string) => setValues((s) => ({ ...s, [name]: value }));
  const action = async (event: PersonaViewAction, extras: Record<string, string> = {}) => {
    if (disabled || locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (
        event.confirm &&
        !(await confirmDialog({
          title: event.confirm,
          message: event.confirm,
          confirmLabel: "确认",
          cancelLabel: "取消",
        }))
      )
        return;
      if (event.set) {
        const result = applySetAction(model, event.set);
        if (!result.ok) throw new Error(result.error);
        setModel(result.model);
      } else if (event.pop) setPages((s) => (s.length > 1 ? s.slice(0, -1) : s));
      else if (event.push?.page && view.pages?.[event.push.page])
        setPages((s) => [...s, view.pages![event.push!.page!]!].slice(-16));
      else if (event.open) await openViewUrl(event.open);
      else
        await dispatch(event, {
          ...(event.submit ? values : {}),
          ...evaluateActionValues(event.values, model),
          ...extras,
        });
    } catch (e) {
      if (mounted.current) setError(errorMessage(e));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const button = (title: string, event?: PersonaViewAction, extras: Record<string, string> = {}) =>
    event ? (
      <Button disabled={disabled || busy} onPress={() => action(event, extras)}>
        {title}
      </Button>
    ) : null;
  const link = (title: string, url: string) => (
    <Button
      disabled={busy}
      onPress={() => {
        void openViewUrl(url).catch((e) => setError(errorMessage(e)));
      }}
    >
      {title}
    </Button>
  );
  const image = (src: { url?: string; ref?: string; path?: string }, alt: string) =>
    src.url && src.url.startsWith("https://") ? (
      <Image
        accessibilityLabel={alt}
        source={{ uri: src.url }}
        style={{ width: 180, height: 120 }}
        resizeMode="contain"
      />
    ) : (
      <Text>
        {alt} · {src.ref ?? src.path ?? "无图片资源"}（源协议未提供资源下载地址）
      </Text>
    );
  const control = (c: PersonaViewRowControl) => (
    <Row>
      <Input
        label={c.name}
        disabled={disabled || !!c.disabled}
        value={values[c.name] ?? String(c.kind === "switch" ? !!c.on : (c.value ?? 0))}
        onChange={(v) => field(c.name, v)}
      />
      {button(c.display ?? "应用控制", c.action, {
        [c.name]: values[c.name] ?? String(c.value ?? c.on ?? ""),
      })}
    </Row>
  );
  const formula = (terms: PersonaViewFormulaTerm[]): ReactNode =>
    terms.map((t, i) => {
      let body: ReactNode = text(t.text);
      if (t.kind === "fraction")
        body = (
          <>
            ({formula(t.num ?? [])})/({formula(t.den ?? [])})
          </>
        );
      else if (t.kind === "group") body = <>({formula(t.children ?? [])})</>;
      return (
        <Text key={i}>
          {body}
          {t.sub && <Text>_{text(t.sub)}</Text>}
          {t.sup && <Text>^{text(t.sup)}</Text>}
        </Text>
      );
    });
  const render = (raw: PersonaViewComponent, i: number) => {
    if (!visible(raw.visible)) return null;
    const item = resolveItemBindings(
      raw as unknown as Record<string, unknown>,
      model,
    ) as unknown as PersonaViewComponent;
    let content: ReactNode;
    switch (item.type) {
      case "text":
      case "markdown":
        content = <Text>{text(item.text)}</Text>;
        break;
      case "metric":
        content = (
          <Text>
            {text(item.label)}：{text(item.value)} {text(item.detail)}
          </Text>
        );
        break;
      case "progress": {
        const ratio = Math.max(0, Math.min(1, Number(item.ratio)));
        content = (
          <View
            accessibilityRole="progressbar"
            accessibilityLabel={text(item.label)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={ratio * 100}
            accessibilityValue={{ min: 0, max: 100, now: ratio * 100 }}
          >
            <Text>
              {text(item.label)} · {Math.round(ratio * 100)}% {text(item.detail)}
            </Text>
            <View style={{ height: 8, backgroundColor: "#ccc" }}>
              <View
                style={{
                  height: 8,
                  width: (ratio * 100 + "%") as DimensionValue,
                  backgroundColor: "#375bd2",
                }}
              />
            </View>
          </View>
        );
        break;
      }
      case "row":
        content = (
          <Card>
            <Text>
              {text(item.title)} {text(item.subtitle)} {text(item.value)} {text(item.badge?.text)}
            </Text>
            {item.avatar &&
              (item.avatar.url ? (
                image(item.avatar, item.avatar.text ?? "")
              ) : (
                <Text>{item.avatar.text}</Text>
              ))}
            {item.thumbnail && image(item.thumbnail, text(item.title))}
            {button(text(item.title), item.action)}
            {item.control && control(item.control)}
            {item.actions?.map((a, j) => (
              <View key={j}>{button(a.title, a.action)}</View>
            ))}
          </Card>
        );
        break;
      case "header":
        content = (
          <>
            <Text accessibilityRole="header">
              {item.title} {item.subtitle}
            </Text>
            {item.badges?.map((b, j) => (
              <Text key={j}>{text(b.text)}</Text>
            ))}
            {item.facts?.map((f, j) => (
              <Text key={j}>
                {f.label} {f.value}
              </Text>
            ))}
          </>
        );
        break;
      case "field":
        content =
          item.kind === "choice" || item.kind === "toggle" ? (
            <Choices
              label={item.label}
              value={values[item.name] ?? item.value ?? ""}
              values={
                item.choices?.map((c) => [c.value, c.title ?? c.value]) ?? [
                  ["false", "关闭"],
                  ["true", "开启"],
                ]
              }
              onChange={(v) => field(item.name, v)}
            />
          ) : (
            <Input
              label={item.label}
              disabled={disabled || busy}
              value={values[item.name] ?? item.value ?? ""}
              secret={item.kind === "secret"}
              multiline={item.kind === "multiline"}
              onChange={(v) => field(item.name, v)}
            />
          );
        break;
      case "button":
        content = button(item.title, item.action);
        break;
      case "link":
        content = link(item.title, item.url);
        break;
      case "segmented":
        content = (
          <Choices
            label={item.name}
            value={values[item.name] ?? item.value}
            values={item.choices.map((c) => [c.value, c.title ?? c.value])}
            onChange={(v) => {
              field(item.name, v);
              void action(item.action, { [item.name]: v });
            }}
          />
        );
        break;
      case "table":
        content = (
          <Card>
            <Row>
              {item.columns.map((c, j) => (
                <Text key={j}>{c.title}</Text>
              ))}
            </Row>
            {item.rows.map((r, j) => (
              <Row key={j}>
                {r.map((c, k) => (
                  <Text key={k}>{c}</Text>
                ))}
              </Row>
            ))}
            <Text>{item.caption}</Text>
          </Card>
        );
        break;
      case "code":
        content = (
          <Card>
            <Text>
              {item.path} {item.language}
            </Text>
            <Text selectable>{item.text}</Text>
            {button("加载更多代码", item.load)}
          </Card>
        );
        break;
      case "loading":
        content = <Text accessibilityRole="progressbar">{item.title ?? "正在加载…"}</Text>;
        break;
      case "empty":
        content = (
          <>
            <Text>
              {item.title} {item.detail}
            </Text>
            {item.button && button(item.button.title, item.button.action)}
          </>
        );
        break;
      case "divider":
        content = <View style={{ height: 1, backgroundColor: "#aaa" }} />;
        break;
      case "stat_grid":
        content = (
          <Row>
            {item.stats.map((s, j) => (
              <Card key={j}>
                <Text>
                  {text(s.label)}：{text(s.value)} {text(s.detail)}
                </Text>
              </Card>
            ))}
          </Row>
        );
        break;
      case "html":
        content = <HtmlPreview html={item.html} title={item.title ?? "扩展静态 HTML"} />;
        break;
      case "breadcrumb":
        content = (
          <Row>
            {item.crumbs.map((c, j) => (
              <View key={j}>{c.action ? button(c.title, c.action) : <Text>{c.title}</Text>}</View>
            ))}
          </Row>
        );
        break;
      case "file_tree":
        content = (
          <Card>
            {item.entries.map((e, j) => (
              <Row key={j}>
                <Text>
                  {e.kind === "dir" ? "/" : ""}
                  {e.path} {e.status}
                </Text>
                {button("打开 " + e.path, item.action, { path: e.path })}
                {e.kind === "dir" && button("展开 " + e.path, item.expand, { path: e.path })}
              </Row>
            ))}
          </Card>
        );
        break;
      case "diff":
        content = (
          <Card>
            <Text>
              {item.path} +{item.additions ?? 0} -{item.deletions ?? 0}
            </Text>
            {item.hunks?.map((h, j) => (
              <Text selectable key={j}>
                {h.header}
                {"\n"}
                {h.lines.join("\n")}
              </Text>
            ))}
            {item.threads?.map((t, j) => (
              <Card key={j}>
                <Text>
                  {t.side}:{t.line} {t.resolved ? "已解决" : "待解决"}
                </Text>
                {t.comments.map((c, k) => (
                  <Text key={k}>
                    {c.author}：{c.body}
                  </Text>
                ))}
                {button("解决线程", t.resolve, { thread: t.id ?? "" })}
                {button("回复线程", t.reply, { thread: t.id ?? "" })}
              </Card>
            ))}
            {button("加载差异", item.load)}
            {button("展开差异", item.expand)}
            {button("标记已读", item.mark_viewed)}
          </Card>
        );
        break;
      case "comment_thread":
        content = (
          <Card>
            <Text>
              {item.title} {item.resolved ? "已解决" : ""}
            </Text>
            {item.comments.map((c, j) => (
              <Text key={j}>
                {c.author} {c.at}：{c.body}
              </Text>
            ))}
            {button("回复", item.reply)}
          </Card>
        );
        break;
      case "composer":
        content = (
          <>
            <Input
              label={item.name}
              disabled={disabled || busy}
              multiline
              value={values[item.name] ?? item.value ?? ""}
              onChange={(v) => field(item.name, v)}
            />
            {item.buttons.map((b, j) => (
              <View key={j}>{button(b.title, { ...b.action, submit: true })}</View>
            ))}
          </>
        );
        break;
      case "image":
        content = (
          <>
            {image(item.src, item.alt)}
            <Text>{item.caption}</Text>
          </>
        );
        break;
      case "grid":
      case "carousel":
        content = (
          <Row>
            {item.tiles.map((t, j) => (
              <Card key={t.key ?? j}>
                {t.image && image(t.image, t.title)}
                <Text>
                  {t.title} {t.subtitle} {t.value}
                </Text>
                {button(t.title, t.action)}
                {t.control && control(t.control)}
                {t.actions?.map((a, k) => (
                  <View key={k}>{button(a.title, a.action)}</View>
                ))}
              </Card>
            ))}
          </Row>
        );
        break;
      case "cell_strip":
      case "matrix_grid":
        content = (
          <>
            <Text>{text(item.title)}</Text>
            {item.type === "matrix_grid" && <Text>{item.col_labels?.map(text).join(" · ")}</Text>}
            <Row>
              {item.cells.map((c, j) => (
                <Card key={c.id ?? j}>
                  <Text>
                    {text(c.label)}：{text(c.value)}
                  </Text>
                </Card>
              ))}
            </Row>
          </>
        );
        break;
      case "formula":
        content = (
          <>
            <Text>{text(item.title)}</Text>
            <Row>{formula(item.terms)}</Row>
            <Text>{text(item.caption)}</Text>
          </>
        );
        break;
      case "control_bar":
        content =
          item.kind === "pills" ? (
            <Choices
              label={item.label ?? item.bind}
              value={String(model[item.bind] ?? "")}
              values={item.options?.map((o) => [String(o.value), o.label]) ?? []}
              onChange={(v) => {
                const option = item.options?.find((o) => String(o.value) === v);
                const result = applySetAction(model, { [item.bind]: option?.value ?? v });
                if (result.ok) setModel(result.model);
                else setError(result.error);
              }}
            />
          ) : (
            <Input
              label={item.label ?? item.bind}
              value={String(model[item.bind] ?? item.min ?? 0)}
              onChange={(v) => {
                const n = Number(v);
                if (
                  !Number.isFinite(n) ||
                  n < (item.min ?? -Infinity) ||
                  n > (item.max ?? Infinity)
                )
                  return;
                const result = applySetAction(model, { [item.bind]: n });
                if (result.ok) setModel(result.model);
                else setError(result.error);
              }}
            />
          );
        break;
      case "chart":
      case "diagram":
      case "graph":
      case "map":
      case "scene":
        content = (
          <>
            <ViewGraphic item={item} />
            {item.type === "graph" &&
              item.nodes.map((n, j) => <View key={j}>{button(n.title, n.action)}</View>)}
            {item.type === "map" && (
              <>
                {item.markers?.map((m, j) => (
                  <View key={j}>
                    <Text>
                      {m.label} {m.lat},{m.lon} {m.detail}
                    </Text>
                    {button(m.label, m.action)}
                  </View>
                ))}
                {item.links?.map((l, j) => (
                  <View key={j}>{link(l.title, l.url)}</View>
                ))}
              </>
            )}
            {item.type === "scene" &&
              item.pins?.map((p, j) => <View key={j}>{button(p.label, p.action)}</View>)}
          </>
        );
        break;
      default: {
        const exhaustive: never = item;
        content = <Text>{String(exhaustive)}</Text>;
      }
    }
    return <View key={raw.key ?? i}>{content}</View>;
  };
  return (
    <Panel title={page.title ?? "扩展界面"}>
      {pages.length > 1 && (
        <Button onPress={() => setPages((s) => s.slice(0, -1))}>返回上一页</Button>
      )}
      {page.search && (
        <>
          <Input
            label={page.search.placeholder ?? "搜索扩展"}
            value={values.search ?? page.search.value ?? ""}
            onChange={(v) => field("search", v)}
          />
          {button("搜索", page.search.action, { search: values.search ?? "" })}
        </>
      )}
      {page.tabs && (
        <Choices
          label={page.tabs.name}
          value={values[page.tabs.name] ?? page.tabs.value}
          values={page.tabs.items.map((t) => [t.value, t.title ?? t.value])}
          onChange={(v) => {
            field(page.tabs!.name, v);
            void action(page.tabs!.action, { [page.tabs!.name]: v });
          }}
        />
      )}
      {page.filter && (
        <Choices
          label={page.filter.title ?? page.filter.name}
          value={values[page.filter.name] ?? page.filter.value}
          values={page.filter.choices.map((c) => [c.value, c.title ?? c.value])}
          onChange={(v) => {
            field(page.filter!.name, v);
            void action(page.filter!.action, { [page.filter!.name]: v });
          }}
        />
      )}
      {page.sections
        .filter((s) => visible(s.visible))
        .map((s, i) => (
          <Card key={s.key ?? i}>
            {s.title && <Text accessibilityRole="header">{s.title}</Text>}
            {s.items.map(render)}
            {s.footer && <Text>{s.footer}</Text>}
            {s.more && button(s.more.title ?? "更多", s.more.action)}
            {s.link && button(s.link.title, s.link.action)}
          </Card>
        ))}
      {page.review && (
        <>
          <Input
            label={page.review.name}
            multiline
            value={values[page.review.name] ?? ""}
            onChange={(v) => field(page.review!.name, v)}
          />
          {page.review.buttons.map((b, i) => (
            <View key={i}>{button(b.title, { ...b.action, submit: true })}</View>
          ))}
          {button("放弃审阅", page.review.discard)}
        </>
      )}
      <Feedback error={error} busy={busy} />
    </Panel>
  );
}
