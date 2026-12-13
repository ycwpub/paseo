// Upload-cap-aware video attachment preparation for the Harmony client (gap 19).
// It mirrors the Apple VideoPrep ladder: as-is under the cap, else the largest of
// 1080p / 720p / 540p whose estimate fits. Screen H264 frames are never presented
// as video attachments.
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
export type VideoAttachmentStep =
  | { state: "reading" }
  | { state: "compressing"; progress: number }
  | { state: "uploading"; sent: number; total: number }
  | { state: "ready"; name: string; size: number };

export function videoPrepCandidates(
  estimates: readonly VideoEstimate[],
  cap: number = VIDEO_UPLOAD_CAP,
): VideoPreset[] {
  return estimates
    .filter((e) => e.bytes <= 0 || e.bytes <= cap * VIDEO_HEADROOM)
    .map((e) => e.preset);
}
export function videoFits(size: number, cap: number = VIDEO_UPLOAD_CAP): boolean {
  return size <= cap;
}
export function videoAttachmentStep(
  event:
    | { kind: "reading" }
    | { kind: "compressing"; progress: number }
    | { kind: "uploading"; sent: number; total: number }
    | { kind: "ready"; name: string; size: number },
): VideoAttachmentStep {
  switch (event.kind) {
    case "reading":
      return { state: "reading" };
    case "compressing": {
      let progress = event.progress;
      if (progress <= 0) progress = 0;
      if (progress >= 1) progress = 1;
      return { state: "compressing", progress };
    }
    case "uploading":
      return { state: "uploading", sent: Math.max(0, event.sent), total: Math.max(1, event.total) };
    case "ready":
      return { state: "ready", name: event.name, size: event.size };
  }
}
