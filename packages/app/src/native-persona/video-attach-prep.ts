/**
 * Upload-cap-aware video attachment preparation (gap 19). Mirrors the native
 * `VideoPrep` H.264 preset ladder: as-is under the cap, else the largest of
 * 1080p / 720p / 540p whose estimate fits, with a step/progress model the UI
 * renders. Screen H264 frames are a different feature and never become video
 * attachments.
 */
export const VIDEO_UPLOAD_CAP = 200 << 20;
export const VIDEO_PRESETS = [
  "AVAssetExportPreset1920x1080",
  "AVAssetExportPreset1280x720",
  "AVAssetExportPreset960x540",
] as const;
export type VideoPreset = (typeof VIDEO_PRESETS)[number];
const VIDEO_HEADROOM = 0.9;

export interface VideoEstimate {
  preset: VideoPreset;
  bytes: number;
}

/** The presets worth an export, largest first (0 bytes means "no estimate"). */
export function videoPrepCandidates(
  estimates: readonly VideoEstimate[],
  cap: number = VIDEO_UPLOAD_CAP,
): VideoPreset[] {
  return estimates
    .filter((e) => e.bytes <= 0 || e.bytes <= cap * VIDEO_HEADROOM)
    .map((e) => e.preset);
}

export type VideoAttachmentStep =
  | { state: "reading" }
  | { state: "compressing"; progress: number }
  | { state: "uploading"; sent: number; total: number }
  | { state: "ready"; name: string; size: number };

/** The next step a video attachment reports to the UI as it is prepared. */
export function videoAttachmentStep(
  previous: VideoAttachmentStep | undefined,
  event:
    | { kind: "reading" }
    | { kind: "compressing"; progress: number }
    | { kind: "uploading"; sent: number; total: number }
    | { kind: "ready"; name: string; size: number },
): VideoAttachmentStep {
  switch (event.kind) {
    case "reading":
      return { state: "reading" };
    case "compressing":
      return { state: "compressing", progress: clamp01(event.progress) };
    case "uploading":
      return { state: "uploading", sent: Math.max(0, event.sent), total: Math.max(1, event.total) };
    case "ready":
      return { state: "ready", name: event.name, size: event.size };
  }
}

export function videoFits(size: number, cap: number = VIDEO_UPLOAD_CAP): boolean {
  return size <= cap;
}

function clamp01(value: number): number {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}
