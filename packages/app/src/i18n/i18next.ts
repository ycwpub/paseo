import { createInstance, type BackendModule } from "i18next";
import { initReactI18next } from "react-i18next";
import { observeI18nInit } from "./init";
import {
  buildBundledEnglishTranslation,
  buildBundledLocaleTranslation,
} from "./resources/bundled-translation";
import { en as enBase } from "./resources/en";
import { zhCN as zhCNBase } from "./resources/zh-CN";

const en = buildBundledEnglishTranslation(enBase);
const zhCN = buildBundledLocaleTranslation("zh-CN", en, zhCNBase);

// Literal requires keep every locale bundled for offline use, while evaluating
// its resource module only when selected. Synchronous reads preserve the language
// provider's contract: translations are ready before it renders children.
const bundledTranslations: BackendModule = {
  type: "backend",
  init() {},
  read(language, _namespace, callback) {
    switch (language) {
      case "en":
        callback(null, en);
        return;
      case "ar":
        callback(null, buildBundledLocaleTranslation("ar", en, require("./resources/ar").ar));
        return;
      case "es":
        callback(null, buildBundledLocaleTranslation("es", en, require("./resources/es").es));
        return;
      case "fr":
        callback(null, buildBundledLocaleTranslation("fr", en, require("./resources/fr").fr));
        return;
      case "ja":
        callback(null, buildBundledLocaleTranslation("ja", en, require("./resources/ja").ja));
        return;
      case "ko":
        callback(null, buildBundledLocaleTranslation("ko", en, require("./resources/ko").ko));
        return;
      case "pt-BR":
        callback(
          null,
          buildBundledLocaleTranslation("pt-BR", en, require("./resources/pt-BR").ptBR),
        );
        return;
      case "ru":
        callback(null, buildBundledLocaleTranslation("ru", en, require("./resources/ru").ru));
        return;
      case "zh-CN":
        callback(null, zhCN);
        return;
      default:
        callback(null, undefined);
    }
  },
};

const i18n = createInstance();

observeI18nInit(
  i18n
    .use(bundledTranslations)
    .use(initReactI18next)
    .init({
      compatibilityJSON: "v4",
      fallbackLng: "en",
      lng: "zh-CN",
      partialBundledLanguages: true,
      resources: {
        "zh-CN": { translation: zhCN },
      },
      interpolation: {
        escapeValue: false,
      },
      react: {
        useSuspense: false,
      },
    }),
);

export { i18n };
