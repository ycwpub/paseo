import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { formBindingData, formProvider } from '@kit.FormKit';
import { SurfaceSnapshot, PaseoSession } from '../client/PaseoSession';

/** Projection only: never persist credentials or confirmations in widget storage. */
export class SurfaceStore {
  static readonly name: string = 'paseo.surface';
  static load(context: common.Context): SurfaceSnapshot {
    const store = preferences.getPreferencesSync(context, { name: SurfaceStore.name });
    const raw = store.getSync('snapshot', '') as string;
    if (!raw) return { revision: 1, title: 'Paseo', detail: 'No connected session snapshot', updatedAt: 0 };
    const snapshot = JSON.parse(raw) as SurfaceSnapshot;
    if (Date.now() - snapshot.updatedAt > 300000)
      return { revision: snapshot.revision, title: 'Paseo', detail: 'Snapshot stale; open Paseo', updatedAt: snapshot.updatedAt };
    return snapshot;
  }
  static binding(context: common.Context): formBindingData.FormBindingData {
    const snapshot = SurfaceStore.load(context);
    return formBindingData.createFormBindingData({ title: snapshot.title, detail: snapshot.detail });
  }
  static async refresh(context: common.Context): Promise<void> {
    const snapshot = await PaseoSession.snapshot();
    const store = await preferences.getPreferences(context, { name: SurfaceStore.name });
    PaseoSession.require('surface.snapshot');
    await store.put('snapshot', JSON.stringify(snapshot)); await store.flush();
    await SurfaceStore.updateForms(context);
  }
  static async clear(context: common.Context): Promise<void> {
    const store = await preferences.getPreferences(context, { name: SurfaceStore.name });
    await store.delete('snapshot'); await store.flush(); await SurfaceStore.updateForms(context);
  }
  static forms(context: common.Context): string[] {
    const store = preferences.getPreferencesSync(context, { name: SurfaceStore.name });
    return JSON.parse(store.getSync('forms', '[]') as string) as string[];
  }
  static async record(context: common.Context, id: string, remove: boolean): Promise<void> {
    const forms = SurfaceStore.forms(context).filter((value: string): boolean => value !== id);
    if (!remove) forms.push(id);
    const store = await preferences.getPreferences(context, { name: SurfaceStore.name });
    await store.put('forms', JSON.stringify(forms)); await store.flush();
  }
  private static async updateForms(context: common.Context): Promise<void> {
    const binding = SurfaceStore.binding(context);
    for (const id of SurfaceStore.forms(context)) await formProvider.updateForm(id, binding);
  }
}
