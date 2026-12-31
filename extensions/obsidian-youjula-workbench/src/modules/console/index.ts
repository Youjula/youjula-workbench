export * from "./model.ts";
export { ObsidianConsole } from "./ObsidianConsole.tsx";
export {
  ObsidianAssetsTab,
  ObsidianProjectsTab,
} from "./ConsoleC4Tabs.tsx";
export {
  ObsidianConsoleProvider,
  useObsidianConsole,
  type InlineAiRequest,
  type ObsidianConsoleContextValue,
  type StageRequest,
} from "./console-context.tsx";
export {
  activeConfiguredModelName,
  cardToContext,
  clearHydratedImageCache,
  extractCachedPdfAttachment,
  extractDocxPlainText,
  hydrateAllContextTextCards,
  hydrateContextCardImages,
  hydrateContextDocuments,
  hydrateContextLinkSnapshots,
  hydrateContextLiveFrames,
  overlayLiveCardDrafts,
  resolveBoardContextCards,
  supportsVisionInput,
} from "./console-panel-utils.ts";
export {
  GEMINI_DECISION_SECRET_ID,
  HERMES_GW_SECRET_ID,
  hydrateAndMigrateAiSettings,
  openAiSecretId,
  persistAiSecretsAndStrip,
  resolveSecretStore,
  stripSecretsForPersist,
  type SecretStorePort,
} from "./ai-profiles.ts";
