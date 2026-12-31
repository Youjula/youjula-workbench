import { createContext, useContext, type ReactNode } from "react";
import type { YoujulaWorkbenchSettings } from "../../shared/index.ts";
import type { AiProviderService } from "./ai-provider.ts";
import type { DiscussionStore } from "./discussion-store.ts";

export interface StageRequest {
  nonce: number;
  placementIds: string[];
  openChat: boolean;
}

export interface InlineAiRequest {
  nonce: number;
  placementIds: string[];
}

export interface ObsidianConsoleContextValue {
  settings: YoujulaWorkbenchSettings;
  onUpdateSettings: (next: YoujulaWorkbenchSettings) => Promise<void>;
  aiService: AiProviderService;
  discussionStore: DiscussionStore;
  onOpenSourceNote: (sourceId: string) => Promise<void>;
  stageRequest: StageRequest;
  onStageToConsole: (placementIds: string[]) => void;
  onConsumeStageRequest: (nonce: number) => void;
  inlineAiRequest: InlineAiRequest;
  onRequestInlineAi: (placementIds: string[]) => void;
  onConsumeInlineAiRequest: (nonce: number) => void;
  pulsedPlacementId: string | null;
  onPulsePlacement: (placementId: string) => void;
}

const ObsidianConsoleContext = createContext<ObsidianConsoleContextValue | null>(
  null,
);

export function ObsidianConsoleProvider({
  value,
  children,
}: {
  value: ObsidianConsoleContextValue;
  children: ReactNode;
}) {
  return (
    <ObsidianConsoleContext.Provider value={value}>
      {children}
    </ObsidianConsoleContext.Provider>
  );
}

export function useObsidianConsole(): ObsidianConsoleContextValue {
  const ctx = useContext(ObsidianConsoleContext);
  if (!ctx) {
    throw Error("ObsidianConsoleContext missing");
  }
  return ctx;
}
