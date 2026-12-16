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
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { useChannelTabState } from "./useChannelTabState";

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
