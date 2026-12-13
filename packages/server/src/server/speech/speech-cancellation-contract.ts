import type { SpeechStreamResult as ProviderSpeechStreamResult } from "./speech-provider.js";
export type CancellableSpeechStreamResult = ProviderSpeechStreamResult;

declare module "./speech-provider.js" {
  interface TextToSpeechProvider {
    /** Cancellation settles only after owned synthesis resources have been released. */
    readonly cancellationSettlesResources?: true;
    synthesizeSpeech(text: string, signal?: AbortSignal): Promise<CancellableSpeechStreamResult>;
  }
}
