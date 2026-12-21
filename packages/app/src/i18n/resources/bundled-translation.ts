import type { SupportedLocale } from "../locales";
import { chineseTranslationOverrides } from "./chinese-translation-overrides";
import { completeTranslationResource, mergeTranslationResources } from "./complete-resource";
import { englishTranslationOverrides } from "./english-translation-overrides";
import { featureTranslationAdditions } from "./feature-additions";
import { localeTranslationOverrides } from "./locale-translation-overrides";
import { modelManagementChinese, modelManagementEnglish } from "./model-management";
import { resourceSourceSettingsResource } from "./resource-source-settings";
import { toolCatalogSettingsResource } from "./tool-catalog-settings";

type NonEnglishLocale = Exclude<SupportedLocale, "en">;

export function buildBundledEnglishTranslation<TEnglish>(base: TEnglish) {
  return mergeTranslationResources(
    mergeTranslationResources(
      base,
      mergeTranslationResources(
        featureTranslationAdditions.en,
        mergeTranslationResources(
          toolCatalogSettingsResource("en"),
          resourceSourceSettingsResource("en"),
        ),
      ),
    ),
    mergeTranslationResources(englishTranslationOverrides, modelManagementEnglish),
  );
}

export function buildBundledLocaleTranslation<TEnglish, TBase>(
  locale: NonEnglishLocale,
  english: TEnglish,
  base: TBase,
): TEnglish {
  const additions = mergeTranslationResources(
    featureTranslationAdditions[locale],
    mergeTranslationResources(
      toolCatalogSettingsResource(locale),
      resourceSourceSettingsResource(locale),
    ),
  );
  const overrides =
    locale === "zh-CN"
      ? mergeTranslationResources(chineseTranslationOverrides, modelManagementChinese)
      : localeTranslationOverrides[locale];
  return completeTranslationResource(
    english,
    mergeTranslationResources(mergeTranslationResources(base, additions), overrides),
  );
}
