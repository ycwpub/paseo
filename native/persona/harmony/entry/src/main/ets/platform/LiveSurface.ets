import { liveViewManager } from '@kit.LiveViewKit';
import { PaseoSession, SurfaceFailure } from '../client/PaseoSession';

/** Real LiveViewKit lifecycle; signing/service enablement failures propagate, never simulated. */
export class LiveSurface {
  private active: boolean = false;
  private sequence: number = 0;
  private payload: liveViewManager.LiveView | undefined;
  async refresh(): Promise<void> {
    PaseoSession.require('surface.liveview');
    if (!await liveViewManager.isLiveViewEnabled())
      throw new SurfaceFailure('permission_denied', 'Enable Live Views and the HarmonyOS signing capability');
    const snapshot = await PaseoSession.snapshot();
    const primary: liveViewManager.PrimaryData = {
      title: snapshot.title, content: [{ text: snapshot.detail }], keepTime: 300
    };
    const capsule: liveViewManager.TextCapsule = {
      type: liveViewManager.CapsuleType.CAPSULE_TYPE_TEXT, status: 1,
      icon: 'paseo_live.png', backgroundColor: '#20252e', title: 'Paseo', content: snapshot.title
    };
    const view: liveViewManager.LiveView = {
      id: 701, event: 'paseo.session', sequence: ++this.sequence, isMute: true,
      lifeCycleMode: liveViewManager.LifeCycleMode.AUTO_STOP_WHEN_APP_TERMINATE,
      liveViewData: { primary: primary, capsule: capsule }
    };
    PaseoSession.require('surface.liveview');
    if (this.active) await liveViewManager.updateLiveView(view); else await liveViewManager.startLiveView(view);
    this.payload = view; this.active = true;
  }
  async stop(): Promise<void> {
    if (!this.active || !this.payload) throw new SurfaceFailure('unavailable', 'No active Live View');
    const payload = this.payload; payload.sequence = ++this.sequence;
    await liveViewManager.stopLiveView(payload);
    this.active = false; this.payload = undefined;
  }
}
