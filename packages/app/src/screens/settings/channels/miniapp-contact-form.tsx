import { useCallback, useEffect, useReducer, useRef } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { MiniappContact, MiniappContactInput } from "@getpaseo/protocol/messages";
import { miniappContactsError, type UseMiniappContactsResult } from "@/data/use-miniapp-contacts";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { settingsStyles } from "@/styles/settings";

interface FormState extends MiniappContactInput {
  pending: boolean;
  error: string | null;
  notice: string | null;
  reset: number;
}
type FormAction =
  | { type: "field"; field: keyof MiniappContactInput; value: string }
  | { type: "pending" }
  | { type: "error"; error: string }
  | { type: "saved"; editing: boolean }
  | { type: "settled" };

function reducer(state: FormState, action: FormAction): FormState {
  switch (action.type) {
    case "field":
      return { ...state, [action.field]: action.value, error: null, notice: null };
    case "pending":
      return { ...state, pending: true, error: null, notice: null };
    case "error":
      return { ...state, error: action.error };
    case "settled":
      return { ...state, pending: false };
    case "saved":
      if (action.editing) return { ...state, notice: "已保存联系人" };
      return { ...state, name: "", appId: "", reset: state.reset + 1, notice: "已创建联系人" };
  }
}

function validate(input: MiniappContactInput): string | null {
  if (!input.name) return "请输入小程序名称";
  if (!input.appId) return "请输入 AppID";
  if (input.name.length > 200) return "小程序名称最多 200 个字符";
  if (input.appId.length > 200) return "AppID 最多 200 个字符";
  return null;
}

export function MiniappContactForm({
  contact,
  contacts,
  disabled,
  onCancel,
}: {
  contact: MiniappContact | null;
  contacts: UseMiniappContactsResult;
  disabled: boolean;
  onCancel: () => void;
}) {
  const [state, dispatch] = useReducer(reducer, {
    name: contact?.name ?? "",
    appId: contact?.appId ?? "",
    pending: false,
    error: null,
    notice: null,
    reset: 0,
  });
  const active = useRef(false);
  const lock = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const changeName = useCallback(
    (value: string) => dispatch({ type: "field", field: "name", value }),
    [],
  );
  const changeAppId = useCallback(
    (value: string) => dispatch({ type: "field", field: "appId", value }),
    [],
  );
  const save = useCallback(async () => {
    if (lock.current || disabled || !contacts.isConnected) return;
    const input = { name: state.name.trim(), appId: state.appId.trim() };
    const error = validate(input);
    if (error) {
      dispatch({ type: "error", error });
      return;
    }
    lock.current = true;
    dispatch({ type: "pending" });
    try {
      const saved = contact
        ? await contacts.update(contact.id, input)
        : await contacts.create(input);
      if (active.current && saved) dispatch({ type: "saved", editing: contact !== null });
    } catch (failure) {
      if (active.current) dispatch({ type: "error", error: miniappContactsError(failure) });
    } finally {
      lock.current = false;
      if (active.current) dispatch({ type: "settled" });
    }
  }, [contact, contacts, disabled, state.appId, state.name]);
  const busy = disabled || state.pending;
  return (
    <View style={styles.form}>
      <Field label="小程序名称">
        <FormTextInput
          initialValue={state.name}
          resetKey={state.reset}
          onChangeText={changeName}
          editable={!busy}
          placeholder="输入小程序名称"
          testID="host-page-miniapp-contact-name"
        />
      </Field>
      <Field label="AppID">
        <FormTextInput
          initialValue={state.appId}
          resetKey={state.reset}
          onChangeText={changeAppId}
          editable={!busy}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="输入小程序 AppID"
          testID="host-page-miniapp-contact-app-id"
        />
      </Field>
      {state.error ? <Text style={settingsStyles.rowError}>{state.error}</Text> : null}
      {state.notice ? <Text style={settingsStyles.rowHint}>{state.notice}</Text> : null}
      <View style={styles.actions}>
        <Button
          variant="outline"
          onPress={save}
          loading={state.pending}
          disabled={busy || !contacts.isConnected || !contacts.supported}
          testID="host-page-miniapp-contact-save"
        >
          {contact ? "保存修改" : "创建联系人"}
        </Button>
        {contact ? (
          <Button variant="outline" onPress={onCancel} disabled={busy}>
            取消编辑
          </Button>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.spacing[4] },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
}));
