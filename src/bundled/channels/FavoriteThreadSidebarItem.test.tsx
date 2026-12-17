// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Navigation } from "../../features/navigation/controller";
import type { OpenTarget } from "../../features/navigation/targets";
import { createRelaySession } from "../../features/relay/session";
import type {
  SidebarPreferences,
  StarredThread,
} from "../../features/relay/sidebar-preferences";
import {
  keypair,
  message,
  metadata,
  roster,
  signed,
} from "../../features/relay/testing";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { PrimarySidebar } from "../../app/shell/sidebar-section-testing";
import { ChannelNavigationProvider } from "../../features/channel-navigation/ChannelNavigationState";
import {
  newReadJournal,
  type ReadStateStorage,
} from "../../features/relay/read-state-storage";
import type { RelayEvent } from "../../features/relay/events";
import type { ReadStateSigning } from "../../features/relay/read-state-host";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { SidebarCardDisplayContext } from "./SidebarCardDisplay";
import { useChannelTabState } from "./useChannelTabState";
import {
  decodeReadState,
  signReadState,
  // @ts-expect-error Test the production Node codec with disposable identities.
} from "../../../browser-host/read-state.mjs";

vi.mock("./SidebarTour", () => ({
  SidebarTour: () => null,
}));

const owners: { dispose(): void }[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  for (const owner of owners.splice(0)) owner.dispose();
  localStorage.clear();
  vi.clearAllMocks();
});

function createNavigator(initial: OpenTarget) {
  let entry = { id: 1, target: initial };
  const listeners = new Set<() => void>();
  const opened: OpenTarget[] = [];
  const navigator = {
    opened,
    open: vi.fn(async (target: OpenTarget) => {
      opened.push(target);
      entry = { id: entry.id + 1, target };
      for (const listener of listeners) listener();
      return { status: "opened" as const };
    }),
    snapshot: () => ({
      entry,
      attempt: {
        entry,
        signal: new AbortController().signal,
      },
      history: [entry],
      index: 0,
      canBack: false,
      canForward: false,
    }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setTarget(target: OpenTarget) {
      entry = { id: entry.id + 1, target };
      for (const listener of listeners) listener();
    },
  };
  return navigator as unknown as Navigation & {
    opened: OpenTarget[];
    setTarget(target: OpenTarget): void;
  };
}

it("renders favorited threads alongside conversations, navigates directly to the thread, and removes via context menu", async () => {
  const viewer = keypair();
  const relay = keypair();
  const rootEvent = message(
    viewer,
    "alpha",
    "Quarterly roadmap discussion",
    1_700_000_010,
  );
  const archivedRoot = message(
    viewer,
    "archived-room",
    "Old thread",
    1_700_000_005,
  );
  let savedThreads: StarredThread[] = [
    {
      channelId: "alpha",
      rootEventId: rootEvent.id,
      updatedAt: 1_700_000_020_000,
    },
    // Unauthorized / missing channel thread must not render.
    {
      channelId: "no-access",
      rootEventId: "c".repeat(64),
      updatedAt: 1_700_000_019_000,
    },
    // Archived channel thread must not render.
    {
      channelId: "archived-room",
      rootEventId: archivedRoot.id,
      updatedAt: 1_700_000_018_000,
    },
  ];
  const savedStars = ["beta"];
  const writeThreadStar = vi.fn(
    async ({
      channelId,
      rootEventId,
      starred,
    }: {
      channelId: string;
      rootEventId: string;
      starred: boolean;
    }) => {
      savedThreads = starred
        ? [
            ...savedThreads.filter(
              (t) =>
                !(t.channelId === channelId && t.rootEventId === rootEventId),
            ),
            { channelId, rootEventId, updatedAt: Date.now() },
          ]
        : savedThreads.filter(
            (t) =>
              !(t.channelId === channelId && t.rootEventId === rootEventId),
          );
      return savedThreads;
    },
  );
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const archivedMeta = signed(relay, {
    kind: 39000,
    content: "",
    created_at: 1_700_000_001,
    tags: [
      ["d", "archived-room"],
      ["name", "old-room"],
      ["archived", "true"],
    ],
  });
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    scope: `https://relay.example:${viewer.pubkey}`,
    media: () => undefined,
    query: async (filters) => {
      const f = filters[0] as Record<string, unknown> | undefined;
      if (Array.isArray(f?.kinds) && f.kinds.includes(39002)) {
        return [
          roster(relay, "alpha", [viewer.pubkey]),
          roster(relay, "beta", [viewer.pubkey]),
          roster(relay, "archived-room", [viewer.pubkey]),
        ];
      }
      if (Array.isArray(f?.kinds) && f.kinds.includes(39000)) {
        return [alphaMeta, betaMeta, archivedMeta];
      }
      if (Array.isArray(f?.ids) && f.ids.includes(rootEvent.id)) {
        return [rootEvent];
      }
      if (Array.isArray(f?.["#e"]) && f["#e"].includes(rootEvent.id)) {
        return [];
      }
      return [];
    },
    decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
      sections: [],
      assignments: {},
      starred: savedStars,
      starredThreads: savedThreads,
      muted: [],
    }),
    writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
    writeSidebarStar: async () => savedStars,
    writeSidebarThreadStar: writeThreadStar,
  });
  owners.push(owner);

  const scope = `https://relay.example:${viewer.pubkey}`;
  const initialTarget: OpenTarget = {
    version: 1,
    kind: "conversation",
    channelId: "beta",
    scope: { viewer: viewer.pubkey, communityOrigin: "https://relay.example" },
  };
  const navigator = createNavigator(initialTarget);
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    session: owner.session,
    scope,
    viewer: viewer.pubkey,
    origin: "https://relay.example",
  };
  const relayService: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    tryAgain: () => {},
    retry: () => {},
    disconnect: () => {},
    clearCache: async () => {},
  };

  render(
    <ToastProvider>
      <ChannelNavigationProvider relay={relayService}>
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={initialTarget}
        >
          {null}
        </PrimarySidebar>
      </ChannelNavigationProvider>
    </ToastProvider>,
  );

  // Favorites section shows both the favorited conversation (#design) and the favorited thread with resolved title and parent (#engineering).
  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  await waitFor(() => {
    expect(
      within(favorites).getByRole("button", { name: "design" }),
    ).toBeVisible();
    expect(
      within(favorites).getByRole("button", {
        name: "Quarterly roadmap discussion, #engineering",
      }),
    ).toBeVisible();
  });

  // Threads from unauthorized or archived channels are excluded.
  expect(within(favorites).queryByText("Old thread")).not.toBeInTheDocument();
  expect(
    within(favorites).queryAllByRole("button", { name: /#engineering/ }),
  ).toHaveLength(1);

  // Clicking the favorited thread navigates directly to that thread.
  const threadButton = within(favorites).getByRole("button", {
    name: "Quarterly roadmap discussion, #engineering",
  });
  fireEvent.click(threadButton);
  expect(navigator.opened).toContainEqual({
    version: 1,
    kind: "conversation",
    channelId: "alpha",
    messageId: rootEvent.id,
    threadRootId: rootEvent.id,
    messageLink: "thread",
    scope: { viewer: viewer.pubkey, communityOrigin: "https://relay.example" },
  });

  // Active thread is highlighted as current page.
  await waitFor(() => {
    expect(threadButton).toHaveAttribute("aria-current", "page");
  });

  // Right-clicking the favorited thread offers Remove from Favorites and keeps favorited conversations intact.
  fireEvent.contextMenu(threadButton);
  const removeItem = await screen.findByRole("menuitem", {
    name: "Remove from Favorites",
  });
  fireEvent.click(removeItem);
  await waitFor(() => {
    expect(writeThreadStar).toHaveBeenCalledWith(
      { channelId: "alpha", rootEventId: rootEvent.id, starred: false },
      expect.any(AbortSignal),
    );
    expect(
      within(favorites).queryByRole("button", {
        name: "Quarterly roadmap discussion, #engineering",
      }),
    ).not.toBeInTheDocument();
  });
  // Existing conversation favorite remains intact.
  expect(
    within(favorites).getByRole("button", { name: "design" }),
  ).toBeVisible();
});

it("updates an already-favorited thread title immediately on tab rename, survives tab close and reload from another conversation, and restores fallback when cleared", async () => {
  const viewer = keypair();
  const relay = keypair();
  const rootEvent = message(
    viewer,
    "alpha",
    "Quarterly roadmap discussion",
    1_700_000_010,
  );
  const untitledRoot = message(viewer, "alpha", "   ", 1_700_000_011);
  const deletedId = "d".repeat(64);
  const savedThreads: StarredThread[] = [
    {
      channelId: "alpha",
      rootEventId: rootEvent.id,
      updatedAt: 1_700_000_020_000,
    },
    {
      channelId: "alpha",
      rootEventId: untitledRoot.id,
      updatedAt: 1_700_000_019_000,
    },
    {
      channelId: "alpha",
      rootEventId: deletedId,
      updatedAt: 1_700_000_018_000,
    },
  ];
  const scope = `https://relay.example:${viewer.pubkey}`;
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const makeOwner = () => {
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope,
      media: () => undefined,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      query: async (filters) => {
        const f = filters[0] as Record<string, unknown> | undefined;
        if (Array.isArray(f?.kinds) && f.kinds.includes(39002)) {
          return [
            roster(relay, "alpha", [viewer.pubkey]),
            roster(relay, "beta", [viewer.pubkey]),
          ];
        }
        if (Array.isArray(f?.kinds) && f.kinds.includes(39000)) {
          return [alphaMeta, betaMeta];
        }
        if (Array.isArray(f?.ids)) {
          return [rootEvent, untitledRoot].filter((event) =>
            f.ids && Array.isArray(f.ids) ? f.ids.includes(event.id) : false,
          );
        }
        return [];
      },
      decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
        sections: [],
        assignments: {},
        starred: ["beta"],
        starredThreads: savedThreads,
        muted: [],
      }),
      writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
      writeSidebarStar: async () => ["beta"],
      writeSidebarThreadStar: async () => savedThreads,
    });
    owners.push(owner);
    return owner;
  };

  const renderSidebar = (owner: ReturnType<typeof createRelaySession>) => {
    const target: OpenTarget = {
      version: 1,
      kind: "conversation",
      channelId: "beta",
      scope: {
        viewer: viewer.pubkey,
        communityOrigin: "https://relay.example",
      },
    };
    const navigator = createNavigator(target);
    const snapshot: RelaySnapshot = {
      status: "ready",
      generation: 1,
      session: owner.session,
      scope,
      viewer: viewer.pubkey,
      origin: "https://relay.example",
    };
    const relayService: RelayData = {
      snapshot: () => snapshot,
      subscribe: () => () => {},
      tryAgain: () => {},
      retry: () => {},
      disconnect: () => {},
      clearCache: async () => {},
    };
    return render(
      <ToastProvider>
        <ChannelNavigationProvider relay={relayService}>
          <PrimarySidebar
            relay={relayService}
            navigator={navigator}
            target={target}
          >
            {null}
          </PrimarySidebar>
        </ChannelNavigationProvider>
      </ToastProvider>,
    );
  };

  const firstOwner = makeOwner();
  const firstView = renderSidebar(firstOwner);
  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  // Initial titles resolve from root content and existing fallbacks while viewing another conversation (#design).
  await waitFor(() => {
    expect(
      within(favorites).getByRole("button", {
        name: "Quarterly roadmap discussion, #engineering",
      }),
    ).toBeVisible();
    expect(
      within(favorites).getByRole("button", {
        name: "Untitled thread, #engineering",
      }),
    ).toBeVisible();
    expect(
      within(favorites).getByRole("button", {
        name: "Unavailable thread, #engineering",
      }),
    ).toBeVisible();
  });

  // Open the favorited thread tab and rename it via the tab state path.
  const tabHook = renderHook(() =>
    useChannelTabState(firstOwner.session, "alpha"),
  );
  act(() => {
    tabHook.result.current.openThreadTab("alpha", rootEvent.id, rootEvent.id);
    tabHook.result.current.renameTab(
      `thread:alpha:${rootEvent.id}`,
      "Q4 Launch Plan",
    );
  });

  // Favorites updates immediately without reload or re-favoriting.
  await waitFor(() => {
    expect(
      within(favorites).getByRole("button", {
        name: "Q4 Launch Plan, #engineering",
      }),
    ).toBeVisible();
  });

  // Closing the tab keeps the renamed title for the favorited thread.
  act(() => {
    tabHook.result.current.setTabs((tabs) =>
      tabs.filter((tab) => tab.id !== `thread:alpha:${rootEvent.id}`),
    );
  });
  expect(
    within(favorites).getByRole("button", {
      name: "Q4 Launch Plan, #engineering",
    }),
  ).toBeVisible();

  // Simulate a full app reload on a fresh session while viewing another conversation (#design).
  tabHook.unmount();
  firstView.unmount();
  const secondOwner = makeOwner();
  renderSidebar(secondOwner);
  const reloadedFavorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
  await waitFor(() => {
    expect(
      within(reloadedFavorites).getByRole("button", {
        name: "Q4 Launch Plan, #engineering",
      }),
    ).toBeVisible();
  });

  // Clearing the custom tab name restores the root message title fallback immediately.
  const reloadedTabs = renderHook(() =>
    useChannelTabState(secondOwner.session, "alpha"),
  );
  act(() => {
    reloadedTabs.result.current.openThreadTab(
      "alpha",
      rootEvent.id,
      rootEvent.id,
    );
  });
  expect(reloadedTabs.result.current.tabs).toMatchObject([
    { id: `thread:alpha:${rootEvent.id}`, name: "Q4 Launch Plan" },
  ]);
  act(() => {
    reloadedTabs.result.current.renameTab(`thread:alpha:${rootEvent.id}`, "  ");
  });
  await waitFor(() => {
    expect(
      within(reloadedFavorites).getByRole("button", {
        name: "Quarterly roadmap discussion, #engineering",
      }),
    ).toBeVisible();
  });
});

it("nests saved threads beneath a favorited parent channel without redundant subtitle, moves between nested and top-level on parent star/unstar, and keeps rename sync working in both", async () => {
  const viewer = keypair();
  const relay = keypair();
  const rootEvent = message(
    viewer,
    "alpha",
    "Quarterly roadmap discussion",
    1_700_000_010,
  );
  const savedThreads: StarredThread[] = [
    {
      channelId: "alpha",
      rootEventId: rootEvent.id,
      updatedAt: 1_700_000_020_000,
    },
  ];
  let savedStars = ["beta"];
  const writeStar = vi.fn(
    async ({ channelId, starred }: { channelId: string; starred: boolean }) => {
      savedStars = starred
        ? [...savedStars.filter((id) => id !== channelId), channelId]
        : savedStars.filter((id) => id !== channelId);
      return savedStars;
    },
  );
  const scope = `https://relay.example:${viewer.pubkey}`;
  let journal = newReadJournal();
  const readStateStorage: ReadStateStorage = {
    read: async () => journal,
    capture: async () => journal,
    update: async (change) => {
      journal = change(journal);
      return journal;
    },
    close() {},
  };
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope,
      media: () => undefined,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      query: async (filters) => {
        const f = filters[0] as Record<string, unknown> | undefined;
        if (Array.isArray(f?.kinds) && f.kinds.includes(39002)) {
          return [
            roster(relay, "alpha", [viewer.pubkey]),
            roster(relay, "beta", [viewer.pubkey]),
          ];
        }
        if (Array.isArray(f?.kinds) && f.kinds.includes(39000)) {
          return [alphaMeta, betaMeta];
        }
        if (Array.isArray(f?.ids) && f.ids.includes(rootEvent.id)) {
          return [rootEvent];
        }
        return [];
      },
      decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
        sections: [],
        assignments: {},
        starred: savedStars,
        starredThreads: savedThreads,
        muted: [],
      }),
      writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
      writeSidebarStar: writeStar,
      writeSidebarThreadStar: async () => savedThreads,
    },
    {
      readStateStorage,
      readPublisherLock: async (_signal, work) => work(),
    },
  );
  owners.push(owner);

  const target: OpenTarget = {
    version: 1,
    kind: "conversation",
    channelId: "beta",
    scope: { viewer: viewer.pubkey, communityOrigin: "https://relay.example" },
  };
  const navigator = createNavigator(target);
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    session: owner.session,
    scope,
    viewer: viewer.pubkey,
    origin: "https://relay.example",
  };
  const relayService: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    tryAgain: () => {},
    retry: () => {},
    disconnect: () => {},
    clearCache: async () => {},
  };

  render(
    <ToastProvider>
      <ChannelNavigationProvider relay={relayService}>
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={target}
        >
          {null}
        </PrimarySidebar>
      </ChannelNavigationProvider>
    </ToastProvider>,
  );

  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  // Parent (#engineering) is NOT in Favorites yet -> thread renders top-level WITH #engineering subtitle.
  const threadButton = await waitFor(() =>
    within(favorites).getByRole("button", {
      name: "Quarterly roadmap discussion, #engineering",
    }),
  );
  expect(
    threadButton.closest("[data-favorite-thread-row]"),
  ).not.toHaveAttribute("data-favorite-thread-nested");
  expect(threadButton).toHaveTextContent("#engineering");

  // Star the parent channel (#engineering) -> thread nests directly beneath #engineering and omits #engineering subtitle.
  await act(async () => {
    await owner.session.sidebarPreferences.setStar("alpha", true);
  });

  await waitFor(() => {
    const nestedRow = favorites.querySelector(
      `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${rootEvent.id}"]`,
    );
    expect(nestedRow).not.toBeNull();
    expect(nestedRow).toHaveTextContent("Quarterly roadmap discussion");
    expect(nestedRow).not.toHaveTextContent("#engineering");
  });

  // Verify DOM order: nested saved thread sits directly after its favorited parent row (#engineering).
  const favoriteButtons = [
    ...favorites.querySelectorAll<HTMLButtonElement>(
      "button[data-channel-id], button[data-favorite-thread-id]",
    ),
  ];
  const parentIndex = favoriteButtons.findIndex(
    (btn) => btn.dataset.channelId === "alpha",
  );
  const threadIndex = favoriteButtons.findIndex(
    (btn) => btn.dataset.favoriteThreadId === rootEvent.id,
  );
  expect(parentIndex).toBeGreaterThanOrEqual(0);
  expect(threadIndex).toBe(parentIndex + 1);

  // Renaming while nested updates the nested row immediately without adding back the subtitle.
  const tabHook = renderHook(() => useChannelTabState(owner.session, "alpha"));
  act(() => {
    tabHook.result.current.openThreadTab("alpha", rootEvent.id, rootEvent.id);
    tabHook.result.current.renameTab(
      `thread:alpha:${rootEvent.id}`,
      "Q4 Roadmap",
    );
  });
  await waitFor(() => {
    const nestedButton = within(favorites).getByRole("button", {
      name: "Q4 Roadmap, #engineering",
    });
    expect(nestedButton).toHaveTextContent("Q4 Roadmap");
    expect(nestedButton).not.toHaveTextContent("#engineering");
  });

  // Navigation still opens the thread directly from nested layout.
  fireEvent.click(
    within(favorites).getByRole("button", { name: "Q4 Roadmap, #engineering" }),
  );
  expect(navigator.opened).toContainEqual(
    expect.objectContaining({
      kind: "conversation",
      channelId: "alpha",
      threadRootId: rootEvent.id,
    }),
  );

  // Unstar the parent channel -> saved thread remains favorited, moves to top-level, restores #engineering subtitle, and keeps its renamed title.
  await act(async () => {
    await owner.session.sidebarPreferences.setStar("alpha", false);
  });
  await waitFor(() => {
    const topLevelButton = within(favorites).getByRole("button", {
      name: "Q4 Roadmap, #engineering",
    });
    expect(
      topLevelButton.closest("[data-favorite-thread-row]"),
    ).not.toHaveAttribute("data-favorite-thread-nested");
    expect(topLevelButton).toHaveTextContent("Q4 Roadmap");
    expect(topLevelButton).toHaveTextContent("#engineering");
  });
  tabHook.unmount();
});

it("shows per-thread notification badges on saved threads (nested, top-level, and icon-only), ignores unrelated threads/channel messages, and clears on read while preserving parent aggregate badges", async () => {
  const viewer = keypair();
  const peer = keypair();
  const relay = keypair();
  const baseTime = Math.floor(Date.now() / 1000) - 60;
  const rootA = message(viewer, "alpha", "Deployment rollout", baseTime);
  const rootB = message(peer, "alpha", "Design review", baseTime + 2);
  const unrelatedTopLevel = signed(peer, {
    kind: 9,
    content: "Top level ping",
    created_at: baseTime + 5,
    tags: [
      ["h", "alpha"],
      ["p", viewer.pubkey],
    ],
  });
  const replyInA = signed(peer, {
    kind: 9,
    content: "Can you check this?",
    created_at: baseTime + 10,
    tags: [
      ["h", "alpha"],
      ["e", rootA.id, "", "reply"],
      ["p", viewer.pubkey],
    ],
  });
  const savedThreads: StarredThread[] = [
    { channelId: "alpha", rootEventId: rootA.id, updatedAt: 1_700_000_030_000 },
    { channelId: "alpha", rootEventId: rootB.id, updatedAt: 1_700_000_029_000 },
  ];
  let savedStars = ["alpha"];
  const scope = `https://relay.example:${viewer.pubkey}`;
  let journal = newReadJournal();
  const readStateStorage: ReadStateStorage = {
    read: async () => journal,
    capture: async () => journal,
    update: async (change) => {
      journal = change(journal);
      return journal;
    },
    close() {},
  };
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope,
      media: () => undefined,
      readState: {
        decode: async (events: readonly RelayEvent[]) =>
          decodeReadState(events, viewer.secret),
        sign: async (intent: ReadStateSigning) =>
          signReadState(intent, viewer.secret),
        publish: async () => {},
      },
      query: async (filters) => {
        const results = [];
        for (const raw of filters) {
          const f = raw as Record<string, unknown>;
          if (Array.isArray(f.kinds) && f.kinds.includes(39002)) {
            results.push(
              roster(relay, "alpha", [viewer.pubkey, peer.pubkey]),
              roster(relay, "beta", [viewer.pubkey, peer.pubkey]),
            );
          }
          if (Array.isArray(f.kinds) && f.kinds.includes(39000)) {
            results.push(alphaMeta, betaMeta);
          }
          if (Array.isArray(f.ids)) {
            results.push(
              ...[rootA, rootB, unrelatedTopLevel, replyInA].filter((event) =>
                Array.isArray(f.ids) ? f.ids.includes(event.id) : false,
              ),
            );
          }
          if (
            Array.isArray(f["#h"]) &&
            f["#h"].includes("alpha") &&
            (!Array.isArray(f.kinds) || f.kinds.includes(9))
          ) {
            results.push(rootA, rootB, unrelatedTopLevel, replyInA);
          }
        }
        return results;
      },
      decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
        sections: [],
        assignments: {},
        starred: savedStars,
        starredThreads: savedThreads,
        muted: [],
      }),
      writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
      writeSidebarStar: async ({ channelId, starred }) => {
        savedStars = starred
          ? [...savedStars.filter((id) => id !== channelId), channelId]
          : savedStars.filter((id) => id !== channelId);
        return savedStars;
      },
      writeSidebarThreadStar: async () => savedThreads,
    },
    {
      readStateStorage,
      readPublisherLock: async (_signal, work) => work(),
    },
  );
  owners.push(owner);

  const target: OpenTarget = {
    version: 1,
    kind: "conversation",
    channelId: "beta",
    scope: { viewer: viewer.pubkey, communityOrigin: "https://relay.example" },
  };
  const navigator = createNavigator(target);
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    session: owner.session,
    scope,
    viewer: viewer.pubkey,
    origin: "https://relay.example",
  };
  const relayService: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    tryAgain: () => {},
    retry: () => {},
    disconnect: () => {},
    clearCache: async () => {},
  };

  render(
    <ToastProvider>
      <ChannelNavigationProvider relay={relayService}>
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={target}
        >
          {null}
        </PrimarySidebar>
      </ChannelNavigationProvider>
    </ToastProvider>,
  );

  // Trigger unread observation for #engineering.
  await act(async () => {
    await owner.session.unread.refresh();
  });

  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  // Thread A (matching mention/reply) and parent #engineering BOTH show notification badges;
  // Thread B (no notification in thread B, despite mention in channel + thread A) does NOT.
  await waitFor(() => {
    const parentRow = favorites.querySelector<HTMLElement>(
      'button[data-channel-id="alpha"]',
    );
    const threadAButton = favorites.querySelector<HTMLElement>(
      `button[data-favorite-thread-id="${rootA.id}"]`,
    );
    const threadBButton = favorites.querySelector<HTMLElement>(
      `button[data-favorite-thread-id="${rootB.id}"]`,
    );
    expect(parentRow?.querySelector("[data-channel-needs-you]")).not.toBeNull();
    expect(
      threadAButton?.querySelector("[data-channel-needs-you]"),
    ).not.toBeNull();
    expect(threadBButton?.querySelector("[data-channel-needs-you]")).toBeNull();
    expect(
      threadAButton?.closest("[data-favorite-thread-row]"),
    ).toHaveAttribute("data-favorite-thread-nested", "");
  });

  // Unstar parent #engineering -> Thread A moves to top-level and STILL keeps its per-thread notification badge.
  await act(async () => {
    await owner.session.sidebarPreferences.setStar("alpha", false);
  });
  await waitFor(() => {
    const threadAButton = favorites.querySelector<HTMLElement>(
      `button[data-favorite-thread-id="${rootA.id}"]`,
    );
    expect(
      threadAButton?.closest("[data-favorite-thread-row]"),
    ).not.toHaveAttribute("data-favorite-thread-nested");
    expect(
      threadAButton?.querySelector("[data-channel-needs-you]"),
    ).not.toBeNull();
  });

  // Re-star #engineering and verify marking Thread A read clears ONLY Thread A's badge while preserving parent #engineering's badge (which still has unrelatedTopLevel).
  await act(async () => {
    await owner.session.sidebarPreferences.setStar("alpha", true);
    await owner.session.unread.markThrough(
      { kind: "thread", channelId: "alpha", rootId: rootA.id },
      replyInA.id,
    );
  });
  await waitFor(() => {
    const parentRow = favorites.querySelector<HTMLElement>(
      'button[data-channel-id="alpha"]',
    );
    const threadAButton = favorites.querySelector<HTMLElement>(
      `button[data-favorite-thread-id="${rootA.id}"]`,
    );
    expect(threadAButton?.querySelector("[data-channel-needs-you]")).toBeNull();
    expect(parentRow?.querySelector("[data-channel-needs-you]")).not.toBeNull();
  });

  // Verify icon-only card display renders usable thread tile navigation cleanly.
  const tileView = render(
    <ToastProvider>
      <SidebarCardDisplayContext.Provider value="icons">
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={target}
        >
          {null}
        </PrimarySidebar>
      </SidebarCardDisplayContext.Provider>
    </ToastProvider>,
  );
  await waitFor(() => {
    const tileButton = tileView.container.querySelector<HTMLButtonElement>(
      `button[data-favorite-thread-id="${rootA.id}"]`,
    );
    expect(tileButton).not.toBeNull();
    expect(
      tileButton?.closest("[data-favorite-thread-row]"),
    ).not.toHaveAttribute("data-favorite-thread-nested");
  });
});

it("renames saved threads directly from the Favorites context menu in top-level, nested, and icon-only layouts, syncing open tabs and persisting across reload", async () => {
  const viewer = keypair();
  const relay = keypair();
  const rootEvent = message(
    viewer,
    "alpha",
    "Original incident thread",
    1_700_000_010,
  );
  const savedThreads: StarredThread[] = [
    {
      channelId: "alpha",
      rootEventId: rootEvent.id,
      updatedAt: 1_700_000_020_000,
    },
  ];
  let savedStars = ["beta"];
  const scope = `https://relay.example:${viewer.pubkey}`;
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const makeOwner = () => {
    const owner = createRelaySession({
      viewer: viewer.pubkey,
      relayAuthor: relay.pubkey,
      scope,
      media: () => undefined,
      query: async (filters) => {
        const f = filters[0] as Record<string, unknown> | undefined;
        if (Array.isArray(f?.kinds) && f.kinds.includes(39002)) {
          return [
            roster(relay, "alpha", [viewer.pubkey]),
            roster(relay, "beta", [viewer.pubkey]),
          ];
        }
        if (Array.isArray(f?.kinds) && f.kinds.includes(39000)) {
          return [alphaMeta, betaMeta];
        }
        if (Array.isArray(f?.ids) && f.ids.includes(rootEvent.id)) {
          return [rootEvent];
        }
        return [];
      },
      decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
        sections: [],
        assignments: {},
        starred: savedStars,
        starredThreads: savedThreads,
        muted: [],
      }),
      writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
      writeSidebarStar: async ({ channelId, starred }) => {
        savedStars = starred
          ? [...savedStars.filter((id) => id !== channelId), channelId]
          : savedStars.filter((id) => id !== channelId);
        return savedStars;
      },
      writeSidebarThreadStar: async () => savedThreads,
    });
    owners.push(owner);
    return owner;
  };

  const renderSidebar = (
    owner: ReturnType<typeof createRelaySession>,
    display: "list" | "icons" = "list",
  ) => {
    const target: OpenTarget = {
      version: 1,
      kind: "conversation",
      channelId: "beta",
      scope: {
        viewer: viewer.pubkey,
        communityOrigin: "https://relay.example",
      },
    };
    const navigator = createNavigator(target);
    const snapshot: RelaySnapshot = {
      status: "ready",
      generation: 1,
      session: owner.session,
      scope,
      viewer: viewer.pubkey,
      origin: "https://relay.example",
    };
    const relayService: RelayData = {
      snapshot: () => snapshot,
      subscribe: () => () => {},
      tryAgain: () => {},
      retry: () => {},
      disconnect: () => {},
      clearCache: async () => {},
    };
    return render(
      <ToastProvider>
        <SidebarCardDisplayContext.Provider value={display}>
          <ChannelNavigationProvider relay={relayService}>
            <PrimarySidebar
              relay={relayService}
              navigator={navigator}
              target={target}
            >
              {null}
            </PrimarySidebar>
          </ChannelNavigationProvider>
        </SidebarCardDisplayContext.Provider>
      </ToastProvider>,
    );
  };

  const firstOwner = makeOwner();
  const tabHook = renderHook(() =>
    useChannelTabState(firstOwner.session, "alpha"),
  );
  act(() => {
    tabHook.result.current.openThreadTab("alpha", rootEvent.id, rootEvent.id);
  });

  const view = renderSidebar(firstOwner);
  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  // Top-level saved thread: right-click -> Rename -> updates Favorites row and open tab immediately.
  const topButton = await waitFor(() =>
    within(favorites).getByRole("button", {
      name: "Original incident thread, #engineering",
    }),
  );
  fireEvent.contextMenu(topButton);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await within(favorites).findByRole("textbox", {
    name: "Thread name",
  });
  expect(input).toHaveValue("Original incident thread");
  fireEvent.change(input, { target: { value: "SEV-1 Follow-up" } });
  fireEvent.submit(input.closest("form") as HTMLFormElement);

  await waitFor(() => {
    expect(
      within(favorites).getByRole("button", {
        name: "SEV-1 Follow-up, #engineering",
      }),
    ).toBeVisible();
  });
  expect(tabHook.result.current.tabs).toMatchObject([
    { id: `thread:alpha:${rootEvent.id}`, name: "SEV-1 Follow-up" },
  ]);

  // Star parent channel so thread nests; Escape cancels rename without modifying title.
  await act(async () => {
    await firstOwner.session.sidebarPreferences.setStar("alpha", true);
  });
  const nestedButton = await waitFor(() => {
    const btn = within(favorites).getByRole("button", {
      name: "SEV-1 Follow-up, #engineering",
    });
    expect(btn.closest("[data-favorite-thread-row]")).toHaveAttribute(
      "data-favorite-thread-nested",
      "",
    );
    return btn;
  });
  fireEvent.contextMenu(nestedButton);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const nestedInput = await within(favorites).findByRole("textbox", {
    name: "Thread name",
  });
  expect(nestedInput.closest("[data-favorite-thread-row]")).toHaveAttribute(
    "data-favorite-thread-nested",
    "",
  );
  fireEvent.change(nestedInput, { target: { value: "Discarded draft" } });
  fireEvent.keyDown(nestedInput, { key: "Escape" });

  await waitFor(() => {
    expect(
      within(favorites).getByRole("button", {
        name: "SEV-1 Follow-up, #engineering",
      }),
    ).toBeVisible();
  });

  // Rename nested thread and verify persistence across reload on a fresh session.
  fireEvent.contextMenu(
    within(favorites).getByRole("button", {
      name: "SEV-1 Follow-up, #engineering",
    }),
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const nestedRenameInput = await within(favorites).findByRole("textbox", {
    name: "Thread name",
  });
  fireEvent.change(nestedRenameInput, {
    target: { value: "Postmortem Action Items" },
  });
  fireEvent.submit(nestedRenameInput.closest("form") as HTMLFormElement);

  await waitFor(() => {
    const renamed = within(favorites).getByRole("button", {
      name: "Postmortem Action Items, #engineering",
    });
    expect(renamed).toBeVisible();
    expect(renamed).not.toHaveTextContent("#engineering");
  });
  expect(tabHook.result.current.tabs).toMatchObject([
    { id: `thread:alpha:${rootEvent.id}`, name: "Postmortem Action Items" },
  ]);

  tabHook.unmount();
  view.unmount();

  const secondOwner = makeOwner();
  const reloadedView = renderSidebar(secondOwner);
  const reloadedFavorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
  const reloadedButton = await waitFor(() =>
    within(reloadedFavorites).getByRole("button", {
      name: "Postmortem Action Items, #engineering",
    }),
  );

  // Submitting blank clears the custom name and restores the automatic root title.
  fireEvent.contextMenu(reloadedButton);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const clearInput = await within(reloadedFavorites).findByRole("textbox", {
    name: "Thread name",
  });
  fireEvent.change(clearInput, { target: { value: "   " } });
  fireEvent.submit(clearInput.closest("form") as HTMLFormElement);

  await waitFor(() => {
    expect(
      within(reloadedFavorites).getByRole("button", {
        name: "Original incident thread, #engineering",
      }),
    ).toBeVisible();
  });
  reloadedView.unmount();

  // Icon-only display opens the Rename thread dialog cleanly.
  const tileView = renderSidebar(secondOwner, "icons");
  const tileButton = await waitFor(() => {
    const btn = tileView.container.querySelector<HTMLButtonElement>(
      `button[data-favorite-thread-id="${rootEvent.id}"]`,
    );
    expect(btn).not.toBeNull();
    return btn as HTMLButtonElement;
  });
  fireEvent.contextMenu(tileButton);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const dialog = await screen.findByRole("dialog", { name: "Rename thread" });
  const dialogInput = within(dialog).getByRole("textbox", {
    name: "Thread name",
  });
  fireEvent.change(dialogInput, { target: { value: "Tile Renamed" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
  await waitFor(() => {
    expect(
      tileView.container.querySelector<HTMLButtonElement>(
        `button[data-favorite-thread-id="${rootEvent.id}"]`,
      ),
    ).toHaveAttribute("aria-label", "Tile Renamed, #engineering");
  });
});

it("keeps Favorites active-thread highlight synced across side-panel tab switches, main-pane tabs, panel/pane closes, parent suppression, and PageTabs", async () => {
  const viewer = keypair();
  const relay = keypair();
  const rootA = message(viewer, "alpha", "Thread Alpha One", 1_700_000_010);
  const rootB = message(viewer, "alpha", "Thread Alpha Two", 1_700_000_011);
  const rootUnfav = message(
    viewer,
    "alpha",
    "Unfavorited Thread",
    1_700_000_012,
  );
  const rootBeta = message(viewer, "beta", "Thread Beta One", 1_700_000_013);
  const savedThreads: StarredThread[] = [
    { channelId: "alpha", rootEventId: rootA.id, updatedAt: 1_700_000_030_000 },
    { channelId: "alpha", rootEventId: rootB.id, updatedAt: 1_700_000_029_000 },
    {
      channelId: "beta",
      rootEventId: rootBeta.id,
      updatedAt: 1_700_000_028_000,
    },
  ];
  const scope = `https://relay.example:${viewer.pubkey}`;
  const navScope = {
    viewer: viewer.pubkey,
    communityOrigin: "https://relay.example",
  };
  const alphaMeta = metadata(relay, "alpha", "engineering");
  const betaMeta = metadata(relay, "beta", "design");
  const owner = createRelaySession({
    viewer: viewer.pubkey,
    relayAuthor: relay.pubkey,
    scope,
    media: () => undefined,
    query: async (filters) => {
      const f = filters[0] as Record<string, unknown> | undefined;
      if (Array.isArray(f?.kinds) && f.kinds.includes(39002)) {
        return [
          roster(relay, "alpha", [viewer.pubkey]),
          roster(relay, "beta", [viewer.pubkey]),
        ];
      }
      if (Array.isArray(f?.kinds) && f.kinds.includes(39000)) {
        return [alphaMeta, betaMeta];
      }
      if (Array.isArray(f?.ids)) {
        return [rootA, rootB, rootUnfav, rootBeta].filter((event) =>
          Array.isArray(f.ids) ? f.ids.includes(event.id) : false,
        );
      }
      return [];
    },
    decodeSidebarPreferences: async (): Promise<SidebarPreferences> => ({
      sections: [],
      assignments: {},
      starred: ["alpha"],
      starredThreads: savedThreads,
      muted: [],
    }),
    writeSidebarAssignment: async () => ({ sections: [], assignments: {} }),
    writeSidebarStar: async () => ["alpha"],
    writeSidebarThreadStar: async () => savedThreads,
  });
  owners.push(owner);

  const initialTarget: OpenTarget = {
    version: 1,
    kind: "conversation",
    channelId: "alpha",
    messageId: rootA.id,
    threadRootId: rootA.id,
    scope: navScope,
  };
  const navigator = createNavigator(initialTarget);
  const snapshot: RelaySnapshot = {
    status: "ready",
    generation: 1,
    session: owner.session,
    scope,
    viewer: viewer.pubkey,
    origin: "https://relay.example",
  };
  const relayService: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    tryAgain: () => {},
    retry: () => {},
    disconnect: () => {},
    clearCache: async () => {},
  };

  const tabHook = renderHook(() =>
    useChannelTabState(owner.session, "alpha", "messages", navigator),
  );
  act(() => {
    tabHook.result.current.enterVisit("1:thread", {
      channelId: "alpha",
      messageId: rootA.id,
      rootId: rootA.id,
      pane: "side",
    });
    tabHook.result.current.openThreadTab(
      "alpha",
      rootB.id,
      rootB.id,
      undefined,
      "side",
    );
    tabHook.result.current.openThreadTab(
      "alpha",
      rootUnfav.id,
      rootUnfav.id,
      undefined,
      "side",
    );
    tabHook.result.current.select(`thread:alpha:${rootA.id}`);
  });

  const view = render(
    <ToastProvider>
      <ChannelNavigationProvider relay={relayService}>
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={initialTarget}
        >
          {null}
        </PrimarySidebar>
      </ChannelNavigationProvider>
    </ToastProvider>,
  );

  const favorites = await waitFor(() => {
    const el = document.querySelector<HTMLElement>(
      '[data-sidebar-section="starred"]',
    );
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });

  const getBtn = (id: string) =>
    favorites.querySelector<HTMLButtonElement>(
      `button[data-favorite-thread-id="${id}"]`,
    );
  const getAlpha = () =>
    favorites.querySelector<HTMLButtonElement>(
      'button[data-channel-id="alpha"]',
    );

  // Thread A is open in side panel: Thread A is highlighted, parent #alpha is not double-highlighted.
  await waitFor(() => {
    expect(getBtn(rootA.id)).toHaveAttribute("aria-current", "page");
    expect(getBtn(rootB.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).not.toHaveAttribute("aria-current");
  });

  // Switch to Thread B in the right panel (navigator still points to Thread A!) -> highlight syncs to Thread B.
  act(() => {
    tabHook.result.current.select(`thread:alpha:${rootB.id}`);
  });
  await waitFor(() => {
    expect(getBtn(rootB.id)).toHaveAttribute("aria-current", "page");
    expect(getBtn(rootA.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).not.toHaveAttribute("aria-current");
  });

  // Switch to unfavorited thread in right panel -> saved thread highlight clears and parent #alpha is highlighted.
  act(() => {
    tabHook.result.current.select(`thread:alpha:${rootUnfav.id}`);
  });
  await waitFor(() => {
    expect(getBtn(rootA.id)).not.toHaveAttribute("aria-current");
    expect(getBtn(rootB.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).toHaveAttribute("aria-current", "page");
  });

  // Select Thread A again, then close the right panel -> highlight clears and parent #alpha is highlighted.
  act(() => {
    tabHook.result.current.select(`thread:alpha:${rootA.id}`);
  });
  await waitFor(() => {
    expect(getBtn(rootA.id)).toHaveAttribute("aria-current", "page");
  });
  act(() => {
    tabHook.result.current.setPaneOpen(false);
  });
  await waitFor(() => {
    expect(getBtn(rootA.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).toHaveAttribute("aria-current", "page");
  });

  // Move Thread B to the main pane -> Thread B is highlighted even with side pane closed.
  act(() => {
    tabHook.result.current.moveTab(`thread:alpha:${rootB.id}`, "main", 0);
  });
  await waitFor(() => {
    expect(getBtn(rootB.id)).toHaveAttribute("aria-current", "page");
    expect(getAlpha()).not.toHaveAttribute("aria-current");
  });

  // Switch main pane back to channel conversation -> highlight clears and parent #alpha is highlighted.
  act(() => {
    tabHook.result.current.selectMain(undefined);
  });
  await waitFor(() => {
    expect(getBtn(rootB.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).toHaveAttribute("aria-current", "page");
  });

  // PageTabs (Inbox) hosting a favorited thread in its side panel highlights that thread in Favorites.
  const inboxTabs = renderHook(() =>
    useChannelTabState(owner.session, undefined, "page:inbox"),
  );
  const inboxTarget: OpenTarget = {
    version: 1,
    kind: "page",
    pluginId: "buzz.inbox",
    pageId: "inbox",
    scope: navScope,
  };
  act(() => {
    inboxTabs.result.current.openThreadTab(
      "beta",
      rootBeta.id,
      rootBeta.id,
      undefined,
      "side",
    );
    navigator.setTarget(inboxTarget);
  });
  view.rerender(
    <ToastProvider>
      <ChannelNavigationProvider relay={relayService}>
        <PrimarySidebar
          relay={relayService}
          navigator={navigator}
          target={inboxTarget}
        >
          {null}
        </PrimarySidebar>
      </ChannelNavigationProvider>
    </ToastProvider>,
  );
  await waitFor(() => {
    expect(getBtn(rootBeta.id)).toHaveAttribute("aria-current", "page");
    expect(getBtn(rootA.id)).not.toHaveAttribute("aria-current");
    expect(getAlpha()).not.toHaveAttribute("aria-current");
  });

  // Closing the Inbox side pane clears the top-level highlight.
  act(() => {
    inboxTabs.result.current.setPaneOpen(false);
  });
  await waitFor(() => {
    expect(getBtn(rootBeta.id)).not.toHaveAttribute("aria-current");
  });

  inboxTabs.unmount();
  tabHook.unmount();
});
