/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { UseMiniappContactsResult } from "@/data/use-miniapp-contacts";
import {
  MiniappContactDirectoryEntry,
  MiniappContactDirectoryPage,
} from "./miniapp-contacts-section";

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => null,
  useHostRuntimeIsConnected: () => false,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => false }));

vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title}>{children}</section>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
    testID,
  }: {
    children: ReactNode;
    onPress?: () => void;
    disabled?: boolean;
    testID?: string;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled} data-testid={testID}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/press-highlight", () => ({
  PressHighlight: ({
    children,
    accessibilityRole,
    accessibilityLabel,
    accessibilityState,
    onPress,
    disabled,
  }: {
    children?: ReactNode;
    accessibilityRole?: "checkbox";
    accessibilityLabel?: string;
    accessibilityState?: { checked?: boolean };
    onPress?: () => void;
    disabled?: boolean;
  }) => (
    <button
      type="button"
      role={accessibilityRole}
      aria-label={accessibilityLabel}
      aria-checked={accessibilityState?.checked}
      onClick={onPress}
      disabled={disabled}
    >
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form-field", () => ({
  Field: ({ label, children, error }: { label: string; children: ReactNode; error?: string }) => (
    <label>
      {label}
      {children}
      {error && <span>{error}</span>}
    </label>
  ),
  FormTextInput: ({
    initialValue,
    resetKey,
    onChangeText,
    editable,
    placeholder,
  }: {
    initialValue?: string;
    resetKey?: string | number;
    onChangeText?: (value: string) => void;
    editable?: boolean;
    placeholder?: string;
  }) => {
    const change = React.useCallback(
      (event: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(event.target.value),
      [onChangeText],
    );
    return (
      <input
        key={resetKey}
        defaultValue={initialValue}
        placeholder={placeholder}
        disabled={editable === false}
        onChange={change}
      />
    );
  },
}));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
import { confirmDialog } from "@/utils/confirm-dialog";

let contacts: UseMiniappContactsResult;
beforeEach(() => {
  vi.mocked(confirmDialog).mockReset().mockResolvedValue(true);
  contacts = {
    directory: { contacts: [], revision: 1 },
    scopeKey: "host:client",
    supported: true,
    isConnected: true,
    isLoading: false,
    isMutating: false,
    error: null,
    refetch: vi.fn(async () => {}),
    create: vi.fn(async () => true),
    update: vi.fn(async () => true),
    remove: vi.fn(async () => true),
  };
});
afterEach(cleanup);
function fill(name: string, appId: string) {
  fireEvent.change(screen.getByLabelText("小程序名称"), { target: { value: name } });
  fireEvent.change(screen.getByLabelText("AppID"), { target: { value: appId } });
}
function seed(count = 12) {
  contacts.directory = {
    revision: 2,
    contacts: Array.from({ length: count }, (_, index) => ({
      id: `${index}`,
      name: `小程序${index}`,
      appId: `wx${index}`,
      updatedAt: "2026-12-08",
    })),
  };
}

test("入口独立于飞书，旧 Host 显示更新说明且禁用管理", () => {
  const open = vi.fn();
  const view = render(<MiniappContactDirectoryEntry contacts={contacts} onOpen={open} />);
  expect(screen.getByText("小程序联系人（0）")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "管理" }));
  expect(open).toHaveBeenCalledOnce();
  contacts.supported = false;
  view.rerender(<MiniappContactDirectoryEntry contacts={contacts} onOpen={open} />);
  expect(screen.getByText("请更新 Host 以使用小程序联系人。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "管理" }).hasAttribute("disabled")).toBe(true);
});

test("必填与长度校验后提交去空格的原始 AppID，成功重置表单", async () => {
  render(<MiniappContactDirectoryPage contacts={contacts} />);
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  expect(screen.getByText("请输入小程序名称")).toBeTruthy();
  fill("名称", " ");
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  expect(screen.getByText("请输入 AppID")).toBeTruthy();
  fill("n".repeat(201), "wx");
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  expect(screen.getByText("小程序名称最多 200 个字符")).toBeTruthy();
  fill("名称", "a".repeat(201));
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  expect(screen.getByText("AppID 最多 200 个字符")).toBeTruthy();
  expect(contacts.create).not.toHaveBeenCalled();
  fill("  同名  ", "  ttMixedCASE001  ");
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  await waitFor(() =>
    expect(contacts.create).toHaveBeenCalledWith({ name: "同名", appId: "ttMixedCASE001" }),
  );
  await waitFor(() => expect((screen.getByLabelText("AppID") as HTMLInputElement).value).toBe(""));
  expect(screen.getByText("已创建联系人")).toBeTruthy();
});

test("失败保留草稿，保存期间不能重复提交，断线禁用写入", async () => {
  let reject!: (reason: Error) => void;
  contacts.create = vi.fn(
    () =>
      new Promise<boolean>((_resolve, fail) => {
        reject = fail;
      }),
  );
  const view = render(<MiniappContactDirectoryPage contacts={contacts} />);
  fill("未保存名称", "wxDraft");
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  expect(contacts.create).toHaveBeenCalledOnce();
  await act(async () => reject(new Error("AppID 已存在")));
  expect(screen.getByText("AppID 已存在")).toBeTruthy();
  expect((screen.getByLabelText("AppID") as HTMLInputElement).value).toBe("wxDraft");
  contacts.isConnected = false;
  view.rerender(<MiniappContactDirectoryPage contacts={contacts} />);
  expect(screen.getByRole("button", { name: "创建联系人" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByText("Host 已断开连接，连接恢复后可继续保存。")).toBeTruthy();
});

test("按名称与 AppID 搜索、每页十条、编辑两个字段并保留稳定 ID", async () => {
  seed();
  render(<MiniappContactDirectoryPage contacts={contacts} />);
  expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(10);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(2);
  fireEvent.change(screen.getByLabelText("搜索"), { target: { value: "WX11" } });
  expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  expect((screen.getByLabelText("AppID") as HTMLInputElement).value).toBe("wx11");
  fill("更新名称", "ttUpdated");
  fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
  await waitFor(() =>
    expect(contacts.update).toHaveBeenCalledWith("11", { name: "更新名称", appId: "ttUpdated" }),
  );
  expect(screen.getByText("已保存联系人")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("搜索"), { target: { value: "小程序0" } });
  expect(screen.getByText("AppID：wx0")).toBeTruthy();
});

test("多选只删除明确选择的记录，取消、失败保留选择，确认期间防重复", async () => {
  seed();
  render(<MiniappContactDirectoryPage contacts={contacts} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小程序联系人 小程序0（wx0）" }));
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小程序联系人 小程序11（wx11）" }));
  vi.mocked(confirmDialog).mockResolvedValueOnce(false);
  fireEvent.click(screen.getByRole("button", { name: "批量删除（2）" }));
  await waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce());
  expect(contacts.remove).not.toHaveBeenCalled();
  let resolve!: (confirmed: boolean) => void;
  vi.mocked(confirmDialog).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  contacts.remove = vi.fn(async () => {
    throw new Error("删除失败");
  });
  fireEvent.click(screen.getByRole("button", { name: "批量删除（2）" }));
  fireEvent.click(screen.getByRole("button", { name: "批量删除（2）" }));
  expect(confirmDialog).toHaveBeenCalledTimes(2);
  await act(async () => resolve(true));
  expect(contacts.remove).toHaveBeenCalledWith(["0", "11"]);
  expect(screen.getByText("删除失败")).toBeTruthy();
  expect(screen.getByRole("button", { name: "批量删除（2）" })).toBeTruthy();
  contacts.remove = vi.fn(async () => true);
  fireEvent.click(screen.getByRole("button", { name: "批量删除（2）" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "批量删除（0）" })).toBeTruthy());
  expect(screen.getByText("已删除 2 个联系人")).toBeTruthy();
});

test("切换 client 清除草稿与选择，迟到的保存不覆盖新界面", async () => {
  seed(1);
  let resolve!: (value: boolean) => void;
  contacts.create = vi.fn(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const view = render(<MiniappContactDirectoryPage contacts={contacts} />);
  fill("旧草稿", "wxOld");
  fireEvent.click(screen.getByRole("button", { name: "创建联系人" }));
  contacts = { ...contacts, scopeKey: "other:client", directory: { contacts: [], revision: 0 } };
  view.rerender(<MiniappContactDirectoryPage contacts={contacts} />);
  expect((screen.getByLabelText("AppID") as HTMLInputElement).value).toBe("");
  await act(async () => resolve(true));
  expect(screen.queryByText("已创建联系人")).toBeNull();
  expect(screen.getByText("暂无小程序联系人")).toBeTruthy();
});

test("没有已加载目录时显示连接或读取状态，不误报空通讯录", () => {
  contacts.directory = null;
  contacts.isConnected = false;
  const view = render(<MiniappContactDirectoryPage contacts={contacts} />);
  expect(screen.queryByText("暂无小程序联系人")).toBeNull();
  expect(screen.getByText("连接 Host 后查看小程序通讯录。")).toBeTruthy();
  contacts.isConnected = true;
  contacts.isLoading = true;
  view.rerender(<MiniappContactDirectoryPage contacts={contacts} />);
  expect(screen.getByText("正在加载小程序通讯录…")).toBeTruthy();
  contacts.isLoading = false;
  contacts.error = "读取失败";
  view.rerender(<MiniappContactDirectoryPage contacts={contacts} />);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(contacts.refetch).toHaveBeenCalledOnce();
  expect(screen.queryByText("暂无小程序联系人")).toBeNull();
});

test("卸载后删除确认不发送 RPC，确认期间断线保留选择", async () => {
  seed(1);
  let resolve!: (confirmed: boolean) => void;
  vi.mocked(confirmDialog).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const view = render(<MiniappContactDirectoryPage contacts={contacts} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小程序联系人 小程序0（wx0）" }));
  fireEvent.click(screen.getByRole("button", { name: "批量删除（1）" }));
  view.unmount();
  await act(async () => resolve(true));
  expect(contacts.remove).not.toHaveBeenCalled();
  vi.mocked(confirmDialog).mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const next = render(<MiniappContactDirectoryPage contacts={contacts} />);
  fireEvent.click(screen.getByRole("checkbox", { name: "选择小程序联系人 小程序0（wx0）" }));
  fireEvent.click(screen.getByRole("button", { name: "批量删除（1）" }));
  contacts = { ...contacts, isConnected: false };
  next.rerender(<MiniappContactDirectoryPage contacts={contacts} />);
  await act(async () => resolve(true));
  expect(contacts.remove).not.toHaveBeenCalled();
  expect(screen.getByText("Host 已断开连接，请连接后重试。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "批量删除（1）" })).toBeTruthy();
});
