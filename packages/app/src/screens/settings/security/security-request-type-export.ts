import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";

interface SecurityRequestTypeExportPage {
  summaries: SecurityRequestTypeSummary[];
  nextCursor: string | null;
  retentionDays: number;
  error: string | null;
}

export interface CollectedSecurityRequestTypes {
  summaries: SecurityRequestTypeSummary[];
  retentionDays: number;
}

export interface SecurityRequestTypeExportInput extends CollectedSecurityRequestTypes {
  exportedAt: string;
  scope: "global" | "project";
  projectId?: string;
  query?: string;
}

export async function collectSecurityRequestTypeSummaries(
  fetchPage: (cursor: string | undefined) => Promise<SecurityRequestTypeExportPage>,
): Promise<CollectedSecurityRequestTypes> {
  const summaries: SecurityRequestTypeSummary[] = [];
  const visitedCursors = new Set<string>();
  let cursor: string | undefined;
  let retentionDays = 30;

  for (;;) {
    const page = await fetchPage(cursor);
    if (page.error) throw new Error(page.error);
    summaries.push(...page.summaries);
    retentionDays = page.retentionDays;
    if (!page.nextCursor) break;
    if (visitedCursors.has(page.nextCursor)) {
      throw new Error("请求类型分页游标重复，无法完成下载");
    }
    visitedCursors.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  return { summaries, retentionDays };
}

export function serializeSecurityRequestTypeExport(input: SecurityRequestTypeExportInput): string {
  return JSON.stringify(
    {
      exportedAt: input.exportedAt,
      scope: input.scope,
      ...(input.projectId ? { projectId: input.projectId } : {}),
      ...(input.query ? { query: input.query } : {}),
      retentionDays: input.retentionDays,
      requestTypes: input.summaries,
    },
    null,
    2,
  );
}
