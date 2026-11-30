import type {
  AuthorizeProjectCallInput,
  ProjectCallAuthorizer,
} from "./project-call-authorizer.js";
import { captureSecurityHttpRequestContent } from "./security-http-request-content.js";

const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface ProjectFetchInit extends RequestInit {
  workspaceId?: string;
  projectId?: string;
  agentId?: string;
  taskId?: string;
  source: string;
  authorize: Pick<ProjectCallAuthorizer, "authorize">["authorize"];
  fetchImplementation?: typeof fetch;
  maxRedirects?: number;
  recordRequest?: boolean;
  auditDeniedOriginOnly?: boolean;
}

function redirectedMethod(status: number, method: string): string {
  if (status === 303 && method !== "HEAD") return "GET";
  if ((status === 301 || status === 302) && method === "POST") return "GET";
  return method;
}

// Server-side callers that follow a redirect carry only protocol metadata across origins.
const CROSS_ORIGIN_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "content-length",
]);
const ENTITY_HEADERS = [
  "content-encoding",
  "content-language",
  "content-length",
  "content-location",
  "content-type",
];

function redirectedHeaders(headers: Headers, crossOrigin: boolean, methodChanged: boolean) {
  const next = new Headers(headers);
  if (crossOrigin) {
    for (const name of headers.keys()) {
      if (!CROSS_ORIGIN_HEADERS.has(name)) next.delete(name);
    }
  }
  if (methodChanged) {
    for (const name of ENTITY_HEADERS) next.delete(name);
  }
  return next;
}

async function requestAudit(
  recordRequest: boolean,
  auditDeniedOriginOnly: boolean,
  request: Parameters<typeof captureSecurityHttpRequestContent>[0],
): Promise<
  Pick<AuthorizeProjectCallInput, "httpRequestContent" | "auditDeniedOriginOnly" | "skipAudit">
> {
  if (recordRequest) {
    return { httpRequestContent: await captureSecurityHttpRequestContent(request) };
  }
  if (auditDeniedOriginOnly) return { auditDeniedOriginOnly: true };
  return { skipAudit: true };
}

async function followRedirect(
  response: Response,
  mode: RequestRedirect | undefined,
  redirectCount: number,
  maxRedirects: number,
): Promise<string | null> {
  if (mode === "manual" || !REDIRECT_STATUSES.has(response.status)) return null;
  const location = response.headers.get("location");
  if (!location) return null;
  await response.body?.cancel();
  if (mode === "error") throw new Error("Project HTTP redirect is not allowed");
  if (redirectCount >= maxRedirects) {
    throw new Error(`Project HTTP 请求重定向超过 ${maxRedirects} 次`);
  }
  return location;
}

export async function projectFetch(input: string | URL, init: ProjectFetchInit): Promise<Response> {
  const {
    workspaceId,
    projectId,
    agentId,
    taskId,
    source,
    authorize,
    fetchImplementation = fetch,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    recordRequest = true,
    auditDeniedOriginOnly = false,
    ...requestInit
  } = init;
  if (Boolean(workspaceId) === Boolean(projectId)) {
    throw new Error("Project HTTP 请求必须且只能指定 workspaceId 或 projectId");
  }
  const authorizationContext = {
    ...(workspaceId ? { workspaceId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(taskId ? { taskId } : {}),
    source,
  };
  let url = new URL(input);
  let method = (requestInit.method ?? "GET").toUpperCase();
  let headers = new Headers(requestInit.headers);

  for (let redirectCount = 0; ; redirectCount += 1) {
    requestInit.signal?.throwIfAborted();
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`不支持的 Project HTTP 协议：${url.protocol}`);
    }
    const body = method === "GET" || method === "HEAD" ? undefined : requestInit.body;
    await authorize({
      ...authorizationContext,
      request: { kind: "http", url: url.toString(), method },
      ...(await requestAudit(recordRequest, auditDeniedOriginOnly, { url, body, headers })),
    });
    requestInit.signal?.throwIfAborted();

    const response = await fetchImplementation(url, {
      ...requestInit,
      method,
      headers,
      body,
      redirect: "manual",
    });
    const location = await followRedirect(
      response,
      requestInit.redirect,
      redirectCount,
      maxRedirects,
    );
    if (!location) return response;
    const nextUrl = new URL(location, url);
    const nextMethod = redirectedMethod(response.status, method);
    headers = redirectedHeaders(headers, nextUrl.origin !== url.origin, method !== nextMethod);
    method = nextMethod;
    url = nextUrl;
  }
}
