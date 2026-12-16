// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { Context } from "@deepseek-ai/cordis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createActivity, type Activity } from "../../features/activity/service";
import { stubAvatarBrowserApis } from "../../features/agents/avatar-testing";
import type { Navigation } from "../../features/navigation/controller";
import type { ReadFilter, RelayEvent } from "../../features/relay/events";
import { matchesEvent } from "../../features/relay/projection";
import type { RelayData, RelaySnapshot } from "../../features/relay/service";
import { createRelaySession } from "../../features/relay/session";
import {
  readJournal,
  type ReadJournal,
} from "../../features/relay/read-state-storage";
import {
  keypair,
  message,
  metadata,
  roster,
} from "../../features/relay/testing";
import { ToastProvider } from "../../shared/design-system/ui/Toast";
import { InboxBadge } from "./InboxBadge";
import { InboxPage } from "./InboxPage";
import { InboxPreview } from "./InboxPreview";

const origin = "https://relay.example";
const cleanups: (() => void)[] = [];

stubAvatarBrowserApis();
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  for (const stop of cleanups.splice(0).reverse()) stop();
});

function setupFixture() {
  const viewer = keypair();
  const peer = keypair();
  const relayKey = keypair();
  const publish = vi.fn(async () => {});
  const sign = vi.fn(async () => {
    throw new Error("Local activity must never sign relay events");
  });
  const seeded: RelayEvent[] = [
    roster(relayKey, "general", [viewer.pubkey, peer.pubkey], 1_700_000_000),
    metadata(relayKey, "general", "general", 1_700_000_000),
    message(peer, "general", "Native mention hello", 1_700_000_200, [
      ["p", viewer.pubkey],
    ]),
  ];
  let journal: ReadJournal | undefined;
  const owner = createRelaySession(
    {
      viewer: viewer.pubkey,
      relayAuthor: relayKey.pubkey,
      query: async (filters: readonly ReadFilter[]) =>
        filters.flatMap((filter) =>
          seeded.filter((event) => matchesEvent(event, filter)),
        ),
      media: () => undefined,
      readState: {
        decode: async () => [],
        sign,
        publish,
      },
      subscribe(callbacks) {
        callbacks.state({ status: "connected", routes: [] });
        return { update() {}, retry() {}, dispose() {} };
      },
    },
    {
      readStateFloor: () => 0,
      readStateStorage: {
        capture: async () => structuredClone(journal),
        async update(change) {
          journal = readJournal(change(journal), viewer.pubkey);
          return journal;
        },
        close() {},
      },
      readPublisherLock: async () => {},
    },
  );
  cleanups.push(owner.dispose);

  const snapshot: RelaySnapshot = {
    status: "ready",
    viewer: viewer.pubkey,
    scope: `${origin}:${viewer.pubkey}`,
    generation: 1,
    session: owner.session,
  };
  const relay: RelayData = {
    snapshot: () => snapshot,
    subscribe: () => () => {},
    tryAgain: vi.fn(),
  } as unknown as RelayData;

  const open = vi.fn(async () => ({ status: "opened" as const }));
  const navigator = {
    open,
    snapshot: () => ({
      entry: {
        id: "visit",
        target: {
          version: 1,
          kind: "page" as const,
          pluginId: "buzz.inbox",
          pageId: "inbox",
        },
      },
      attempt: {},
    }),
    subscribe: () => () => {},
  } as unknown as Navigation;

  const root = new Context();
  const active = new Map<string, string>([["acme.bridge", "r1"]]);
  root.provide("pluginStatus", {
    isActive: (id: string, revision: string) => active.get(id) === revision,
    subscribe: () => () => {},
  });
  const activityHost = createActivity(root);
  activityHost.setScope({ viewer: viewer.pubkey, communityOrigin: origin });
  cleanups.push(() => void root.fiber.dispose());

  const fiber = root
    .extend({
      pluginOwner: Object.freeze({ id: "acme.bridge", revision: "r1" }),
    })
    .plugin(() => {});
  const pluginActivity = fiber.ctx.reflect.get("activity") as Activity;

  return {
    viewer,
    relay,
    navigator,
    open,
    publish,
    sign,
    activityHost,
    pluginActivity,
    disposePlugin: async () => {
      active.delete("acme.bridge");
      await fiber.dispose();
    },
  };
}

it("merges local plugin items chronologically, filters across tabs and Unread, opens targets, and invokes onMarkRead without relay writes", async () => {
  const h = setupFixture();
  const onMentionRead = vi.fn();
  const onOpen = vi.fn();

  h.pluginActivity.upsert({
    id: "mention-newest",
    kind: "mention",
    title: "Mentioned you",
    body: "Newest bridge mention",
    actorName: "Alex",
    channelName: "#partner-ops",
    sourceLabel: "External",
    timestamp: 1_700_000_300,
    unread: true,
    pageId: "channel",
    params: { channel: "C1", thread: "1700.1", ts: "1700.2" },
    onOpen,
    onMarkRead: onMentionRead,
  });
  h.pluginActivity.upsert({
    id: "reply-older",
    kind: "reply",
    title: "Replied in thread",
    body: "Older bridge thread reply",
    actorName: "Sam",
    channelName: "#partner-ops",
    sourceLabel: "External",
    timestamp: 1_700_000_100,
    unread: false,
    pageId: "channel",
    params: { channel: "C1", thread: "1700.0" },
  });
  h.pluginActivity.upsert({
    id: "reaction-item",
    kind: "reaction",
    title: "Reacted 👍",
    body: "Ship it!",
    actorName: "Jordan",
    channelName: "#partner-ops",
    sourceLabel: "External",
    timestamp: 1_700_000_250,
    unread: true,
    pageId: "channel",
    params: { channel: "C1", ts: "1700.3" },
  });

  render(
    <ToastProvider>
      <InboxBadge relay={h.relay} activity={h.activityHost.feed} />
      <InboxPage
        relay={h.relay}
        navigator={h.navigator}
        activity={h.activityHost.feed}
      />
    </ToastProvider>,
  );

  // Badge counts native unread (1) + local unread (2) = 3.
  await waitFor(() =>
    expect(screen.getByLabelText("3 unread")).toBeInTheDocument(),
  );

  // Chronological order in All: mention-newest (300), reaction-item (250), native (200), reply-older (100).
  const list = () => within(screen.getByRole("list", { name: "Activity" }));
  await waitFor(() =>
    expect(list().getAllByRole("button", { name: /^Open / })).toHaveLength(4),
  );
  const labels = list()
    .getAllByRole("button", { name: /^Open / })
    .map((button) => button.getAttribute("aria-label"));
  expect(labels[0]).toContain("Alex in #partner-ops · External");
  expect(labels[1]).toContain("Jordan in #partner-ops · External");
  expect(labels[2]).toContain("#general");
  expect(labels[3]).toContain("Sam in #partner-ops · External");

  // Filter: Threads shows only reply-older.
  await userEvent.click(screen.getByRole("tab", { name: "Threads" }));
  expect(
    list()
      .getAllByRole("button", { name: /^Open / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Open Sam in #partner-ops · External"]);

  // Filter: Reactions shows reaction-item.
  await userEvent.click(screen.getByRole("tab", { name: "Reactions" }));
  expect(
    list()
      .getAllByRole("button", { name: /^Open / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Open Jordan in #partner-ops · External"]);
  expect(screen.getByText("Reacted 👍 · Ship it!")).toBeInTheDocument();

  // Filter: Mentions + Unread shows mention-newest and native mention.
  await userEvent.click(screen.getByRole("tab", { name: "Mentions" }));
  await userEvent.click(screen.getByRole("switch", { name: "Unread" }));
  expect(list().getAllByRole("button", { name: /^Open / })).toHaveLength(2);

  // Clicking mention-newest navigates to plugin page+params, invokes onOpen and onMarkRead, and drops badge to 2.
  await userEvent.click(
    list().getByRole("button", {
      name: "Open Alex in #partner-ops · External",
    }),
  );
  expect(h.open).toHaveBeenCalledWith({
    version: 1,
    kind: "page",
    pluginId: "acme.bridge",
    pageId: "channel",
    scope: { viewer: h.viewer.pubkey, communityOrigin: origin },
    route: {
      version: 1,
      params: { channel: "C1", thread: "1700.1", ts: "1700.2" },
    },
  });
  expect(onOpen).toHaveBeenCalledOnce();
  expect(onMentionRead).toHaveBeenCalledOnce();
  await waitFor(() =>
    expect(screen.getByLabelText("2 unread")).toBeInTheDocument(),
  );

  // No relay writes or signing ever happened.
  expect(h.publish).not.toHaveBeenCalled();
  expect(h.sign).not.toHaveBeenCalled();
});

it("shows local plugin activity in InboxPreview, updates summary, and marks read via hover button or click", async () => {
  const h = setupFixture();
  const close = vi.fn();
  const onMarkRead = vi.fn();

  h.pluginActivity.upsert({
    id: "preview-1",
    kind: "mention",
    title: "Ping",
    body: "Check preview item",
    actorName: "Taylor",
    channelName: "#partner-ops",
    sourceLabel: "External",
    timestamp: 1_700_000_500,
    unread: true,
    pageId: "channel",
    params: { channel: "C9" },
    onMarkRead,
  });

  render(
    <ToastProvider>
      <InboxPreview
        relay={h.relay}
        navigator={h.navigator}
        activity={h.activityHost.feed}
        close={close}
      />
    </ToastProvider>,
  );

  // Summary reflects native (1 mention) + local (1 mention) = 2 unread · 2 mentions.
  await waitFor(() =>
    expect(screen.getByText(/2 unread · 2 mentions/)).toBeInTheDocument(),
  );

  // Hover "Mark as read" marks read without closing preview or navigating.
  fireEvent.click(
    screen.getByRole("button", {
      name: "Mark as read Taylor in #partner-ops · External",
    }),
  );
  await waitFor(() => expect(onMarkRead).toHaveBeenCalledOnce());
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByText(/1 unread · 1 mention/)).toBeInTheDocument();

  // Clicking row closes preview and opens target.
  await userEvent.click(
    screen.getByRole("button", {
      name: "Open Taylor in #partner-ops · External",
    }),
  );
  expect(close).toHaveBeenCalledOnce();
  expect(h.open).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "page",
      pluginId: "acme.bridge",
      pageId: "channel",
      route: { version: 1, params: { channel: "C9" } },
    }),
  );

  // Disposing plugin clears item from InboxPreview.
  await act(async () => {
    await h.disposePlugin();
  });
  expect(
    screen.queryByRole("button", {
      name: "Open Taylor in #partner-ops · External",
    }),
  ).not.toBeInTheDocument();
});

it("supports From sender filtering and Mark as read / Mark as unread context menu actions on local plugin items", async () => {
  const h = setupFixture();
  const onMarkRead = vi.fn();
  const onMarkUnread = vi.fn();

  h.pluginActivity.upsert({
    id: "human-1",
    kind: "message",
    title: "Human update",
    actorName: "Casey",
    actorKind: "human",
    channelName: "#partner-ops",
    timestamp: 1_700_000_400,
    unread: true,
    pageId: "channel",
    onMarkRead,
    onMarkUnread,
  });
  h.pluginActivity.upsert({
    id: "agent-1",
    kind: "message",
    title: "Bot digest",
    actorName: "HelperBot",
    actorKind: "agent",
    channelName: "#partner-ops",
    timestamp: 1_700_000_350,
    unread: false,
    pageId: "channel",
  });

  render(
    <ToastProvider>
      <InboxPage
        relay={h.relay}
        navigator={h.navigator}
        activity={h.activityHost.feed}
      />
    </ToastProvider>,
  );

  const list = () => within(screen.getByRole("list", { name: "Activity" }));
  await waitFor(() =>
    expect(
      list().getByRole("button", { name: "Open Casey in #partner-ops" }),
    ).toBeInTheDocument(),
  );

  // Filter From -> Agents shows only HelperBot.
  const user = userEvent.setup();
  const fromButton = screen.getByRole("button", { name: "From anyone" });
  act(() => fromButton.focus());
  await user.keyboard("{Enter}");
  await user.click(
    await screen.findByRole("menuitemradio", { name: "Agents" }),
  );
  expect(
    list()
      .getAllByRole("button", { name: /^Open / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Open HelperBot in #partner-ops"]);

  // Reset From -> Anyone.
  const fromAgents = screen.getByRole("button", { name: "From agents" });
  act(() => fromAgents.focus());
  await user.keyboard("{Enter}");
  await user.click(
    await screen.findByRole("menuitemradio", { name: "Anyone" }),
  );

  // Context menu Mark as read -> invokes onMarkRead.
  const humanRow = list().getByRole("button", {
    name: "Open Casey in #partner-ops",
  });
  fireEvent.contextMenu(humanRow);
  await user.click(
    await screen.findByRole("menuitem", { name: "Mark as read" }),
  );
  await waitFor(() => expect(onMarkRead).toHaveBeenCalledOnce());

  // Context menu now offers Mark as unread -> invokes onMarkUnread.
  fireEvent.contextMenu(humanRow);
  await user.click(
    await screen.findByRole("menuitem", { name: "Mark as unread" }),
  );
  await waitFor(() => expect(onMarkUnread).toHaveBeenCalledOnce());
});
