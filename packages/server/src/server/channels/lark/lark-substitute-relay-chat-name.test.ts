import { describe, expect, it } from "vitest";
import { buildLarkSubstituteRelayChatName } from "./lark-substitute-relay-chat-name.js";

describe("buildLarkSubstituteRelayChatName", () => {
  it("uses one name for both directions of a private conversation", () => {
    expect(buildLarkSubstituteRelayChatName("Bob", "Alice")).toBe("替身-Alice-Bob");
    expect(buildLarkSubstituteRelayChatName("Alice", "Bob")).toBe("替身-Alice-Bob");
  });

  it("sorts Chinese names by deterministic string order", () => {
    expect(buildLarkSubstituteRelayChatName("授权用户", "咨询用户")).toBe("替身-咨询用户-授权用户");
  });

  it("trims surrounding whitespace without changing the names", () => {
    expect(buildLarkSubstituteRelayChatName("  王旭宇\t", " 袁昌旺 ")).toBe("替身-王旭宇-袁昌旺");
    expect(buildLarkSubstituteRelayChatName("User-B", "User-A")).toBe("替身-User-A-User-B");
  });

  it("keeps the existing labels when names are missing", () => {
    expect(buildLarkSubstituteRelayChatName(null, " ")).toBe("替身-替身用户-私聊用户");
  });

  it("retains both names and the prefix within the group name length limit", () => {
    const name = buildLarkSubstituteRelayChatName("A".repeat(120), "B");
    expect(name).toBe(`替身-${"A".repeat(95)}-B`);
    expect(name.length).toBe(100);
    const bothLong = buildLarkSubstituteRelayChatName("A".repeat(120), "B".repeat(120));
    expect(bothLong).toBe(`替身-${"A".repeat(48)}-${"B".repeat(48)}`);
  });

  it("keeps complete Unicode characters when shortening long names", () => {
    const name = buildLarkSubstituteRelayChatName("A😀".repeat(70), "B😀".repeat(70));
    expect(Array.from(name)).toHaveLength(100);
    expect(name).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
    expect(name).toContain("-B😀");
  });
});
