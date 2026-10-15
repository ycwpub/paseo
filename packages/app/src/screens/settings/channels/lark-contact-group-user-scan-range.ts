export function parseLarkContactGroupUserScanDays(value: string): number {
  const trimmed = value.trim();
  if (!/^[1-7]$/u.test(trimmed)) {
    throw new Error("扫描时间范围必须是 1 到 7 的整数天");
  }
  return Number(trimmed) * 24 * 60;
}
