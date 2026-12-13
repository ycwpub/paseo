import { webSocket } from '@kit.NetworkKit';
import { BusinessError } from '@kit.BasicServicesKit';
import { util } from '@kit.ArkTS';
import { WireSocket } from '../client/EnrolledTransport';

export class DaemonSocket implements WireSocket {
  private socket = webSocket.createWebSocket();
  async open(endpoint: string, frame: (text: string) => void, closed: () => void): Promise<void> {
    await new Promise<void>((resolve, reject): void => {
      let settled = false;
      const timer = setTimeout((): void => { if (!settled) { settled = true; reject(new Error('Daemon socket open timed out')); } }, 20000);
      this.socket.on('open', (): void => { if (!settled) { settled = true; clearTimeout(timer); resolve(); } });
      this.socket.on('message', (_error: BusinessError, value: string | ArrayBuffer): void => {
        frame(typeof value === 'string' ? value : new util.TextDecoder().decodeWithStream(new Uint8Array(value)));
      });
      this.socket.on('close', (): void => {
        if (!settled) { settled = true; clearTimeout(timer); reject(new Error('Daemon socket closed during admission')); } closed();
      });
      this.socket.on('error', (error: BusinessError): void => {
        if (!settled) { settled = true; clearTimeout(timer); reject(error); } closed();
      });
      this.socket.connect(endpoint).catch((error: BusinessError): void => {
        if (!settled) { settled = true; clearTimeout(timer); reject(error); }
      });
    });
  }
  async send(text: string): Promise<void> { if (!await this.socket.send(text)) throw new Error('Daemon socket send rejected'); }
  close(): void { this.socket.close().catch((): void => {}); }
}
