import { afterEach, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { ThemesState } from "../../shared/creative.js";
import { themesWatch } from "../../shared/creative.js";
import { ThemeStore } from "./themes.js";
import { contributeCreativeThemes } from "../../client/creative.js";
import { buildTheme } from "./themes.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

it("registers persisted themes in two native host pickers, updates revisions and cleans up", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "creative-client-"));
  directories.push(dir);
  const store = new ThemeStore(path.join(dir, "themes.json"));
  const first = await store.save({ name: "原生主题", appearance: "dark" });
  const initial = await new ThemeStore(path.join(dir, "themes.json")).state();
  const fixture = () => {
    const registered = new Map<string, Parameters<PluginClientContext["addTheme"]>[0]>();
    let deliver: (state: ThemesState) => void = () => {};
    let releases = 0,
      removes = 0;
    const client: Pick<PluginClientContext, "subscribe" | "addTheme"> = {
      addTheme(theme) {
        expect(registered.has(theme.id)).toBe(false);
        registered.set(theme.id, theme);
        return () => {
          registered.delete(theme.id);
          removes++;
        };
      },
      subscribe(contract, _, onEvent) {
        expect(contract).toBe(themesWatch);
        deliver = onEvent as (state: ThemesState) => void;
        const unsubscribe = store.subscribe(deliver);
        queueMicrotask(() => deliver(initial));
        return Object.assign(
          () => {
            unsubscribe();
            releases++;
          },
          {
            ready: Promise.resolve(),
            release: async () => {
              unsubscribe();
              releases++;
            },
          },
        );
      },
    };
    const stop = contributeCreativeThemes(client);
    return {
      registered,
      deliver: (state: ThemesState) => deliver(state),
      stop,
      counters: () => ({ releases, removes }),
    };
  };
  const a = fixture(),
    b = fixture();
  await Promise.resolve();
  expect(a.registered.get(first.id)).toMatchObject({ name: first.name, colors: first.colors });
  const second = await store.save({ name: "浅色", appearance: "light" });
  expect(a.registered.size).toBe(2);
  expect(b.registered.size).toBe(2);
  await store.save({
    id: first.id,
    name: "已编辑",
    appearance: "dark",
    colors: { background: "#111111" },
  });
  expect(a.registered.get(first.id)?.name).toBe("已编辑");
  a.deliver(initial);
  expect(a.registered.size).toBe(2);
  expect(a.registered.get(first.id)?.name).toBe("已编辑");
  await store.delete(second.id);
  expect(a.registered.size).toBe(1);
  expect(b.registered.size).toBe(1);
  a.stop();
  a.stop();
  expect(a.counters().releases).toBe(1);
  expect(a.registered.size).toBe(0);
  await store.save({ name: "仍在线", appearance: "dark" });
  expect(a.registered.size).toBe(0);
  expect(b.registered.size).toBe(2);
  b.stop();
  expect(b.registered.size).toBe(0);
});

it("does not discard existing registrations for preference-only commits", async () => {
  let deliver: (state: ThemesState) => void = () => {};
  let registered = 0,
    removed = 0;
  const client: Pick<PluginClientContext, "subscribe" | "addTheme"> = {
    addTheme() {
      registered++;
      return () => {
        removed++;
      };
    },
    subscribe(_, __, onEvent) {
      deliver = onEvent as (state: ThemesState) => void;
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
  };
  const dir = await mkdtemp(path.join(tmpdir(), "creative-client-"));
  directories.push(dir);
  const store = new ThemeStore(path.join(dir, "themes.json"));
  const theme = await store.save({ name: "稳定", appearance: "dark" });
  const stop = contributeCreativeThemes(client);
  deliver(await store.state());
  await store.preferences({ mode: "dark", darkId: theme.id });
  deliver(await store.state());
  expect(registered).toBe(1);
  expect(removed).toBe(0);
  stop();
  expect(removed).toBe(1);
});

it("refreshes the contribution when only a stored semantic token changes", () => {
  let deliver: (state: ThemesState) => void = () => {};
  const contributions: Parameters<PluginClientContext["addTheme"]>[0][] = [];
  let removed = 0;
  const client: Pick<PluginClientContext, "subscribe" | "addTheme"> = {
    addTheme(contribution) {
      contributions.push(contribution);
      return () => {
        removed++;
      };
    },
    subscribe(_, __, onEvent) {
      deliver = onEvent as (state: ThemesState) => void;
      return Object.assign(() => {}, { ready: Promise.resolve(), release: async () => {} });
    },
  };
  const theme = buildTheme({ name: "Token edits", appearance: "dark" });
  const stop = contributeCreativeThemes(client);
  const state: ThemesState = { revision: 1, themes: [theme], preferences: { mode: "dark" } };
  deliver(state);
  deliver({
    ...state,
    revision: 2,
    themes: [{ ...theme, tokens: { ...theme.tokens, bgElevated: "#123456" } }],
  });
  expect(contributions).toHaveLength(2);
  expect(contributions[1]?.colors.elevated).toBe("#123456");
  expect(removed).toBe(1);
  stop();
  expect(removed).toBe(2);
});
