import { display, window } from '@kit.ArkUI';
import { PaseoSession, SurfaceFailure } from '../client/PaseoSession';

export class FoldWindows {
  private main: window.Window | undefined;
  private stage: window.WindowStage | undefined;
  private detached: window.Window[] = [];
  private foldChanged: (status: display.FoldStatus) => void = (status: display.FoldStatus): void => {
    AppStorage.setOrCreate<number>('paseo.foldStatus', status);
  };
  private sizeChanged: (size: window.Size) => void = (size: window.Size): void => {
    AppStorage.setOrCreate<number>('paseo.width', size.width);
  };
  async bind(stage: window.WindowStage): Promise<void> {
    this.unbind();
    this.stage = stage; this.main = await stage.getMainWindow();
    this.main.on('windowSizeChange', this.sizeChanged);
    this.sizeChanged(this.main.getWindowProperties().windowRect);
    if (display.isFoldable()) {
      this.foldChanged(display.getFoldStatus());
      display.on('foldStatusChange', this.foldChanged);
    }
  }
  async openDetached(): Promise<void> {
    PaseoSession.require('surface.open');
    if (!this.stage) throw new SurfaceFailure('unavailable', 'Main window stage unavailable');
    const created = await this.stage.createSubWindow('PaseoSession' + Date.now().toString());
    try {
      await created.loadContent('pages/Index');
      await created.showWindow();
      this.detached.push(created);
    } catch (error) { await created.destroyWindow(); throw error; }
  }
  unbind(): void {
    this.main?.off('windowSizeChange', this.sizeChanged);
    if (display.isFoldable()) display.off('foldStatusChange', this.foldChanged);
    this.main = undefined; this.stage = undefined;
    this.detached.forEach((value: window.Window): void => { value.destroyWindow().catch((): void => {}); });
    this.detached = [];
  }
}
export const foldWindows: FoldWindows = new FoldWindows();
