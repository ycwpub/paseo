export type StreamDisplayRevision = number;

declare module "./strategy" {
  interface StreamHistoryRowRevision {
    globalDisplayRevision?: StreamDisplayRevision;
  }
}
