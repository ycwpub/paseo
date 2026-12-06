// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { APP_SETTINGS_KEY, useAppSettings } from "./index";
import { APP_SETTINGS_QUERY_KEY } from "./storage";

// Exercise the installed web implementation, not Vitest's in-memory native adapter.
vi.mock("@react-native-async-storage/async-storage", async () => {
  return vi.importActual<typeof import("@react-native-async-storage/async-storage")>(
    "../../../../../node_modules/@react-native-async-storage/async-storage/lib/module/AsyncStorage.js",
  );
});
const platform = vi.hoisted(() => ({ isWeb: true }));
vi.mock("@/constants/platform", () => ({
  get isWeb() {
    return platform.isWeb;
  },
  get isNative() {
    return !platform.isWeb;
  },
}));
vi.mock("@/desktop/settings/desktop-settings", () => ({
  DEFAULT_DESKTOP_SETTINGS: {},
  loadDesktopSettings: vi.fn(),
  migrateLegacyDesktopSettings: vi.fn(),
  useDesktopSettings: vi.fn(),
}));

const clients: QueryClient[] = [];
function createClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  clients.push(client);
  return client;
}

function SettingsProbe({ id }: { id: string }) {
  const { settings, updateSettings } = useAppSettings();
  const [draft, setDraft] = React.useState("unsaved profile");
  const updateLanguage = React.useCallback(() => {
    void updateSettings({ language: "en", uiBaseFontSize: 18 });
  }, [updateSettings]);
  const changeDraft = React.useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setDraft(event.target.value);
  }, []);
  return (
    <div>
      <output data-testid={`${id}-settings`}>
        {settings.language}:{settings.uiBaseFontSize}
      </output>
      <input aria-label={`${id}-draft`} value={draft} onChange={changeDraft} />
      <button type="button" onClick={updateLanguage}>
        {id}-English
      </button>
    </div>
  );
}

beforeEach(async () => {
  platform.isWeb = true;
  // Node's experimental localStorage can shadow JSDOM's Storage in this runner.
  vi.stubGlobal("localStorage", new JSDOM("", { url: "https://paseo.test" }).window.localStorage);
  vi.stubGlobal(
    "sessionStorage",
    new JSDOM("", { url: "https://paseo.test" }).window.sessionStorage,
  );
  await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ language: "zh-CN" }));
});
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("外窗口 storage 事件刷新独立 queryClient，保留已打开的组件草稿", async () => {
  const mainClient = createClient();
  const auxiliaryClient = createClient();
  const view = render(
    <>
      <QueryClientProvider client={mainClient}>
        <SettingsProbe id="main" />
      </QueryClientProvider>
      <QueryClientProvider client={auxiliaryClient}>
        <SettingsProbe id="auxiliary" />
      </QueryClientProvider>
    </>,
  );
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:14"));
  await waitFor(() => expect(auxiliaryClient.getQueryData(APP_SETTINGS_QUERY_KEY)).toBeDefined());
  fireEvent.change(view.getByLabelText("main-draft"), { target: { value: "keep this draft" } });
  fireEvent.click(view.getByText("auxiliary-English"));
  await waitFor(() => expect(view.getByTestId("auxiliary-settings").textContent).toBe("en:18"));
  expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:14");
  const raw = window.localStorage.getItem(APP_SETTINGS_KEY);
  expect(JSON.parse(raw!)).toMatchObject({ language: "en", uiBaseFontSize: 18 });

  // JSDOM does not emit cross-window events automatically. Dispatch a real StorageEvent
  // on the receiving window after the installed AsyncStorage implementation has written.
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: APP_SETTINGS_KEY,
        storageArea: window.localStorage,
        newValue: raw,
      }),
    );
  });
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("en:18"));
  expect((view.getByLabelText("main-draft") as HTMLInputElement).value).toBe("keep this draft");
});

async function mountReader() {
  const client = createClient();
  const view = render(
    <QueryClientProvider client={client}>
      <SettingsProbe id="main" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(client.getQueryState(APP_SETTINGS_QUERY_KEY)?.status).toBe("success"));
  return { client, view };
}

function dispatchStorage(key: string | null, storageArea: Storage, newValue: string | null = null) {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key, storageArea, newValue }));
  });
}

it("忽略其他键和 sessionStorage，不失效其他 query", async () => {
  const { client, view } = await mountReader();
  const unrelatedKey = [...APP_SETTINGS_QUERY_KEY, "unrelated"];
  client.setQueryData(unrelatedKey, "keep");
  const invalidate = vi.spyOn(client, "invalidateQueries");
  await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ language: "en" }));
  dispatchStorage("@paseo:settings", window.localStorage);
  dispatchStorage("@paseo:settings-migrations", window.localStorage);
  dispatchStorage("unrelated-key", window.localStorage);
  dispatchStorage(APP_SETTINGS_KEY, window.sessionStorage);
  expect(invalidate).not.toHaveBeenCalled();
  expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:14");
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("en:14"));
  expect(client.getQueryState(unrelatedKey)?.isInvalidated).toBe(false);
  expect(client.getQueryData(unrelatedKey)).toBe("keep");
});

it("事件只触发正常 loader，重新读取当前持久化值并规范化", async () => {
  const { view } = await mountReader();
  await AsyncStorage.setItem(
    APP_SETTINGS_KEY,
    JSON.stringify({ language: "en", uiBaseFontSize: 999 }),
  );
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage, JSON.stringify({ language: "zh-CN" }));
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("en:21"));
});

it("外窗口删除或 clear 后重新读取产品默认语言", async () => {
  const { view } = await mountReader();
  await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ language: "en" }));
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("en:14"));
  await AsyncStorage.removeItem(APP_SETTINGS_KEY);
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:14"));
  await AsyncStorage.setItem(APP_SETTINGS_KEY, JSON.stringify({ language: "en" }));
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("en:14"));
  window.localStorage.clear();
  dispatchStorage(null, window.localStorage);
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:14"));
});

it("卸载移除事件监听，不再修改已离开的 queryClient", async () => {
  const { client, view } = await mountReader();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  view.unmount();
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  expect(invalidate).not.toHaveBeenCalled();
});

it("连续外窗口写入不会被尚未完成的旧 refetch 覆盖", async () => {
  const { client, view } = await mountReader();
  const read = AsyncStorage.getItem.bind(AsyncStorage);
  let releaseFirstRead!: (value: string) => void;
  const firstRead = new Promise<string>((resolve) => {
    releaseFirstRead = resolve;
  });
  let delayed = false;
  vi.spyOn(AsyncStorage, "getItem").mockImplementation((key) => {
    if (key === APP_SETTINGS_KEY && !delayed) {
      delayed = true;
      return firstRead;
    }
    return read(key);
  });
  await AsyncStorage.setItem(
    APP_SETTINGS_KEY,
    JSON.stringify({ language: "en", uiBaseFontSize: 18 }),
  );
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await waitFor(() => expect(delayed).toBe(true));
  await AsyncStorage.setItem(
    APP_SETTINGS_KEY,
    JSON.stringify({ language: "zh-CN", uiBaseFontSize: 20 }),
  );
  dispatchStorage(APP_SETTINGS_KEY, window.localStorage);
  await act(async () => {
    releaseFirstRead(JSON.stringify({ language: "en", uiBaseFontSize: 18 }));
    await firstRead;
  });
  await waitFor(() => expect(client.isFetching({ queryKey: APP_SETTINGS_QUERY_KEY })).toBe(0));
  await waitFor(() => expect(view.getByTestId("main-settings").textContent).toBe("zh-CN:20"));
});

it("native 不访问 DOM 或注册 Web storage 监听", async () => {
  platform.isWeb = false;
  const localStorageDescriptor = Object.getOwnPropertyDescriptor(window, "localStorage")!;
  const storage = window.localStorage;
  const getStorage = vi.fn(() => storage);
  Object.defineProperty(window, "localStorage", { configurable: true, get: getStorage });
  try {
    const subscribe = vi.spyOn(window, "addEventListener");
    // A cached native setting needs no storage I/O. Any DOM read here would be
    // from the new subscription, not from the web adapter used by this fixture.
    const client = createClient();
    client.setQueryData(APP_SETTINGS_QUERY_KEY, { language: "en" });
    const view = render(
      <QueryClientProvider client={client}>
        <SettingsProbe id="native" />
      </QueryClientProvider>,
    );
    expect(view.getByTestId("native-settings").textContent).toBe("en:14");
    expect(subscribe.mock.calls.filter(([name]) => name === "storage")).toHaveLength(0);
    expect(getStorage).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    Object.defineProperty(window, "localStorage", localStorageDescriptor);
  }
});
