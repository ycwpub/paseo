import { ar as arBase } from "./ar";
import { chineseTranslationOverrides } from "./chinese-translation-overrides";
import { completeTranslationResource, mergeTranslationResources } from "./complete-resource";
import { en as enBase } from "./en";
import { englishTranslationOverrides } from "./english-translation-overrides";
import { es as esBase } from "./es";
import { featureTranslationAdditions } from "./feature-additions";
import { fr as frBase } from "./fr";
import { ja as jaBase } from "./ja";
import { ko as koBase } from "./ko";
import { localeTranslationOverrides } from "./locale-translation-overrides";
import { ptBR as ptBRBase } from "./pt-BR";
import { ru as ruBase } from "./ru";
import { toolCatalogSettingsResource } from "./tool-catalog-settings";
import { zhCN as zhCNBase } from "./zh-CN";
import { modelManagementEnglish, modelManagementChinese } from "./model-management";

export const en = mergeTranslationResources(
  mergeTranslationResources(
    enBase,
    mergeTranslationResources(featureTranslationAdditions.en, toolCatalogSettingsResource("en")),
  ),
  mergeTranslationResources(englishTranslationOverrides, modelManagementEnglish),
);

export const ar = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      arBase,
      mergeTranslationResources(featureTranslationAdditions.ar, toolCatalogSettingsResource("ar")),
    ),
    localeTranslationOverrides.ar,
  ),
);
export const es = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      esBase,
      mergeTranslationResources(featureTranslationAdditions.es, toolCatalogSettingsResource("es")),
    ),
    localeTranslationOverrides.es,
  ),
);
export const fr = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      frBase,
      mergeTranslationResources(featureTranslationAdditions.fr, toolCatalogSettingsResource("fr")),
    ),
    localeTranslationOverrides.fr,
  ),
);
export const ja = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      jaBase,
      mergeTranslationResources(featureTranslationAdditions.ja, toolCatalogSettingsResource("ja")),
    ),
    localeTranslationOverrides.ja,
  ),
);
export const ko = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      koBase,
      mergeTranslationResources(featureTranslationAdditions.ko, toolCatalogSettingsResource("ko")),
    ),
    localeTranslationOverrides.ko,
  ),
);
export const ptBR = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      ptBRBase,
      mergeTranslationResources(
        featureTranslationAdditions["pt-BR"],
        toolCatalogSettingsResource("pt-BR"),
      ),
    ),
    localeTranslationOverrides["pt-BR"],
  ),
);
export const ru = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      ruBase,
      mergeTranslationResources(featureTranslationAdditions.ru, toolCatalogSettingsResource("ru")),
    ),
    localeTranslationOverrides.ru,
  ),
);
export const zhCN = completeTranslationResource(
  en,
  mergeTranslationResources(
    mergeTranslationResources(
      zhCNBase,
      mergeTranslationResources(
        featureTranslationAdditions["zh-CN"],
        toolCatalogSettingsResource("zh-CN"),
      ),
    ),
    mergeTranslationResources(chineseTranslationOverrides, modelManagementChinese),
  ),
);
