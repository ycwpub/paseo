import { common } from '@kit.AbilityKit';
import { NativeSessionClient, NativeParentSession } from './NativeSession';
import { SessionJournal } from '../platform/SessionJournal';

export interface SurfaceSnapshot {
  revision: number;
  title: string;
  detail: string;
  updatedAt: number;
}
/** Parent owns credentials, device-tools schema validation, confirmation, journaling and receipt ACKs. */
export interface ParentSession {
  nativeClient?: NativeParentSession;
  profileStorageID?: string;
  snapshot(): Promise<SurfaceSnapshot>;
  openAssistant(): Promise<void>;
  dispatch(message: string): Promise<string>;
  authorized(operation: string): boolean;
}
export class SurfaceFailure extends Error {
  code: string;
  constructor(code: string, message: string) { super(message); this.code = code; }
}
export class PaseoSession {
  private static parent: ParentSession | undefined;
  private static context: common.Context | undefined;
  private static nativeSession: NativeSessionClient | undefined;
  private static opening: Promise<NativeSessionClient> | undefined;
  static install(session: ParentSession): void { PaseoSession.revoke(); PaseoSession.parent = session; }
  static bind(context: common.Context): void { PaseoSession.context = context; }
  static revoke(): void {
    PaseoSession.nativeSession?.revoke(); PaseoSession.nativeSession = undefined;
    PaseoSession.opening = undefined; PaseoSession.parent = undefined;
  }
  static async native(): Promise<NativeSessionClient> {
    if (PaseoSession.nativeSession) return PaseoSession.nativeSession;
    if (PaseoSession.opening) return PaseoSession.opening;
    const operation = PaseoSession.openNative(); PaseoSession.opening = operation;
    try { return await operation; }
    finally { if (PaseoSession.opening === operation) PaseoSession.opening = undefined; }
  }
  private static async openNative(): Promise<NativeSessionClient> {
    const parent = PaseoSession.parent; const context = PaseoSession.context;
    if (!parent?.nativeClient || !context) throw new SurfaceFailure('unavailable', 'Authoritative Paseo native client is not installed');
    const client = await NativeSessionClient.open(parent.nativeClient, SessionJournal.forOwner(context, parent.profileStorageID ?? parent.nativeClient.ownerID));
    if (PaseoSession.parent !== parent) { client.revoke(); throw new SurfaceFailure('permission_denied', 'Paseo session changed'); }
    PaseoSession.nativeSession = client; return client;
  }
  static require(operation: string): ParentSession {
    const session = PaseoSession.parent;
    if (!session) throw new SurfaceFailure('unavailable', 'Parent Paseo session is not registered');
    if (!session.authorized(operation)) throw new SurfaceFailure('permission_denied', 'Paseo permission absent or revoked');
    return session;
  }
  static async snapshot(): Promise<SurfaceSnapshot> {
    const session = PaseoSession.require('surface.snapshot');
    const result = await session.snapshot();
    if (PaseoSession.parent !== session) throw new SurfaceFailure('permission_denied', 'Session changed during projection');
    PaseoSession.require('surface.snapshot');
    if (!Number.isSafeInteger(result.revision) || result.revision < 1 || !Number.isFinite(result.updatedAt) ||
        typeof result.title !== 'string' || typeof result.detail !== 'string')
      throw new SurfaceFailure('invalid_request', 'Invalid Paseo snapshot');
    return { revision: result.revision, title: result.title.slice(0, 200), detail: result.detail.slice(0, 2000), updatedAt: result.updatedAt };
  }
  static async open(): Promise<void> { await PaseoSession.require('surface.open').openAssistant(); }
  static async dispatch(message: string): Promise<string> {
    // Message is the unchanged existing Paseo device-tools envelope, not a PersonaWire request.
    return await PaseoSession.require('device-tools:execute').dispatch(message);
  }
}
