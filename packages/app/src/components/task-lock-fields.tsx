import { useCallback, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import type { ControlSize } from "@/components/ui/control-geometry";
import type { TaskLockFormValue } from "@/task-lock/task-lock-form";

export interface TaskLockFieldsProps {
  value: TaskLockFormValue;
  onChange: (value: TaskLockFormValue) => void;
  size?: ControlSize;
  disabled?: boolean;
}

export function TaskLockFields({
  value,
  onChange,
  size,
  disabled,
}: TaskLockFieldsProps): ReactElement {
  const handleEnabledChange = useCallback(
    (enabled: boolean) => onChange({ ...value, enabled }),
    [onChange, value],
  );
  const handleServerChange = useCallback(
    (server: string) => onChange({ ...value, server }),
    [onChange, value],
  );
  const handleKeyChange = useCallback(
    (key: string) => onChange({ ...value, key }),
    [onChange, value],
  );
  const handleTtlChange = useCallback(
    (ttlSeconds: string) => onChange({ ...value, ttlSeconds }),
    [onChange, value],
  );
  return (
    <View style={styles.container}>
      <Field
        label="启用任务锁"
        hint="同一限流 Key 的任务会排队执行，避免多个任务同时调用模型触发并发限流。"
      >
        <Switch
          value={value.enabled}
          onValueChange={handleEnabledChange}
          disabled={disabled}
          accessibilityLabel="启用任务锁"
          testID="task-lock-enabled-switch"
        />
      </Field>
      {value.enabled ? (
        <>
          <Field
            label="锁服务地址"
            hint="填 local 使用当前 daemon 进程内锁；也可填 ip:port 或 http(s):// URL 连接其他 daemon。"
          >
            <FormTextInput
              value={value.server}
              onChangeText={handleServerChange}
              placeholder="local 或 127.0.0.1:6767"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!disabled}
              size={size}
              testID="task-lock-server-input"
              accessibilityLabel="锁服务地址"
            />
          </Field>
          <Field label="限流 Key" hint="相同的 Key 互斥执行，不同的 Key 可以并行。">
            <FormTextInput
              value={value.key}
              onChangeText={handleKeyChange}
              placeholder="例如 model-gateway"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!disabled}
              size={size}
              testID="task-lock-key-input"
              accessibilityLabel="限流 Key"
            />
          </Field>
          <Field
            label="锁过期时间（秒）"
            hint="任务执行期间会自动续期；daemon 异常退出后，锁最多在过期时间后自动释放。"
          >
            <FormTextInput
              value={value.ttlSeconds}
              onChangeText={handleTtlChange}
              keyboardType="number-pad"
              editable={!disabled}
              size={size}
              testID="task-lock-ttl-input"
              accessibilityLabel="锁过期时间（秒）"
            />
          </Field>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: { gap: theme.spacing[3] },
}));
