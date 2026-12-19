import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import type { AggregatorConversionRuntime } from "@getpaseo/protocol/model-aggregator";
import type {
  ModelGatewayInstallPaths,
  ModelGatewayInstallation,
} from "@getpaseo/protocol/model-gateway";
import { gatewayDirectory } from "../model-gateway/paths.js";
import {
  effectiveGatewayInstallPaths,
  inspectGatewayInstallation,
  resolveInstallPath,
  type InstallationProbes,
} from "../model-gateway/installation-plan.js";
import { installGatewayPython, installLiteLLM } from "../model-gateway/installer.js";
import { acquireLock } from "../process-management/lock.js";
import { asGatewayInstallError } from "../model-gateway/errors.js";
import { writePrivateFileAtomic } from "../private-files.js";

export interface ConversionRuntimeSnapshot {
  interpreter: string;
  litellm: string;
  python: string;
  venv: string;
}

export interface ConversionRuntimeOptions {
  probes?: InstallationProbes;
  onInstalled?: () => Promise<void> | void;
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

function withoutConfirmation(plan: ModelGatewayInstallation): ModelGatewayInstallation {
  const { confirmationId: _ignored, ...rest } = plan;
  return rest;
}

function applyPathOverrides(
  base: ModelGatewayInstallPaths,
  overrides: Partial<ModelGatewayInstallPaths> | undefined,
  userHome: string,
): ModelGatewayInstallPaths {
  const next = { ...base };
  for (const component of ["python", "venv", "litellm"] as const) {
    if (overrides?.[component])
      next[component] = resolveInstallPath(overrides[component], userHome);
  }
  if (path.basename(next.litellm) === "litellm") next.litellm = path.dirname(next.litellm);
  return next;
}

/**
 * Detects and installs the Python/venv/LiteLLM environment used for protocol
 * conversion. Paths match the legacy model gateway so existing on-demand
 * installations are reused instead of downloading another runtime.
 */
export class ConversionRuntimeManager {
  private readonly directory: string;
  private readonly confirmations = new Map<
    string,
    { paths: ModelGatewayInstallPaths; plan: ModelGatewayInstallation; expires: number }
  >();
  private installing = false;
  private error: string | undefined;
  private plan: ModelGatewayInstallation | undefined;
  private chosenPaths: ModelGatewayInstallPaths | undefined;

  constructor(
    private readonly userHome: string,
    aggregatorDirectory: string,
    private readonly options: ConversionRuntimeOptions = {},
  ) {
    this.directory = aggregatorDirectory;
  }

  private runtimeDirectory(): string {
    return gatewayDirectory(this.userHome);
  }

  async paths(overrides?: Partial<ModelGatewayInstallPaths>): Promise<ModelGatewayInstallPaths> {
    const effective =
      this.chosenPaths ??
      (await effectiveGatewayInstallPaths(this.runtimeDirectory(), this.userHome));
    return applyPathOverrides(effective, overrides, this.userHome);
  }

  async snapshotPaths(): Promise<ConversionRuntimeSnapshot> {
    const paths = await this.paths();
    return {
      interpreter: path.join(paths.venv, "bin/python"),
      litellm: paths.litellm,
      python: paths.python,
      venv: paths.venv,
    };
  }

  async summary(): Promise<AggregatorConversionRuntime> {
    const paths = this.chosenPaths ?? this.plan?.paths ?? (await this.paths());
    const interpreter = path.join(paths.venv, "bin/python");
    const hasInterpreter = await exists(interpreter);
    const ready =
      hasInterpreter && (await exists(path.join(paths.litellm, "litellm"))) && !this.installing;
    let state: AggregatorConversionRuntime["state"] = "missing";
    if (this.installing) state = "installing";
    else if (this.error) state = "failed";
    else if (ready) state = "ready";
    return {
      paths,
      ...(hasInterpreter ? { interpreter } : {}),
      ready,
      state,
      ...(this.error ? { error: this.error } : {}),
      ...(this.plan ? { installation: this.plan } : {}),
    };
  }

  async inspect(overrides?: Partial<ModelGatewayInstallPaths>): Promise<ModelGatewayInstallation> {
    const paths = overrides
      ? applyPathOverrides(await this.paths(), overrides, this.userHome)
      : undefined;
    const plan = await inspectGatewayInstallation({
      directory: this.runtimeDirectory(),
      userHome: this.userHome,
      ...(paths ? { paths } : {}),
      ...(this.options.probes ? { probes: this.options.probes } : {}),
    });
    this.plan = plan;
    this.chosenPaths = plan.paths;
    this.error = undefined;
    for (const [id, ticket] of this.confirmations) {
      if (ticket.expires <= Date.now()) this.confirmations.delete(id);
    }
    const needsInstall = plan.items.some((item) => item.operation !== "reuse");
    if (plan.canInstall && needsInstall) {
      if (this.confirmations.size >= 64) {
        this.confirmations.delete(this.confirmations.keys().next().value!);
      }
      const confirmationId = randomUUID();
      plan.confirmationId = confirmationId;
      this.confirmations.set(confirmationId, {
        paths: plan.paths,
        plan: withoutConfirmation(plan),
        expires: Date.now() + 10 * 60 * 1000,
      });
    }
    return plan;
  }

  async install(
    confirmationId: string,
    overrides?: Partial<ModelGatewayInstallPaths>,
  ): Promise<void> {
    const ticket = this.confirmations.get(confirmationId);
    if (!ticket || ticket.expires <= Date.now()) {
      throw new Error("请先检查安装计划并确认；确认已过期或已使用。");
    }
    this.confirmations.delete(confirmationId);
    const requested = applyPathOverrides(ticket.paths, overrides, this.userHome);
    if (!isDeepStrictEqual(requested, ticket.paths)) {
      throw new Error("安装路径已修改，请重新检查并确认。");
    }
    if (this.installing) throw new Error("协议转换运行环境正在安装，请等待安装完成。");
    this.installing = true;
    this.error = undefined;
    this.plan = { ...ticket.plan, canInstall: false };
    void this.runInstall(ticket.plan)
      .catch(() => {})
      .finally(() => {
        this.installing = false;
      });
  }

  private async runInstall(plan: ModelGatewayInstallation) {
    let release: (() => Promise<void>) | undefined;
    let packages: Awaited<ReturnType<typeof installLiteLLM>> = undefined;
    try {
      release = await acquireLock(path.join(this.directory, ".conversion-install-lock"), 1000);
      const current = await inspectGatewayInstallation({
        directory: this.runtimeDirectory(),
        userHome: this.userHome,
        paths: plan.paths,
        ...(this.options.probes ? { probes: this.options.probes } : {}),
      });
      if (!isDeepStrictEqual(withoutConfirmation(current), withoutConfirmation(plan))) {
        throw new Error("环境已变化，请重新检查安装计划并确认。");
      }
      const runtime = await installGatewayPython(this.runtimeDirectory(), plan);
      packages = await installLiteLLM(runtime, plan);
      await packages?.commit();
      await packages?.finish().catch(() => {});
      await writePrivateFileAtomic(
        path.join(this.runtimeDirectory(), "runtime.json"),
        JSON.stringify({ ...plan.paths, interpreter: runtime.python }),
      );
      this.plan = { ...plan, canInstall: false };
      this.chosenPaths = plan.paths;
      this.error = undefined;
      await this.options.onInstalled?.();
    } catch (caught) {
      const failure = asGatewayInstallError(caught, "litellm");
      await packages?.rollback().catch(() => {});
      this.error = failure.message;
      this.plan = { ...plan, canInstall: false };
    } finally {
      await packages?.cleanup().catch(() => {});
      await release?.();
    }
  }
}
