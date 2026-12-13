import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { EnrolledTransport, profileKey, HostProfile, HostCredential } from './EnrolledTransport';
import { PaseoSession, ParentSession, SurfaceSnapshot, SurfaceFailure } from './PaseoSession';
import { EnrolledHosts } from '../platform/EnrolledHosts';
import { SessionJournal } from '../platform/SessionJournal';
import { DaemonSocket } from '../platform/DaemonSocket';
import { NativeSessionClient } from './NativeSession';

export class StandaloneRuntime {
  private static context?: common.UIAbilityContext;
  private static hosts?: EnrolledHosts;
  static transport?: EnrolledTransport;
  private static epoch: number = 0;
  private static suspended: boolean = false;
  private static opening?: Promise<void>;
  static bind(context: common.UIAbilityContext): void {
    if (StandaloneRuntime.context !== context) { StandaloneRuntime.disconnect(); StandaloneRuntime.suspended = false; }
    StandaloneRuntime.context = context; StandaloneRuntime.hosts = new EnrolledHosts(context); PaseoSession.bind(context);
  }
  static profiles(): HostProfile[] { return StandaloneRuntime.settings().profiles(); }
  static selected(): HostProfile | undefined { return StandaloneRuntime.settings().selected(); }
  private static settings(): EnrolledHosts {
    if (!StandaloneRuntime.hosts) throw new Error('Standalone Ability is not bound'); return StandaloneRuntime.hosts;
  }
  static async enroll(profile: HostProfile, credential: HostCredential): Promise<void> { await StandaloneRuntime.settings().save(profile, credential); }
  static async select(id: string): Promise<void> { StandaloneRuntime.disconnect(); await StandaloneRuntime.settings().select(id); await StandaloneRuntime.connect(); }
  static async remove(profile: HostProfile): Promise<void> {
    if (StandaloneRuntime.selected()?.id === profile.id) StandaloneRuntime.disconnect(); await StandaloneRuntime.settings().remove(profile);
  }
  static disconnect(): void {
    StandaloneRuntime.epoch++; StandaloneRuntime.suspended = true; StandaloneRuntime.opening = undefined;
    StandaloneRuntime.transport?.disconnect(); StandaloneRuntime.transport = undefined; PaseoSession.revoke();
  }
  static async connect(): Promise<void> { StandaloneRuntime.suspended = false; await StandaloneRuntime.prepare(); }
  static async availableClient(): Promise<NativeSessionClient> {
    try { await StandaloneRuntime.prepare(); }
    catch (error) {
      const transport = StandaloneRuntime.transport; const selected = StandaloneRuntime.settings().selected();
      if (StandaloneRuntime.suspended || !transport || !selected || profileKey(transport.profile) !== profileKey(selected) || !transport.authorized('session.read')) throw error;
    }
    return PaseoSession.native();
  }
  static async prepare(): Promise<void> {
    if (StandaloneRuntime.suspended) throw new SurfaceFailure('unavailable', 'Disconnected; reconnect explicitly');
    if (StandaloneRuntime.opening) return StandaloneRuntime.opening;
    const epoch = StandaloneRuntime.epoch; const work = StandaloneRuntime.open(epoch); StandaloneRuntime.opening = work;
    try { await work; } finally { if (epoch === StandaloneRuntime.epoch) StandaloneRuntime.opening = undefined; }
  }
  private static async open(epoch: number): Promise<void> {
    const profile = StandaloneRuntime.settings().selected(); const context = StandaloneRuntime.context;
    if (!profile || !context) throw new SurfaceFailure('unavailable', 'Select an enrolled host in Host Settings');
    let transport = StandaloneRuntime.transport;
    if (!transport || profileKey(transport.profile) !== profileKey(profile)) {
      const credential = await StandaloneRuntime.settings().credential(profile);
      transport = await EnrolledTransport.open(profile, credential, SessionJournal.forOwner(context, profileKey(profile) + '.transport'), (): DaemonSocket => new DaemonSocket(), (): string => util.generateRandomUUID(true));
      if (epoch !== StandaloneRuntime.epoch) throw new SurfaceFailure('permission_denied', 'Host changed while reading credentials');
      StandaloneRuntime.transport = transport;
      const installed = transport;
      const parent: ParentSession = {
        nativeClient: installed, profileStorageID: profileKey(profile),
        authorized(operation: string): boolean { return installed.authorized(operation); },
        async snapshot(): Promise<SurfaceSnapshot> {
          const client = await PaseoSession.native(); const key = client.selectedKey;
          if (!key) throw new SurfaceFailure('unavailable', 'Select an Agent first');
          const row = await client.load(key); return { revision: row.revision, title: row.title, detail: row.summary, updatedAt: row.updatedAt };
        },
        async openAssistant(): Promise<void> { await context.startAbility({ bundleName: context.applicationInfo.name, abilityName: 'EntryAbility' }); },
        async dispatch(_message: string): Promise<string> { throw new SurfaceFailure('unsupported', 'No device-tools execution authority installed'); }
      };
      PaseoSession.install(parent);
    }
    await transport.connect();
    if (epoch !== StandaloneRuntime.epoch || profileKey(StandaloneRuntime.settings().selected()!) !== profileKey(profile)) { transport.disconnect(); throw new SurfaceFailure('permission_denied', 'Host selection changed during admission'); }
    await (await PaseoSession.native()).flush();
  }
}
