import { ar as arBase } from "./ar";
import {
  buildBundledEnglishTranslation,
  buildBundledLocaleTranslation,
} from "./bundled-translation";
import { en as enBase } from "./en";
import { es as esBase } from "./es";
import { fr as frBase } from "./fr";
import { ja as jaBase } from "./ja";
import { ko as koBase } from "./ko";
import { ptBR as ptBRBase } from "./pt-BR";
import { ru as ruBase } from "./ru";
import { zhCN as zhCNBase } from "./zh-CN";

export const en = buildBundledEnglishTranslation(enBase);
export const ar = buildBundledLocaleTranslation("ar", en, arBase);
export const es = buildBundledLocaleTranslation("es", en, esBase);
export const fr = buildBundledLocaleTranslation("fr", en, frBase);
export const ja = buildBundledLocaleTranslation("ja", en, jaBase);
export const ko = buildBundledLocaleTranslation("ko", en, koBase);
export const ptBR = buildBundledLocaleTranslation("pt-BR", en, ptBRBase);
export const ru = buildBundledLocaleTranslation("ru", en, ruBase);
export const zhCN = buildBundledLocaleTranslation("zh-CN", en, zhCNBase);
