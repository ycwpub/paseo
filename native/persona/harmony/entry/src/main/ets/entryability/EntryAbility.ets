import { UIAbility } from '@kit.AbilityKit';
import { window } from '@kit.ArkUI';
import { foldWindows } from '../platform/FoldWindows';
import { PaseoSession } from '../client/PaseoSession';
import { SurfaceStore } from '../platform/SurfaceStore';
import { LiveSurface } from '../platform/LiveSurface';
import { NativeSessionClient } from '../client/NativeSession';
import { StandaloneRuntime } from '../client/StandaloneRuntime';

export default class EntryAbility extends UIAbility {
  onWindowStageCreate(stage: window.WindowStage): void {
    StandaloneRuntime.bind(this.context);
    foldWindows.bind(stage).then(async (): Promise<void> => {
      await stage.loadContent('pages/Index');
    }).catch((error: Error): void => { console.error('Paseo window unavailable: ' + error.message); });
  }
  onWindowStageDestroy(): void { foldWindows.unbind(); }
  onForeground(): void {
    StandaloneRuntime.prepare().then(async (): Promise<void> => {
      await (await PaseoSession.native()).flush();
      // Production refresh consumers: keep the widget snapshot current and start/update the Live View.
      await SurfaceStore.refresh(this.context);
      await new LiveSurface().refresh();
    }).catch((error: Error): void => { console.info('Paseo reconnect deferred: ' + error.message); });
  }
  onDestroy(): void {
    StandaloneRuntime.disconnect(); foldWindows.unbind();
    SurfaceStore.clear(this.context).catch((error: Error): void => { console.error(error.message); });
  }
}
