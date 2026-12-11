/* oxlint-disable react-perf/jsx-no-new-function-as-prop -- Login actions bind the current attempt or account; these controls have no memoized callback consumer. */
import { useEffect, useRef, useState } from "react";
import { personalLayout } from "./lark-user-identity-layout";
import { Text, View } from "react-native";
import { SvgXml } from "react-native-svg";
import * as QRCode from "qrcode";
import type {
  LarkUserLogin,
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { Button } from "@/components/ui/button";
import { Field, FormTextInput } from "@/components/ui/form-field";
import { SelectField } from "@/components/ui/select-field";
import { settingsStyles } from "@/styles/settings";

const ongoing = (login: LarkUserLogin | null) =>
  login && ["starting", "waiting", "scanned"].includes(login.state);
const feishuDisplay = { label: "飞书" },
  larkDisplay = { label: "Lark" };
const regions = [
  { id: "feishu", value: "feishu" as const, label: "飞书" },
  { id: "lark", value: "lark" as const, label: "Lark" },
];
export function LarkUserAccountCard({
  act,
  request,
  busy,
  onConnected,
}: {
  busy: boolean;
  onConnected: () => void;
  act: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
  request: (action: LarkUserIdentityAction) => Promise<LarkUserIdentityResponse>;
}) {
  const [region, setRegion] = useState<"feishu" | "lark">("feishu"),
    [cookie, setCookie] = useState("");
  const [login, setLogin] = useState<LarkUserLogin | null>(null),
    [svg, setSvg] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setSvg(null);
    if (login?.qrContent)
      void QRCode.toString(login.qrContent, { type: "svg", margin: 2, width: 240 })
        .then((value) => {
          if (active) setSvg(value);
          return undefined;
        })
        .catch(() => {
          if (active) setError("二维码生成失败，请重试。");
        });
    return () => {
      active = false;
    };
  }, [login?.qrContent]);
  const loginId = ongoing(login) ? login!.id : null;
  useEffect(() => {
    if (!loginId) return;
    let active = true,
      polling = false;
    const timer = setInterval(() => {
      if (polling) return;
      polling = true;
      void act({ op: "login_poll", loginId })
        .then((r) => {
          if (active && r.login) {
            setLogin(r.login);
            if (r.login.state === "success") onConnected();
          }
          return undefined;
        })
        .catch((e) => {
          if (active) setError(e.message);
        })
        .finally(() => {
          polling = false;
        });
    }, 2000);
    return () => {
      active = false;
      clearInterval(timer);
      void request({ op: "login_cancel", loginId }).catch(() => undefined);
    };
  }, [act, request, loginId, onConnected]);
  async function perform(action: LarkUserIdentityAction) {
    setError(null);
    try {
      const result = await act(action);
      if (!mounted.current) {
        if (action.op === "login_start" && ongoing(result.login ?? null)) {
          await request({ op: "login_cancel", loginId: result.login!.id });
        }
        return;
      }
      if (result.login) setLogin(result.login);
      if (action.op === "import") {
        setCookie("");
        onConnected();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "账号操作失败");
    }
  }
  const regionDisplay = region === "feishu" ? feishuDisplay : larkDisplay;
  return (
    <View style={personalLayout.section}>
      <Text style={settingsStyles.rowTitle}>个人账号</Text>
      <Text style={settingsStyles.rowHint}>
        使用飞书个人会话连接，消息以本人姓名与头像发送。账号凭证只保存到所选主机。
      </Text>
      <SelectField
        label="账号区域"
        value={region}
        selectedDisplay={regionDisplay}
        options={regions}
        onChange={setRegion}
        placeholder="选择区域"
        emptyText="暂无区域"
        disabled={busy || !!ongoing(login)}
      />
      <View style={personalLayout.actions}>
        <Button
          disabled={busy || !!ongoing(login)}
          onPress={() => void perform({ op: "login_start", region })}
        >
          扫码登录
        </Button>
        {ongoing(login) ? (
          <Button
            variant="outline"
            onPress={() => void perform({ op: "login_cancel", loginId: login!.id })}
          >
            取消登录
          </Button>
        ) : null}
      </View>
      {svg ? <SvgXml xml={svg} width={240} height={240} /> : null}
      {login ? <Text style={settingsStyles.rowHint}>{login.message}</Text> : null}
      <Field label="导入完整 Cookie" hint="可从已登录的飞书网页版复制完整 Cookie。">
        <FormTextInput
          value={cookie}
          onChangeText={setCookie}
          secureTextEntry
          accessibilityLabel="个人账号 Cookie"
          placeholder="粘贴 Cookie"
        />
      </Field>
      <Button
        variant="outline"
        disabled={busy || !!ongoing(login) || !cookie.trim()}
        onPress={() => void perform({ op: "import", region, cookie })}
      >
        导入并连接
      </Button>
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}
