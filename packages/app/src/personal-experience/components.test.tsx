import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type {
  ExperienceApi,
  ExperienceSubmission,
  OwnerReview,
} from "../../../protocol/src/personal-experience";
import { PersonalExperienceChat } from "./MainChat";
import { createOfflineDemoApi } from "./demo";
import { CardDraftStore, type LocalStorage } from "./drafts";
import { ReviewManager } from "./ReviewManager";
afterEach(cleanup);
function fixtureApi(base: ExperienceApi, overrides: Partial<ExperienceApi>): ExperienceApi {
  return { ...base, ...overrides };
}
function storage(): LocalStorage {
  const map = new Map<string, string>();
  return {
    getItem: async (key) => map.get(key) ?? null,
    setItem: async (key, value) => {
      map.set(key, value);
    },
    removeItem: async (key) => {
      map.delete(key);
    },
  };
}
test("main chat embeds forms and live cards, visibly labels demo and disables send", async () => {
  const disk = storage();
  const api = await createOfflineDemoApi(disk);
  render(
    <PersonalExperienceChat
      api={api}
      storage={disk}
      storageNamespace="demo"
      conversationId="demo-main"
    />,
  );
  await screen.findByText("Plan a quiet afternoon");
  expect(screen.getByText(/ISOLATED DEMO/)).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Send unavailable" }).getAttribute("aria-disabled"),
  ).toBe("true");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Activity: Read" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Activity: Read" }));
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Save card locally" }).getAttribute("aria-disabled"),
    ).not.toBe("true"),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save card locally" }));
  await screen.findByText("Saved locally. No message was sent.");
  expect((await api.listCards("demo-main"))[0].submission?.values).toEqual({ activity: "Read" });
  expect(screen.getByText("Local progress preview")).toBeTruthy();
});
test("remount loads persisted form submission and pack preference without sending", async () => {
  const disk = storage();
  const api = await createOfflineDemoApi(disk);
  const card = (await api.listCards("demo-main"))[0];
  const drafts = new CardDraftStore(disk, "demo");
  await drafts.setValues(card, { activity: "Walk" });
  await drafts.submit(card, api);
  await disk.setItem(
    "persona-experience:demo:avatar",
    JSON.stringify({ pack: "monogram", tier: "compact" }),
  );
  render(
    <PersonalExperienceChat
      api={api}
      storage={disk}
      storageNamespace="demo"
      conversationId="demo-main"
      theme="dark"
    />,
  );
  await screen.findByText("Saved locally. No message was sent.");
  expect(await screen.findByLabelText("monogram avatar, idle")).toBeTruthy();
});
test("review management cannot expose external invitations in demo", async () => {
  const disk = storage();
  const api = await createOfflineDemoApi(disk);
  render(
    <ReviewManager
      api={api}
      cards={await api.listCards("demo-main")}
      reviewOrigin="https://review.example"
    />,
  );
  expect(screen.getByText(/External sharing is disabled in DEMO/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Create snapshot" })).toBeNull();
});

test("late completion from a previous conversation cannot restore its cards in the current chat", async () => {
  const disk = storage();
  const demo = await createOfflineDemoApi(disk);
  let complete: (receipt: ExperienceSubmission) => void = () => {
    throw Error("Not submitted");
  };
  let submitted: Parameters<ExperienceApi["submitCard"]>[0] | undefined;
  const api = fixtureApi(demo, {
    listCards: async (id) =>
      id === "other"
        ? [
            {
              id: "other-card",
              conversationId: "other",
              title: "Current conversation",
              kind: "live",
              values: {},
              revision: 1,
              createdAt: 0,
              updatedAt: 0,
            },
          ]
        : demo.listCards(id),
    submitCard: (input) => {
      submitted = input;
      return new Promise((resolve) => {
        complete = resolve;
      });
    },
  });
  const view = render(
    <PersonalExperienceChat
      api={api}
      storage={disk}
      storageNamespace="demo"
      conversationId="demo-main"
    />,
  );
  const choice = await screen.findByRole("button", { name: "Activity: Walk" });
  await waitFor(() => expect(choice.getAttribute("aria-disabled")).not.toBe("true"));
  fireEvent.click(choice);
  fireEvent.click(screen.getByRole("button", { name: "Save card locally" }));
  await waitFor(() => expect(submitted).toBeDefined());
  view.rerender(
    <PersonalExperienceChat
      api={api}
      storage={disk}
      storageNamespace="demo"
      conversationId="other"
    />,
  );
  await screen.findByText("Current conversation");
  await act(async () => {
    complete(await demo.submitCard(submitted!));
  });
  expect(screen.queryByText("Plan a quiet afternoon")).toBeNull();
  expect(screen.getByText("Current conversation")).toBeTruthy();
});

test("owner review controls create scoped snapshot and secret fragment invite, update statuses, and revoke", async () => {
  const disk = storage();
  const demo = await createOfflineDemoApi(disk);
  const cards = await demo.listCards("demo-main");
  let state: OwnerReview = {
    id: "review",
    title: "Shared review",
    sections: [{ id: "section", title: cards[0].title, kind: "form", values: {} }],
    createdAt: 0,
    expiresAt: Date.now() + 120000,
    revoked: false,
    invites: [],
    comments: [
      {
        id: "comment",
        sectionId: "section",
        author: "Reviewer",
        body: "Please revise",
        status: "open",
        revision: 1,
        createdAt: 0,
      },
    ],
  };
  const snapshots: Parameters<ExperienceApi["createReview"]>[0][] = [];
  const invitations: Parameters<ExperienceApi["createInvite"]>[0][] = [];
  const api = fixtureApi(demo, {
    info: () => ({ mode: "live", canSend: false, label: "Local cards" }),
    listReviews: async () => (snapshots.length ? [structuredClone(state)] : []),
    getReview: async () => structuredClone(state),
    createReview: async (input) => {
      snapshots.push(input);
      return structuredClone(state);
    },
    createInvite: async (input) => {
      invitations.push(input);
      const invite = {
        id: "invite",
        reviewId: "review",
        label: input.label,
        permission: input.permission,
        expiresAt: input.expiresAt,
        revoked: false,
        passwordProtected: !!input.password,
      };
      state.invites.push(invite);
      return { ...invite, token: "s".repeat(43) };
    },
    revokeInvite: async (input) => {
      expect(input).toEqual({ reviewId: "review", inviteId: "invite" });
      state.invites[0].revoked = true;
    },
    resolveComment: async (input) => {
      expect(input.expectedRevision).toBe(1);
      state.comments[0] = { ...state.comments[0], status: input.status, revision: 2 };
    },
    revokeReview: async (id) => {
      expect(id).toBe("review");
      state.revoked = true;
    },
  });
  render(<ReviewManager api={api} cards={cards} reviewOrigin="https://review.example" />);
  fireEvent.click(screen.getByRole("checkbox", { name: "Share Plan a quiet afternoon" }));
  fireEvent.click(screen.getByRole("button", { name: "Create snapshot" }));
  await screen.findByText("1 immutable sections");
  expect(snapshots[0].cardIds).toEqual([cards[0].id]);
  fireEvent.change(screen.getByLabelText("Invite password (optional, minimum 8 characters)"), {
    target: { value: "separate-secret" },
  });
  fireEvent.click(screen.getByRole("radio", { name: "Permission: comment" }));
  fireEvent.click(screen.getByRole("button", { name: "Create invite" }));
  const link = "https://review.example/persona-review#token=" + "s".repeat(43);
  await screen.findByText(link);
  expect(invitations[0]).toMatchObject({
    reviewId: "review",
    password: "separate-secret",
    permission: "comment",
  });
  expect(invitations[0].expiresAt).toBeLessThanOrEqual(state.expiresAt);
  fireEvent.click(screen.getByRole("button", { name: "Mark resolved" }));
  await screen.findByText("Reviewer: Please revise - resolved");
  fireEvent.click(screen.getByRole("button", { name: "Revoke Reviewer" }));
  await waitFor(() => expect(screen.queryByText(link)).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Revoke entire snapshot" }));
  await waitFor(() => expect(state.revoked).toBe(true));
});
