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
}

type ValidationError = "required" | "invalidId" | "argsRequired";

export interface CliLoginProfileFormState {
  fields: CliLoginProfileFields;
  idLocked: boolean;
  connected: boolean;
  busy: "save" | null;
  errors: Partial<Record<keyof CliLoginProfileFields, ValidationError>>;
  error: string | null;
  saved: boolean;
  canSave: boolean;
  preset: "custom" | "bytedcli";
  unsupported: boolean;
}

const ID_PATTERN = /^[a-z][a-z0-9-]*$/;

function fieldsFromProfile(profile: CliLoginProfile): CliLoginProfileFields {
  return {
    id: profile.id,
    name: profile.name,
    command: profile.command,
    statusArgs: formatArgsField(profile.statusArgs),
    loginArgs: formatArgsField(profile.loginArgs),
    refreshArgs: formatArgsField(profile.refreshArgs),
    credentialArgs: formatArgsField(profile.credentialArgs),
  };
}

function validate(fields: CliLoginProfileFields, preset: CliLoginProfileFormState["preset"]) {
  const errors: CliLoginProfileFormState["errors"] = {};
  if (!ID_PATTERN.test(fields.id)) errors.id = "invalidId";
  if (!fields.name.trim()) errors.name = "required";
  if (!fields.command.trim()) errors.command = "required";
  if (parseArgsField(fields.statusArgs).length === 0) errors.statusArgs = "argsRequired";
  if (parseArgsField(fields.loginArgs).length === 0) errors.loginArgs = "argsRequired";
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
  if (profile && preset === "bytedcli") {
    return {
      errors,
      profile: {
        ...createBytedcliLoginProfile(profile.command),
        id: profile.id,
        name: profile.name,
      },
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
    preset: snapshot.profile?.adapter === "bytedcli" ? "bytedcli" : "custom",
    unsupported: false,
  };

  function derive() {
    const { errors } = validate(state.fields, state.preset);
    const available = !closed && runtime.connected && Boolean(runtime.gateway) && !state.busy;
    const unsupported = state.preset === "bytedcli" && runtime.bytedcliSupported !== true;
    state = {
      ...state,
      errors,
      connected: runtime.connected,
      unsupported,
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
    }) => {
      runtime = { ...runtime, ...next };
      publish();
    },
    setField: <K extends keyof CliLoginProfileFields>(key: K, value: CliLoginProfileFields[K]) => {
      if ((key === "id" && state.idLocked) || state.busy) return;
      if (state.preset === "bytedcli" && key.endsWith("Args")) return;
      publish({ fields: { ...state.fields, [key]: value }, saved: false });
    },
    setPreset: (preset: CliLoginProfileFormState["preset"]) => {
      if (state.busy || preset === state.preset) return;
      const fields =
        preset === "bytedcli"
          ? {
              ...fieldsFromProfile(createBytedcliLoginProfile()),
              id: state.fields.id || "bytedcli",
              name: state.fields.name || "bytedcli",
            }
          : state.fields;
      publish({ preset, fields, saved: false });
    },
    reportError: (error: unknown) => {
      publish({ error: errorMessage(error) });
    },
    save: async () => {
      if (!state.canSave || !runtime.gateway) return false;
      const { profile } = validate(state.fields, state.preset);
      if (!profile) return false;
      publish({ busy: "save", error: null, saved: false });
      try {
        const payload = await runtime.gateway.saveCliLoginProfile(profile);
        if (payload.error) throw new Error(payload.error);
        if (!payload.profile) throw new Error("Host did not return the saved profile");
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
