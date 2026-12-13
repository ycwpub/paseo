import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { JournalStore } from '../client/NativeSession';

/** App-private preferences; flush completes before any Paseo action is dispatched. */
export class SessionJournal implements JournalStore {
  private static stores: Map<string, SessionJournal> = new Map();
  static forOwner(context: common.Context, ownerID: string): SessionJournal {
    const found = SessionJournal.stores.get(ownerID);
    if (found) return found;
    const created = new SessionJournal(context, ownerID); SessionJournal.stores.set(ownerID, created); return created;
  }
  private store: preferences.Preferences;
  private constructor(context: common.Context, ownerID: string) {
    // Encode the complete owner, not a lossy character replacement.
    this.store = preferences.getPreferencesSync(context, { name: 'paseo.native.' + encodeURIComponent(ownerID) });
  }
  async read(): Promise<string | undefined> { return this.store.getSync('journal', '') as string || undefined; }
  async write(value: string): Promise<void> { await this.store.put('journal', value); await this.store.flush(); }
}
