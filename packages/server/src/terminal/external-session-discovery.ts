/**
 * B15 外部实时接管 —— 进程身份与独占 lease 发现。
 *
 * 存活的外部原生终端/服务以 (pid, startTime) 作为单调身份：仅 pid 相同不代表同一进程
 * （PID 复用），必须同时匹配启动时间。未证明独占 native lease 的本地终端是共享输入，
 * 显示为非受管状态，strict startup isolation 要求下拒绝 attach。
 */

export interface ProcessSnapshot {
  pid: number;
  /** 进程启动时间（epoch ms），用于识别 PID 复用。 */
  startTime: number;
  executable: string;
  uid: number | null;
  /** 来源 endpoint（如 /dev/ttys000、pty 路径）；null 表示无法证明独占输入。 */
  sourceEndpoint: string | null;
  nativeSession: string | null;
}

/** 外部进程身份即完整快照字段（pid + startTime 为单调身份）。 */
export type ProcessIdentity = ProcessSnapshot;

export interface ExternalSessionDescriptor {
  identity: ProcessIdentity;
  /** 是否证明独占 native lease（唯一持有该 sourceEndpoint）。 */
  exclusiveLease: boolean;
  /** 共享输入（未证明独占 lease）。 */
  shared: boolean;
}

export function isSameProcessIdentity(a: ProcessIdentity, b: ProcessIdentity): boolean {
  return a.pid === b.pid && a.startTime === b.startTime;
}

/** 身份字段是否合法（pid/startTime 为正整数）。 */
export function isValidProcessIdentity(identity: ProcessIdentity): boolean {
  return (
    Number.isInteger(identity.pid) &&
    identity.pid > 0 &&
    Number.isInteger(identity.startTime) &&
    identity.startTime > 0
  );
}

/** 空串 endpoint/nativeSession 归一为 null，与「null 表示无法证明独占」的语义一致。 */
export function normalizeProcessIdentity(identity: ProcessIdentity): ProcessIdentity {
  return {
    ...identity,
    sourceEndpoint: identity.sourceEndpoint === "" ? null : identity.sourceEndpoint,
    nativeSession: identity.nativeSession === "" ? null : identity.nativeSession,
  };
}

/**
 * 只展示身份完整且有终端端点的外部进程。端点归属统计必须覆盖完整快照列表：
 * 隐藏的进程仍可能共享终端，不能因展示过滤而误判独占输入。
 */
export function discoverExternalSessions(
  processes: readonly ProcessSnapshot[],
): ExternalSessionDescriptor[] {
  const normalized = processes.map(normalizeProcessIdentity);
  const endpointOwners = new Map<string, number>();
  for (const process of normalized) {
    if (process.sourceEndpoint !== null) {
      endpointOwners.set(
        process.sourceEndpoint,
        (endpointOwners.get(process.sourceEndpoint) ?? 0) + 1,
      );
    }
  }

  return normalized
    .filter(
      (process) =>
        isValidProcessIdentity(process) &&
        process.pid !== 1 &&
        process.executable.trim().length > 0 &&
        Boolean(process.sourceEndpoint?.trim()),
    )
    .map((process) => {
      const exclusiveLease =
        process.sourceEndpoint !== null && endpointOwners.get(process.sourceEndpoint) === 1;
      return {
        identity: { ...process },
        exclusiveLease,
        shared: !exclusiveLease,
      };
    });
}
