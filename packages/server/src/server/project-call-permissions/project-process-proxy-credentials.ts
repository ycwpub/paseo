import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ProjectEgressProxyCredentialContext } from "./project-egress-proxy-credentials.js";

// Process configuration cannot refresh idle tokens. These stateless credentials
// are scoped to this daemon instance, so long-lived tasks need no token cache.
export class ProjectProcessProxyCredentials {
  private readonly secret = randomBytes(32);

  public issue(context: ProjectEgressProxyCredentialContext): string {
    if (Boolean(context.workspaceId) === Boolean(context.projectId)) {
      throw new Error("Project proxy credential requires exactly one Project identity");
    }
    const payload = Buffer.from(JSON.stringify(context)).toString("base64url");
    if (payload.length > 2048) throw new Error("Project proxy identity is too large");
    return `process_${payload}_${this.sign(payload).toString("base64url")}`;
  }

  public resolve(token: string): ProjectEgressProxyCredentialContext | null {
    if (!token.startsWith("process_") || token.length > 2100) return null;
    const payload = token.slice(8, -44);
    const signature = Buffer.from(token.slice(-43), "base64url");
    const expected = this.sign(payload);
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected)) return null;
    try {
      const context = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<
        string,
        unknown
      >;
      const workspaceId = typeof context.workspaceId === "string" ? context.workspaceId : undefined;
      const projectId = typeof context.projectId === "string" ? context.projectId : undefined;
      if (Boolean(workspaceId) === Boolean(projectId) || typeof context.source !== "string")
        return null;
      return {
        ...(workspaceId ? { workspaceId } : { projectId }),
        source: context.source,
        ...(context.trustsHttpsInspectionCa === true ? { trustsHttpsInspectionCa: true } : {}),
      };
    } catch {
      return null;
    }
  }

  private sign(payload: string): Buffer {
    return createHmac("sha256", this.secret).update(payload).digest();
  }
}
