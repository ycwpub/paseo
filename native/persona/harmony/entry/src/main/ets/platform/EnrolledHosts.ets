import { common } from '@kit.AbilityKit';
import { preferences } from '@kit.ArkData';
import { asset } from '@kit.AssetStoreKit';
import { util } from '@kit.ArkTS';
import { HostProfile, HostCredential, profileKey, validateHost } from '../client/EnrolledTransport';

interface HostSettings { profiles: HostProfile[]; selected?: string; }
interface BoundCredential { profile: string; credential: HostCredential; }
/** Metadata is app-private; credentials use the OS Asset Store, never preferences or widgets. */
export class EnrolledHosts {
  private settings: preferences.Preferences;
  constructor(context: common.Context) { this.settings = preferences.getPreferencesSync(context, { name: 'paseo.enrolled-hosts' }); }
  private read(): HostSettings {
    const value = JSON.parse(this.settings.getSync('hosts', '{"profiles":[]}') as string) as HostSettings;
    if (!Array.isArray(value.profiles) || value.profiles.length > 50 || new Set(value.profiles.map((p: HostProfile): string => p.id)).size !== value.profiles.length) throw new Error('Invalid enrolled host settings');
    value.profiles.forEach((profile: HostProfile): void => { validateHost(profile); }); return value;
  }
  profiles(): HostProfile[] { return this.read().profiles; }
  selected(): HostProfile | undefined {
    const settings = this.read();
    if (!settings.selected) return undefined;
    const profile = settings.profiles.find((p: HostProfile): boolean => p.id === settings.selected);
    if (!profile) throw new Error('Selected host enrollment is missing'); return profile;
  }
  private alias(profile: HostProfile): Uint8Array { return new util.TextEncoder().encodeInto('paseo.host.' + profile.id); }
  async save(profile: HostProfile, credential: HostCredential): Promise<void> {
    validateHost(profile);
    const secret = credential.kind === 'localCredential' ? credential.token : credential.kind === 'password' ? credential.password : undefined;
    if (!secret || secret.length > 16384) throw new Error('Enrollment credential missing');
    const settings = this.read(); const old = settings.profiles.find((p: HostProfile): boolean => p.id === profile.id);
    if (old && profileKey(old) !== profileKey(profile)) throw new Error('Revoke the old enrollment before changing identity');
    if (!old && settings.profiles.length >= 50) throw new Error('Enrollment settings full');
    const bound: BoundCredential = { profile: profileKey(profile), credential: credential };
    const attributes: asset.AssetMap = new Map();
    attributes.set(asset.Tag.ALIAS, this.alias(profile));
    attributes.set(asset.Tag.SECRET, new util.TextEncoder().encodeInto(JSON.stringify(bound)));
    attributes.set(asset.Tag.ACCESSIBILITY, asset.Accessibility.AFTER_FIRST_UNLOCK);
    attributes.set(asset.Tag.CONFLICT_RESOLUTION, asset.ConflictResolution.OVERWRITE);
    await asset.add(attributes);
    settings.profiles = settings.profiles.filter((p: HostProfile): boolean => p.id !== profile.id).concat(profile);
    await this.settings.put('hosts', JSON.stringify(settings)); await this.settings.flush();
  }
  async credential(profile: HostProfile): Promise<HostCredential> {
    const query: asset.AssetMap = new Map(); query.set(asset.Tag.ALIAS, this.alias(profile)); query.set(asset.Tag.RETURN_TYPE, asset.ReturnType.ALL);
    const rows = await asset.query(query);
    if (rows.length !== 1) throw new Error('Selected host has no available OS credential');
    const bytes = rows[0].get(asset.Tag.SECRET) as Uint8Array;
    const bound = JSON.parse(new util.TextDecoder().decodeWithStream(bytes)) as BoundCredential;
    if (bound.profile !== profileKey(profile)) throw new Error('Credential enrollment identity mismatch');
    return bound.credential;
  }
  async select(id: string): Promise<void> {
    const settings = this.read(); if (!settings.profiles.some((p: HostProfile): boolean => p.id === id)) throw new Error('Host is not enrolled');
    settings.selected = id; await this.settings.put('hosts', JSON.stringify(settings)); await this.settings.flush();
  }
  async remove(profile: HostProfile): Promise<void> {
    const query: asset.AssetMap = new Map(); query.set(asset.Tag.ALIAS, this.alias(profile)); await asset.remove(query);
    const settings = this.read(); settings.profiles = settings.profiles.filter((p: HostProfile): boolean => p.id !== profile.id);
    if (settings.selected === profile.id) settings.selected = undefined;
    await this.settings.put('hosts', JSON.stringify(settings)); await this.settings.flush();
  }
}
