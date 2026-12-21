import type { SupportedLocale } from "../locales";

const en = {
  titles: {
    skills: "Skill download source and updates",
    tools: "Tool download source and updates",
  },
  sourceLabel: "Download source",
  sourceHint: "Reuse the plugin registry or a configured plugin marketplace.",
  sources: {
    pluginRegistry: "Plugin registry (default)",
    pluginMarketplace: "Plugin marketplace: {{name}}",
  },
  checkNow: "Check for updates",
  lastChecked: "Last checked: {{time}}",
  neverChecked: "Not checked yet",
  intervalHint:
    "Checks every 30 minutes while the app is connected. Updates are never applied automatically.",
  checkFailed: "Update check failed",
  availableUpdates: "{{count}} update(s) available",
  updateAll: "Update all",
  update: "Update",
  updateNamed: "Update {{name}}",
  empty: "No updates available from this download source.",
  resourceTypes: { skill: "Skill", mcp: "MCP tool", runtime: "Runtime tool" },
  updatedOne: "Updated {{name}}",
  updatedMany: "Updated {{count}} plugin(s)",
  updateFailed: "Update failed: {{message}}",
  updateFailedGeneric: "Update failed",
};

type ResourceSourcesCopy = {
  [K in keyof typeof en]: K extends "titles" | "sources" | "resourceTypes"
    ? Record<keyof (typeof en)[K], string>
    : string;
};

const resourceSourcesCopy: Record<SupportedLocale, ResourceSourcesCopy> = {
  en,
  "zh-CN": {
    titles: {
      skills: "技能下载源与更新",
      tools: "工具下载源与更新",
    },
    sourceLabel: "下载源",
    sourceHint: "复用插件 Registry 或已配置的插件市场作为下载源。",
    sources: {
      pluginRegistry: "插件 Registry（默认）",
      pluginMarketplace: "插件市场：{{name}}",
    },
    checkNow: "检查更新",
    lastChecked: "上次检查：{{time}}",
    neverChecked: "尚未检查更新",
    intervalHint: "应用连接期间每 30 分钟自动检查一次，只检测更新，不会自动应用。",
    checkFailed: "检查更新失败",
    availableUpdates: "{{count}} 项可用更新",
    updateAll: "一键更新全部",
    update: "更新",
    updateNamed: "更新 {{name}}",
    empty: "当前下载源没有可用更新。",
    resourceTypes: { skill: "技能", mcp: "MCP 工具", runtime: "运行时工具" },
    updatedOne: "已更新 {{name}}",
    updatedMany: "已更新 {{count}} 个插件",
    updateFailed: "更新失败：{{message}}",
    updateFailedGeneric: "更新失败",
  },
  ar: {
    titles: {
      skills: "مصدر تنزيل المهارات والتحديثات",
      tools: "مصدر تنزيل الأدوات والتحديثات",
    },
    sourceLabel: "مصدر التنزيل",
    sourceHint: "أعد استخدام سجل الإضافات (Registry) أو سوق إضافات مُعد كـ مصدر تنزيل.",
    sources: {
      pluginRegistry: "سجل الإضافات (افتراضي)",
      pluginMarketplace: "سوق الإضافات: {{name}}",
    },
    checkNow: "التحقق من التحديثات",
    lastChecked: "آخر تحقق: {{time}}",
    neverChecked: "لم يتم التحقق بعد",
    intervalHint: "يتحقق كل 30 دقيقة أثناء اتصال التطبيق. لا تُطبَّق التحديثات تلقائيًا.",
    checkFailed: "فشل التحقق من التحديثات",
    availableUpdates: "{{count}} تحديث متاح",
    updateAll: "تحديث الكل",
    update: "تحديث",
    updateNamed: "تحديث {{name}}",
    empty: "لا توجد تحديثات متاحة من مصدر التنزيل هذا.",
    resourceTypes: { skill: "مهارة", mcp: "أداة MCP", runtime: "أداة وقت التشغيل" },
    updatedOne: "تم تحديث {{name}}",
    updatedMany: "تم تحديث {{count}} إضافة",
    updateFailed: "فشل التحديث: {{message}}",
    updateFailedGeneric: "فشل التحديث",
  },
  es: {
    titles: {
      skills: "Fuente de descarga y actualizaciones de habilidades",
      tools: "Fuente de descarga y actualizaciones de herramientas",
    },
    sourceLabel: "Fuente de descarga",
    sourceHint:
      "Reutiliza el registro de plugins o un mercado de plugins configurado como fuente de descarga.",
    sources: {
      pluginRegistry: "Registro de plugins (predeterminado)",
      pluginMarketplace: "Mercado de plugins: {{name}}",
    },
    checkNow: "Buscar actualizaciones",
    lastChecked: "Última comprobación: {{time}}",
    neverChecked: "Aún no se ha comprobado",
    intervalHint:
      "Comprueba cada 30 minutos mientras la aplicación está conectada. Las actualizaciones nunca se aplican automáticamente.",
    checkFailed: "Error al buscar actualizaciones",
    availableUpdates: "{{count}} actualización(es) disponible(s)",
    updateAll: "Actualizar todo",
    update: "Actualizar",
    updateNamed: "Actualizar {{name}}",
    empty: "No hay actualizaciones disponibles en esta fuente de descarga.",
    resourceTypes: {
      skill: "Habilidad",
      mcp: "Herramienta MCP",
      runtime: "Herramienta de ejecución",
    },
    updatedOne: "Se actualizó {{name}}",
    updatedMany: "Se actualizaron {{count}} plugin(s)",
    updateFailed: "Error al actualizar: {{message}}",
    updateFailedGeneric: "Error al actualizar",
  },
  fr: {
    titles: {
      skills: "Source de téléchargement et mises à jour des compétences",
      tools: "Source de téléchargement et mises à jour des outils",
    },
    sourceLabel: "Source de téléchargement",
    sourceHint:
      "Réutilisez le registre de plugins ou une place de marché de plugins configurée comme source de téléchargement.",
    sources: {
      pluginRegistry: "Registre de plugins (par défaut)",
      pluginMarketplace: "Place de marché de plugins : {{name}}",
    },
    checkNow: "Rechercher des mises à jour",
    lastChecked: "Dernière vérification : {{time}}",
    neverChecked: "Pas encore vérifié",
    intervalHint:
      "Vérifie toutes les 30 minutes tant que l'application est connectée. Les mises à jour ne sont jamais appliquées automatiquement.",
    checkFailed: "Échec de la recherche de mises à jour",
    availableUpdates: "{{count}} mise(s) à jour disponible(s)",
    updateAll: "Tout mettre à jour",
    update: "Mettre à jour",
    updateNamed: "Mettre à jour {{name}}",
    empty: "Aucune mise à jour disponible depuis cette source de téléchargement.",
    resourceTypes: { skill: "Compétence", mcp: "Outil MCP", runtime: "Outil d'exécution" },
    updatedOne: "{{name}} mis à jour",
    updatedMany: "{{count}} plugin(s) mis à jour",
    updateFailed: "Échec de la mise à jour : {{message}}",
    updateFailedGeneric: "Échec de la mise à jour",
  },
  ja: {
    titles: {
      skills: "スキルのダウンロード元と更新",
      tools: "ツールのダウンロード元と更新",
    },
    sourceLabel: "ダウンロード元",
    sourceHint:
      "プラグイン Registry または設定済みのプラグインマーケットプレイスをダウンロード元として再利用します。",
    sources: {
      pluginRegistry: "プラグイン Registry（既定）",
      pluginMarketplace: "プラグインマーケットプレイス：{{name}}",
    },
    checkNow: "更新を確認",
    lastChecked: "前回の確認：{{time}}",
    neverChecked: "未確認",
    intervalHint: "アプリ接続中は 30 分ごとに確認します。更新は自動適用されません。",
    checkFailed: "更新の確認に失敗しました",
    availableUpdates: "{{count}} 件の更新が利用可能",
    updateAll: "すべて更新",
    update: "更新",
    updateNamed: "{{name}} を更新",
    empty: "このダウンロード元に利用可能な更新はありません。",
    resourceTypes: { skill: "スキル", mcp: "MCP ツール", runtime: "ランタイムツール" },
    updatedOne: "{{name}} を更新しました",
    updatedMany: "{{count}} 個のプラグインを更新しました",
    updateFailed: "更新に失敗しました：{{message}}",
    updateFailedGeneric: "更新に失敗しました",
  },
  ko: {
    titles: {
      skills: "스킬 다운로드 소스 및 업데이트",
      tools: "도구 다운로드 소스 및 업데이트",
    },
    sourceLabel: "다운로드 소스",
    sourceHint:
      "플러그인 Registry 또는 설정된 플러그인 마켓플레이스를 다운로드 소스로 재사용합니다.",
    sources: {
      pluginRegistry: "플러그인 Registry(기본값)",
      pluginMarketplace: "플러그인 마켓플레이스: {{name}}",
    },
    checkNow: "업데이트 확인",
    lastChecked: "마지막 확인: {{time}}",
    neverChecked: "아직 확인하지 않음",
    intervalHint: "앱이 연결된 동안 30분마다 확인합니다. 업데이트는 자동으로 적용되지 않습니다.",
    checkFailed: "업데이트 확인 실패",
    availableUpdates: "사용 가능한 업데이트 {{count}}개",
    updateAll: "모두 업데이트",
    update: "업데이트",
    updateNamed: "{{name}} 업데이트",
    empty: "이 다운로드 소스에서 사용 가능한 업데이트가 없습니다.",
    resourceTypes: { skill: "스킬", mcp: "MCP 도구", runtime: "런타임 도구" },
    updatedOne: "{{name}} 업데이트됨",
    updatedMany: "플러그인 {{count}}개 업데이트됨",
    updateFailed: "업데이트 실패: {{message}}",
    updateFailedGeneric: "업데이트 실패",
  },
  "pt-BR": {
    titles: {
      skills: "Fonte de download e atualizações de habilidades",
      tools: "Fonte de download e atualizações de ferramentas",
    },
    sourceLabel: "Fonte de download",
    sourceHint:
      "Reutilize o registro de plugins ou um marketplace de plugins configurado como fonte de download.",
    sources: {
      pluginRegistry: "Registro de plugins (padrão)",
      pluginMarketplace: "Marketplace de plugins: {{name}}",
    },
    checkNow: "Verificar atualizações",
    lastChecked: "Última verificação: {{time}}",
    neverChecked: "Ainda não verificado",
    intervalHint:
      "Verifica a cada 30 minutos enquanto o app está conectado. As atualizações nunca são aplicadas automaticamente.",
    checkFailed: "Falha ao verificar atualizações",
    availableUpdates: "{{count}} atualização(ões) disponível(is)",
    updateAll: "Atualizar tudo",
    update: "Atualizar",
    updateNamed: "Atualizar {{name}}",
    empty: "Nenhuma atualização disponível nesta fonte de download.",
    resourceTypes: {
      skill: "Habilidade",
      mcp: "Ferramenta MCP",
      runtime: "Ferramenta de execução",
    },
    updatedOne: "{{name}} atualizado",
    updatedMany: "{{count}} plugin(s) atualizado(s)",
    updateFailed: "Falha ao atualizar: {{message}}",
    updateFailedGeneric: "Falha ao atualizar",
  },
  ru: {
    titles: {
      skills: "Источник загрузки и обновления навыков",
      tools: "Источник загрузки и обновления инструментов",
    },
    sourceLabel: "Источник загрузки",
    sourceHint:
      "Используйте реестр плагинов или настроенный маркетплейс плагинов как источник загрузки.",
    sources: {
      pluginRegistry: "Реестр плагинов (по умолчанию)",
      pluginMarketplace: "Маркетплейс плагинов: {{name}}",
    },
    checkNow: "Проверить обновления",
    lastChecked: "Последняя проверка: {{time}}",
    neverChecked: "Ещё не проверялось",
    intervalHint:
      "Проверка выполняется каждые 30 минут, пока приложение подключено. Обновления никогда не применяются автоматически.",
    checkFailed: "Не удалось проверить обновления",
    availableUpdates: "Доступно обновлений: {{count}}",
    updateAll: "Обновить все",
    update: "Обновить",
    updateNamed: "Обновить {{name}}",
    empty: "Нет доступных обновлений из этого источника загрузки.",
    resourceTypes: {
      skill: "Навык",
      mcp: "Инструмент MCP",
      runtime: "Инструмент среды выполнения",
    },
    updatedOne: "{{name}} обновлён",
    updatedMany: "Обновлено плагинов: {{count}}",
    updateFailed: "Не удалось обновить: {{message}}",
    updateFailedGeneric: "Не удалось обновить",
  },
};

export function resourceSourceSettingsResource(locale: SupportedLocale) {
  return {
    settings: {
      host: {
        resourceSources: resourceSourcesCopy[locale],
      },
    },
  };
}
