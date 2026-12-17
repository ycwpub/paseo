import {
  createBytedcliLoginProfile,
  type CliLoginProfile,
} from "@getpaseo/protocol/tools/cli-login-profiles";
import {
  formatArgsField,
  parseArgsField,
  type CliLoginProfileGateway,
} from "./cli-login-profiles-model";

export interface CliLoginProfileFields {
  adapter: "generic" | "bytedcli" | "custom";
  customAdapterName: string;
  customAdapterCode: string;
  id: string;
  name: string;
  command: string;
  statusArgs: string;
  loginArgs: string;
  refreshArgs: string;
  credentialArgs: string;
}

export interface CliLoginProfileFormSnapshot {
  serverId: string;
  profile?: CliLoginProfile;
  gateway: CliLoginProfileGateway | null;
  connected: boolean;
  bytedcliSupported?: boolean;
  customAdaptersSupported?: boolean;
}

type ValidationError = "required" | "invalidId" | "argsRequired" | "tooLong";

export interface CliLoginProfileFormState {
  fields: CliLoginProfileFields;
  idLocked: boolean;
  connected: boolean;
  busy: "save" | null;
  errors: Partial<Record<keyof CliLoginProfileFields, ValidationError>>;
  error: string | null;
  saved: boolean;
  canSave: boolean;
  unsupported: boolean;
  argsLocked: boolean;
  codeResetKey: number;
}

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;
const ARG_FIELDS = ["statusArgs", "loginArgs", "refreshArgs", "credentialArgs"] as const;

function argsFromProfile(profile: CliLoginProfile) {
  return {
    statusArgs: formatArgsField(profile.statusArgs),
    loginArgs: formatArgsField(profile.loginArgs),
    refreshArgs: formatArgsField(profile.refreshArgs),
    credentialArgs: formatArgsField(profile.credentialArgs),
  };
}

function fieldsFromProfile(profile: CliLoginProfile): CliLoginProfileFields {
  return {
    adapter: profile.adapter ?? (profile.customAdapter ? "custom" : "generic"),
    customAdapterName: profile.customAdapter?.name ?? "",
    customAdapterCode: profile.customAdapter?.code ?? "",
    id: profile.id,
    name: profile.name,
    command: profile.command,
    ...argsFromProfile(
      profile.adapter === "bytedcli" ? createBytedcliLoginProfile(profile.command) : profile,
    ),
  };
}

function validate(fields: CliLoginProfileFields) {
  const errors: CliLoginProfileFormState["errors"] = {};
  if (!ID_PATTERN.test(fields.id)) errors.id = "invalidId";
  if (!fields.name.trim()) errors.name = "required";
  if (!fields.command.trim()) errors.command = "required";
  if (parseArgsField(fields.statusArgs).length === 0) errors.statusArgs = "argsRequired";
  if (parseArgsField(fields.loginArgs).length === 0) errors.loginArgs = "argsRequired";
  if (fields.adapter === "custom") {
    if (!fields.customAdapterName.trim()) errors.customAdapterName = "required";
    if (!fields.customAdapterCode.trim()) errors.customAdapterCode = "required";
    if (fields.customAdapterName.trim().length > 100) errors.customAdapterName = "tooLong";
    if (fields.customAdapterCode.trim().length > 64 * 1024) errors.customAdapterCode = "tooLong";
  }
  const profile: CliLoginProfile | null = Object.keys(errors).length
    ? null
    : {
        id: fields.id,
        name: fields.name.trim(),
        command: fields.command.trim(),
        statusArgs: parseArgsField(fields.statusArgs),
        loginArgs: parseArgsField(fields.loginArgs),
        refreshArgs: parseArgsField(fields.refreshArgs),
        credentialArgs: parseArgsField(fields.credentialArgs),
      };
  if (profile && fields.adapter === "bytedcli") {
    Object.assign(profile, createBytedcliLoginProfile(profile.command), {
      id: fields.id,
      name: fields.name.trim(),
    });
  } else if (profile && fields.adapter === "custom") {
    profile.customAdapter = {
      name: fields.customAdapterName.trim(),
      code: fields.customAdapterCode.trim(),
    };
  }
  return { errors, profile };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function openCliLoginProfileForm(snapshot: CliLoginProfileFormSnapshot) {
  let runtime = snapshot;
  let closed = false;
  const listeners = new Set<() => void>();
  let state: CliLoginProfileFormState = {
    fields: snapshot.profile
      ? fieldsFromProfile(snapshot.profile)
      : {
          adapter: "generic",
          customAdapterName: "",
          customAdapterCode: "",
          id: "",
          name: "",
          command: "",
          statusArgs: "",
          loginArgs: "",
          refreshArgs: "",
          credentialArgs: "",
        },
    idLocked: Boolean(snapshot.profile),
    connected: snapshot.connected,
    busy: null,
    errors: {},
    error: null,
    saved: false,
    canSave: false,
    unsupported: false,
    argsLocked: false,
    codeResetKey: 0,
  };
  let manualArgs = snapshot.profile
    ? argsFromProfile(snapshot.profile)
    : {
        statusArgs: "",
        loginArgs: "",
        refreshArgs: "",
        credentialArgs: "",
      };

  function derive() {
    const { errors } = validate(state.fields);
    const available = !closed && runtime.connected && Boolean(runtime.gateway) && !state.busy;
    const unsupported =
      (state.fields.adapter === "bytedcli" && runtime.bytedcliSupported !== true) ||
      (state.fields.adapter === "custom" && runtime.customAdaptersSupported !== true);
    state = {
      ...state,
      errors,
      connected: runtime.connected,
      unsupported,
      argsLocked: state.fields.adapter === "bytedcli",
      canSave: available && !unsupported && Object.keys(errors).length === 0,
    };
  }

  function publish(patch: Partial<CliLoginProfileFormState> = {}) {
    if (closed) return;
    state = { ...state, ...patch };
    derive();
    for (const listener of listeners) listener();
  }
  derive();

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close: () => {
      closed = true;
      listeners.clear();
    },
    applyRuntime: (next: {
      gateway: CliLoginProfileGateway | null;
      connected: boolean;
      bytedcliSupported?: boolean;
      customAdaptersSupported?: boolean;
    }) => {
      runtime = { ...runtime, ...next };
      publish();
    },
    setField: <K extends keyof CliLoginProfileFields>(key: K, value: CliLoginProfileFields[K]) => {
      if ((key === "id" && state.idLocked) || state.busy) return;
      if (state.argsLocked && ARG_FIELDS.some((field) => field === key)) return;
      if (key === "adapter") {
        if (value === state.fields.adapter) return;
        if (state.fields.adapter !== "bytedcli")
          manualArgs = {
            statusArgs: state.fields.statusArgs,
            loginArgs: state.fields.loginArgs,
            refreshArgs: state.fields.refreshArgs,
            credentialArgs: state.fields.credentialArgs,
          };
        const args =
          value === "bytedcli" ? argsFromProfile(createBytedcliLoginProfile()) : manualArgs;
        publish({
          fields: {
            ...state.fields,
            ...args,
            adapter: value as CliLoginProfileFields["adapter"],
            command:
              value === "bytedcli" && !state.fields.command.trim()
                ? "bytedcli"
                : state.fields.command,
          },
          saved: false,
        });
        return;
      }
      publish({ fields: { ...state.fields, [key]: value }, saved: false });
    },
    reportError: (error: unknown) => {
      publish({ error: errorMessage(error) });
    },
    useExampleScript: (code: string) => {
      if (state.busy) return;
      publish({
        fields: { ...state.fields, customAdapterCode: code },
        codeResetKey: state.codeResetKey + 1,
        saved: false,
      });
    },
    save: async () => {
      if (!state.canSave || !runtime.gateway) return false;
      const { profile } = validate(state.fields);
      if (!profile) return false;
      publish({ busy: "save", error: null, saved: false });
      try {
        const payload = await runtime.gateway.saveCliLoginProfile(profile);
        if (payload.error) throw new Error(payload.error);
        if (!payload.profile) throw new Error("Host 未返回已保存的 CLI 配置。");
        runtime = { ...runtime, profile: payload.profile };
        if (closed) return true;
        publish({ idLocked: true, saved: true });
        return true;
      } catch (error) {
        publish({ error: errorMessage(error) });
        return false;
      } finally {
        publish({ busy: null });
      }
    },
  };
}

export type CliLoginProfileFormModel = ReturnType<typeof openCliLoginProfileForm>;
