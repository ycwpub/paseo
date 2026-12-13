import { PaseoSession } from '../client/PaseoSession';
import { foldWindows } from '../platform/FoldWindows';
import { SessionKey, SessionProjection, SessionMessage, ActionKind, ActionEntry } from '../client/NativeSession';
import { util } from '@kit.ArkTS';
import { StandaloneRuntime } from '../client/StandaloneRuntime';
import { HostProfile } from '../client/EnrolledTransport';

interface ApprovalRow { id: string; title: string; }

@Entry
@Component
struct Index {
  @State status: string = 'Select an enrolled Paseo host';
  @State hosts: HostProfile[] = [];
  @State hostName: string = '';
  @State endpoint: string = '';
  @State serverID: string = '';
  @State ownerID: string = '';
  @State credential: string = '';
  @State usePassword: boolean = false;
  @State approvals: ApprovalRow[] = [];
  @State sessions: SessionProjection[] = [];
  @State selected: SessionKey | undefined = undefined;
  @State messages: SessionMessage[] = [];
  @State draft: string = '';
  @State revision: number = 0;
  @StorageLink('paseo.width') width: number = 0;
  @StorageLink('paseo.foldStatus') foldStatus: number = 0;
  aboutToAppear(): void { this.hosts = StandaloneRuntime.profiles(); this.refresh(); }
  private async refresh(): Promise<void> {
    try {
      const client = await StandaloneRuntime.availableClient(); this.selected = client.selectedKey;
      this.sessions = await client.list(); await client.flush();
      if (this.selected) await this.select(this.selected);
    } catch (error) { this.sessions = []; this.messages = []; this.selected = undefined; this.approvals = []; this.status = (error as Error).message; }
  }
  private async select(key: SessionKey): Promise<void> {
    try {
      const client = await PaseoSession.native(); await client.restore(key); this.selected = key;
      const projection = await client.load(key); this.messages = projection.messages; this.revision = projection.revision;
      this.status = (client.connected ? '' : 'Offline cache: ') + projection.title + ': ' + projection.summary;
      this.approvals = (StandaloneRuntime.transport?.approvals ?? []).filter((p): boolean => p.agentId === key.sessionID).map((p): ApprovalRow => {
        const request = p.request as Record<string, string>; return { id: request.id, title: request.title ?? request.name };
      });
    } catch (error) { this.status = (error as Error).message; }
  }
  private async action(kind: ActionKind): Promise<void> {
    try {
      if (!this.selected) throw new Error('Select a Paseo session first');
      const client = await PaseoSession.native();
      const id = util.generateRandomUUID(true);
      await client.enqueue({ id: id, key: this.selected, revision: 1, kind: kind, text: kind === 'seen' ? this.revision.toString() : this.draft, expiresAt: Date.now() + 86400000 });
      this.draft = ''; this.status = 'Saved locally'; await client.flush();
      const entry = client.entries.find((row: ActionEntry): boolean => row.action.id === id);
      this.status = entry?.state === 'acknowledged' ? 'Acknowledged' : 'Queued or awaiting receipt';
    } catch (error) { this.status = (error as Error).message; }
  }
  private async enroll(): Promise<void> {
    try {
      const profile: HostProfile = { id: util.generateRandomUUID(true), ownerID: this.ownerID, serverID: this.serverID, endpoint: this.endpoint, clientID: util.generateRandomUUID(true), name: this.hostName };
      await StandaloneRuntime.enroll(profile, this.usePassword ? { kind: 'password', password: this.credential } : { kind: 'localCredential', token: this.credential });
      this.hosts = StandaloneRuntime.profiles(); this.status = 'Enrollment saved. Select the host to authenticate.';
    } catch (error) { this.status = (error as Error).message; }
    finally { this.credential = ''; }
  }
  private async approve(id: string, allow: boolean): Promise<void> {
    try {
      const transport = StandaloneRuntime.transport;
      if (!this.selected || !transport) throw new Error('Select a connected Agent');
      await transport.approve(this.selected, id, allow); this.status = 'Approval sent; awaiting daemon resolution';
    } catch (error) { this.status = (error as Error).message; }
  }
  build() {
    Scroll() { Column({ space: 16 }) {
      Text('Paseo Persona').fontSize(28)
      Text(this.status)
      Text('Enrolled Host Settings')
      ForEach(this.hosts, (host: HostProfile): void => {
        Row() {
          Button(host.name).onClick(async (): Promise<void> => {
            this.sessions = []; this.messages = []; this.selected = undefined;
            try { await StandaloneRuntime.select(host.id); await this.refresh(); } catch (error) { this.status = (error as Error).message; }
          })
          Button('Revoke').onClick(async (): Promise<void> => {
            try { await StandaloneRuntime.remove(host); this.hosts = StandaloneRuntime.profiles(); this.sessions = []; this.messages = []; this.selected = undefined; } catch (error) { this.status = (error as Error).message; }
          })
        }
      }, (host: HostProfile): string => host.id)
      TextInput({ placeholder: 'Host name', text: this.hostName }).onChange((value: string): void => { this.hostName = value; })
      TextInput({ placeholder: 'Enrolled wss endpoint', text: this.endpoint }).onChange((value: string): void => { this.endpoint = value; })
      TextInput({ placeholder: 'Pinned server ID', text: this.serverID }).onChange((value: string): void => { this.serverID = value; })
      TextInput({ placeholder: 'Enrolled owner ID', text: this.ownerID }).onChange((value: string): void => { this.ownerID = value; })
      Toggle({ type: ToggleType.Switch, isOn: this.usePassword }).onChange((value: boolean): void => { this.usePassword = value; })
      Text('Password instead of enrollment token')
      TextInput({ placeholder: 'Credential (OS Asset Store only)', text: this.credential }).type(InputType.Password).onChange((value: string): void => { this.credential = value; })
      Button('Save Enrollment').onClick(async (): Promise<void> => { await this.enroll(); })
      Row() {
        Button('Connect').onClick(async (): Promise<void> => { try { await StandaloneRuntime.connect(); await this.refresh(); } catch (error) { this.status = (error as Error).message; } })
        Button('Disconnect').onClick((): void => { StandaloneRuntime.disconnect(); this.sessions = []; this.messages = []; this.selected = undefined; this.approvals = []; this.status = 'Disconnected'; })
      }
      ForEach(this.sessions, (row: SessionProjection): void => {
        Button(row.title).onClick(async (): Promise<void> => { await this.select(row.key); })
      }, (row: SessionProjection): string => JSON.stringify(row.key))
      ForEach(this.messages, (message: SessionMessage): void => { Text(message.role + ': ' + message.text); }, (message: SessionMessage): string => message.id)
      ForEach(this.approvals, (approval: ApprovalRow): void => {
        Column() {
          Text(approval.title)
          Row() { Button('Allow').onClick(async (): Promise<void> => { await this.approve(approval.id, true); }); Button('Deny').onClick(async (): Promise<void> => { await this.approve(approval.id, false); }); }
        }
      }, (approval: ApprovalRow): string => approval.id)
      TextInput({ placeholder: 'Message or todo', text: this.draft }).onChange((value: string): void => { this.draft = value; })
      Row({ space: 8 }) {
        Button('Send').onClick(async (): Promise<void> => { await this.action('message'); })
        Button('Todo').onClick(async (): Promise<void> => { await this.action('todo'); })
        Button('Seen').onClick(async (): Promise<void> => { await this.action('seen'); })
      }
      Text('Window ' + this.width.toString() + ' px; fold posture ' + this.foldStatus.toString())
      Button('Connected Session').onClick(async (): Promise<void> => {
        try { await this.refresh(); }
        catch (error) { this.status = (error as Error).message; }
      })
      Button('Open Assistant').onClick(async (): Promise<void> => {
        try { await PaseoSession.open(); } catch (error) { this.status = (error as Error).message; }
      })
      Button('Detached Session Window').onClick(async (): Promise<void> => {
        try { await foldWindows.openDetached(); } catch (error) { this.status = (error as Error).message; }
      })
    }.padding(24).width('100%') }.height('100%')
  }
}
