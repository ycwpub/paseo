import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Profile default reachability", () => {
  it("keeps settings, fresh form seeding, feature application, and picker persistence connected", () => {
    const settings = readFileSync(
      new URL("../../screens/settings/host-page.tsx", import.meta.url),
      "utf8",
    );
    const menu = readFileSync(
      new URL(
        "../../composer/assistant-selector/composer-agent-identity-controls.tsx",
        import.meta.url,
      ),
      "utf8",
    );
    const draft = readFileSync(
      new URL("../../composer/draft/workspace-tab.tsx", import.meta.url),
      "utf8",
    );
    const launch = readFileSync(
      new URL("../../screens/new-workspace-screen.tsx", import.meta.url),
      "utf8",
    );
    const recorder = readFileSync(
      new URL("./profile-default-composer-control.tsx", import.meta.url),
      "utf8",
    );
    expect(settings).toContain("<ProfileDefaultSettings serverId={serverId}");
    expect(menu).toContain("<ProfileDefaultComposerControl");
    expect(recorder).toContain("record(profile)");
    expect(draft).toContain("useProfileDefaultAgentInputDraft as useAgentInputDraft");
    expect(launch).toContain("useProfileDefaultAgentInputDraft as useAgentInputDraft");
  });
});
