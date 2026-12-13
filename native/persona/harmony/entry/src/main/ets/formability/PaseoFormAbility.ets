import { Want } from '@kit.AbilityKit';
import { FormExtensionAbility, formBindingData } from '@kit.FormKit';
import { SurfaceStore } from '../platform/SurfaceStore';

export default class PaseoFormAbility extends FormExtensionAbility {
  onAddForm(want: Want): formBindingData.FormBindingData {
    const id = want.parameters?.['ohos.extra.param.key.form_identity'] as string;
    if (id) SurfaceStore.record(this.context, id, false).catch((error: Error): void => { console.error(error.message); });
    try { return SurfaceStore.binding(this.context); }
    catch (error) { return formBindingData.createFormBindingData({ title: 'Paseo unavailable', detail: (error as Error).message }); }
  }
  onRemoveForm(id: string): void {
    SurfaceStore.record(this.context, id, true).catch((error: Error): void => { console.error(error.message); });
  }
}
