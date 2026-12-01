import { z } from "zod";

export const ProfileDefaultPreferenceSchema = z.strictObject({
  mode: z.enum(["fixed", "remember-last"]),
  fixedProfileId: z.string().trim().min(1).optional(),
  lastProfileId: z.string().trim().min(1).optional(),
});
export type ProfileDefaultPreference = z.infer<typeof ProfileDefaultPreferenceSchema>;
export const ProfileDefaultsByServerSchema = z.record(z.string(), ProfileDefaultPreferenceSchema);
export const ProfileDefaultPreferencesSchema = z.strictObject({
  profileDefaultsByServer: ProfileDefaultsByServerSchema.optional(),
});
export type ProfileDefaultPreferences = z.infer<typeof ProfileDefaultPreferencesSchema>;
