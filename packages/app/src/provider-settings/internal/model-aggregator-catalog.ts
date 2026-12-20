/** Only re-fetch the catalog while healthy and when the saved targets changed. */
export function shouldRefreshAggregatorModels(
  enabled: boolean,
  health: boolean,
  signature: string | null,
  lastSignature: string | null,
): boolean {
  if (!enabled || !health || !signature) return false;
  return signature !== lastSignature;
}
