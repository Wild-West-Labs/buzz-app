// @vitest-environment jsdom
import { Context } from "@deepseek-ai/cordis";
import { afterEach, expect, it, vi } from "vitest";
import type { Communities } from "../communities/service";
import { bundledOwner } from "../../plugins/provenance";
import {
  activityFeedOf,
  bindActivityScope,
  createActivity,
  type Activity,
} from "./service";

const viewerA = "a".repeat(64);
const viewerB = "b".repeat(64);
const originOne = "https://one.example";
const originTwo = "https://two.example";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanups.splice(0).reverse()) stop();
  localStorage.clear();
  sessionStorage.clear();
});

function setupHost(
  authorized: Parameters<typeof createActivity>[1] = () => true,
) {
  const root = new Context();
  const active = new Map<string, string>();
  const statusListeners = new Set<() => void>();
  root.provide("pluginStatus", {
    isActive: (id: string, revision: string) => active.get(id) === revision,
    subscribe: (listener: () => void) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  });
  const host = createActivity(root, authorized);
  cleanups.push(() => void root.fiber.dispose());

  function mountPlugin(
    id: string,
    revision = "r1",
    options: { bundled?: boolean; activateImmediately?: boolean } = {},
  ) {
    const owner = Object.freeze({ id, revision });
    if (options.bundled) bundledOwner(owner);
    const child = root.extend({ pluginOwner: owner });
    const fiber = child.plugin(() => {});
    if (options.activateImmediately !== false) {
      active.set(id, revision);
      for (const fn of statusListeners) fn();
    }
    const activity = fiber.ctx.reflect.get("activity") as Activity;
    return {
      ctx: fiber.ctx,
      activity,
      activate() {
        active.set(id, revision);
        for (const fn of statusListeners) fn();
      },
      async dispose() {
        active.delete(id);
        for (const fn of statusListeners) fn();
        await fiber.dispose();
      },
    };
  }

  return { root, host, mountPlugin };
}

it("publishes, updates, removes, filters clear(), and stays strictly RAM-only", () => {
  const { host, mountPlugin } = setupHost();
  host.setScope({ viewer: viewerA, communityOrigin: originOne });
  const plugin = mountPlugin("acme.chat");

  const published = plugin.activity.publish({
    id: "m1",
    kind: "mention",
    title: "Mentioned you",
    body: "Please check **this** item",
    actorName: "Alex",
    actorAvatar: "https://cdn.example/alex.png",
    channelName: "#partner-ops",
    sourceLabel: "Bridge",
    timestamp: 1_700_000_000_500, // ms -> normalized to Unix seconds
    unread: true,
    pageId: "channel",
    params: { channel: "C1", ts: "1700000000.1" },
  });
  expect(published).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);

  const first = host.feed.snapshot();
  expect(first.unreadCount).toBe(1);
  expect(first.items).toHaveLength(1);
  expect(first.items[0]).toMatchObject({
    key: "acme.chat/m1",
    id: "m1",
    pluginId: "acme.chat",
    kind: "mention",
    title: "Mentioned you",
    body: "Please check this item",
    actorName: "Alex",
    actorAvatar: "https://cdn.example/alex.png",
    actorKind: "human",
    channelName: "#partner-ops",
    sourceLabel: "Bridge",
    timestamp: 1_700_000_000,
    unread: true,
    target: {
      version: 1,
      kind: "page",
      pluginId: "acme.chat",
      pageId: "channel",
      scope: { viewer: viewerA, communityOrigin: originOne },
      route: { version: 1, params: { channel: "C1", ts: "1700000000.1" } },
    },
  });

  // Upsert updates in place and drops unsafe avatar URLs.
  plugin.activity.upsert({
    id: "m1",
    kind: "reply",
    title: "Replied in thread",
    actorName: "Alex",
    actorAvatar: "javascript:alert(1)",
    channelName: "#partner-ops",
    timestamp: 1_700_000_050,
    unread: true,
    pageId: "channel",
  });
  expect(host.feed.snapshot().items[0]).toMatchObject({
    kind: "reply",
    title: "Replied in thread",
    timestamp: 1_700_000_050,
  });
  expect(host.feed.snapshot().items[0]?.actorAvatar).toBeUndefined();

  // Add a second item, test markRead(), clear(filter), and remove().
  plugin.activity.upsert({
    id: "m2",
    kind: "reaction",
    title: "Reacted 👍",
    actorName: "Sam",
    channelName: "#other",
    timestamp: 1_700_000_100,
    unread: true,
    onOpen: () => {},
  });
  expect(host.feed.snapshot().unreadCount).toBe(2);
  expect(plugin.activity.markRead("m2")).toBe(true);
  expect(host.feed.snapshot().unreadCount).toBe(1);

  plugin.activity.clear({ channelName: "#other" });
  expect(host.feed.snapshot().items.map((item) => item.id)).toEqual(["m1"]);

  expect(plugin.activity.remove("m1")).toBe(true);
  expect(host.feed.snapshot().items).toEqual([]);
  expect(localStorage.length).toBe(0);
  expect(sessionStorage.length).toBe(0);
});

it("wipes RAM entries on plugin dispose, community switch, personal space, and viewer switch", async () => {
  const { host, mountPlugin } = setupHost();
  const client = {
    viewer: viewerA as string | undefined,
    selected: originOne as string | null,
    memberships: [{ id: originOne }, { id: originTwo }],
  };
  const listeners = new Set<() => void>();
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };
  const notify = () => {
    for (const fn of listeners) fn();
  };
  const communities = {
    snapshot: () => client,
    subscribe,
    relay: { snapshot: () => ({ status: "ready" }), subscribe },
  } as unknown as Communities;
  cleanups.push(bindActivityScope(host, communities));

  const pluginA = mountPlugin("acme.one");
  const pluginB = mountPlugin("acme.two");

  pluginA.activity.upsert({
    id: "a1",
    kind: "message",
    title: "From A",
    actorName: "Alice",
    timestamp: 100,
    unread: true,
    pageId: "view",
  });
  pluginB.activity.upsert({
    id: "b1",
    kind: "message",
    title: "From B",
    actorName: "Bob",
    timestamp: 101,
    unread: true,
    pageId: "view",
  });
  expect(host.feed.snapshot().items).toHaveLength(2);

  // Plugin dispose clears only that plugin's items.
  await pluginA.dispose();
  expect(host.feed.snapshot().items.map((item) => item.key)).toEqual([
    "acme.two/b1",
  ]);

  // Community switch wipes all remaining items from RAM.
  client.selected = originTwo;
  notify();
  expect(host.feed.snapshot().items).toEqual([]);
  expect(host.feed.snapshot().scope).toEqual({
    viewer: viewerA,
    communityOrigin: originTwo,
  });

  // Stale explicit scope from originOne is dropped.
  expect(
    pluginB.activity.upsert({
      id: "stale",
      kind: "message",
      title: "Stale community",
      actorName: "Bob",
      timestamp: 102,
      unread: true,
      scope: { viewer: viewerA, communityOrigin: originOne },
      pageId: "view",
    }),
  ).toBe(false);
  expect(host.feed.snapshot().items).toEqual([]);

  // Publish in originTwo, then switch viewer -> wiped immediately.
  expect(
    pluginB.activity.upsert({
      id: "b2",
      kind: "mention",
      title: "In community two",
      actorName: "Bob",
      timestamp: 103,
      unread: true,
      pageId: "view",
    }),
  ).toBe(true);
  expect(host.feed.snapshot().unreadCount).toBe(1);

  client.viewer = viewerB;
  notify();
  expect(host.feed.snapshot().items).toEqual([]);
  expect(host.feed.snapshot().unreadCount).toBe(0);

  // Leaving to Personal space clears items and drops publishes until a community is selected.
  pluginB.activity.upsert({
    id: "b3",
    kind: "message",
    title: "Viewer B item",
    actorName: "Bob",
    timestamp: 104,
    unread: true,
    pageId: "view",
  });
  expect(host.feed.snapshot().items).toHaveLength(1);
  client.selected = null;
  notify();
  expect(host.feed.snapshot().items).toEqual([]);
  expect(
    pluginB.activity.upsert({
      id: "b4",
      kind: "message",
      title: "Personal space",
      actorName: "Bob",
      timestamp: 105,
      unread: true,
      pageId: "view",
    }),
  ).toBe(false);
});

it("enforces plugin isolation, target ownership, authorization, and bundled-only hostFeed access", () => {
  const authorized = vi.fn(() => true);
  const { host, mountPlugin } = setupHost(authorized);
  host.setScope({ viewer: viewerA, communityOrigin: originOne });

  const external = mountPlugin("acme.external");
  const other = mountPlugin("acme.other");
  const bundled = mountPlugin("buzz.inbox", "r1", { bundled: true });

  // External plugins cannot inspect other plugins' items via hostFeed().
  expect(() => activityFeedOf(external.activity)).toThrow(
    "Activity feed is available only to bundled plugins",
  );
  // Bundled plugins can read hostFeed().
  expect(activityFeedOf(bundled.activity)).toBe(host.feed);

  // External plugin cannot forge another plugin's page target.
  expect(() =>
    external.activity.upsert({
      id: "spoof",
      kind: "message",
      title: "Spoof",
      actorName: "Mallory",
      timestamp: 100,
      unread: true,
      target: {
        version: 1,
        kind: "page",
        pluginId: "acme.other",
        pageId: "channel",
      },
    }),
  ).toThrow("Activity item target must belong to the owning plugin");

  // External plugin cannot clear or markRead another plugin's items.
  other.activity.upsert({
    id: "secret",
    kind: "message",
    title: "Private",
    actorName: "Sam",
    timestamp: 200,
    unread: true,
    pageId: "view",
  });
  external.activity.clear();
  expect(external.activity.markRead("secret")).toBe(false);
  expect(external.activity.remove("secret")).toBe(false);
  expect(host.feed.snapshot().items).toHaveLength(1);

  // Unauthorized target is dropped.
  authorized.mockReturnValueOnce(false);
  expect(
    external.activity.upsert({
      id: "blocked",
      kind: "message",
      title: "Blocked",
      actorName: "Alex",
      timestamp: 201,
      unread: true,
      pageId: "view",
    }),
  ).toBe(false);
  expect(host.feed.snapshot().items).toHaveLength(1);
});

it("invokes onMarkRead, onMarkUnread, and onMarkAllRead callbacks safely", async () => {
  const { host, mountPlugin } = setupHost();
  host.setScope({ viewer: viewerA, communityOrigin: originOne });

  const pluginWithHandler = mountPlugin("acme.handled");
  const pluginPerItem = mountPlugin("acme.peritem");

  const onMarkRead = vi.fn();
  const onMarkUnread = vi.fn();
  const onMarkAllRead = vi.fn();
  const fallbackRead = vi.fn(() => {
    throw new Error("plugin failure should not break host");
  });

  pluginWithHandler.activity.onMarkAllRead(onMarkAllRead);
  pluginWithHandler.activity.upsert({
    id: "one",
    kind: "mention",
    title: "Hello",
    actorName: "Alex",
    timestamp: 100,
    unread: true,
    pageId: "channel",
    onMarkRead,
    onMarkUnread,
  });
  pluginPerItem.activity.upsert({
    id: "two",
    kind: "message",
    title: "Update",
    actorName: "Sam",
    timestamp: 101,
    unread: true,
    pageId: "channel",
    onMarkRead: fallbackRead,
  });

  await host.feed.markItemRead("acme.handled/one");
  expect(onMarkRead).toHaveBeenCalledOnce();
  expect(host.feed.snapshot().unreadCount).toBe(1);

  await host.feed.markItemUnread("acme.handled/one");
  expect(onMarkUnread).toHaveBeenCalledOnce();
  expect(host.feed.snapshot().unreadCount).toBe(2);

  await host.feed.markAllItemsRead();
  expect(host.feed.snapshot().unreadCount).toBe(0);
  expect(onMarkAllRead).toHaveBeenCalledExactlyOnceWith({
    viewer: viewerA,
    communityOrigin: originOne,
  });
  expect(fallbackRead).toHaveBeenCalledOnce();
});

it("evicts oldest read items first when a plugin exceeds the RAM cap", () => {
  const { host, mountPlugin } = setupHost();
  host.setScope({ viewer: viewerA, communityOrigin: originOne });
  const plugin = mountPlugin("acme.cap");

  plugin.activity.upsert({
    id: "read-old",
    kind: "message",
    title: "Old read",
    actorName: "Alex",
    timestamp: 50,
    unread: false,
    pageId: "view",
  });
  for (let i = 1; i <= 100; i++) {
    plugin.activity.upsert({
      id: `unread-${i}`,
      kind: "message",
      title: `Unread ${i}`,
      actorName: "Alex",
      timestamp: 100 + i,
      unread: true,
      pageId: "view",
    });
  }
  const items = host.feed.snapshot().items;
  expect(items).toHaveLength(100);
  expect(items.some((item) => item.id === "read-old")).toBe(false);
});

it("accepts bounded inline raster data avatars and drops unsafe or oversized avatar values", async () => {
  const { host, mountPlugin } = setupHost();
  host.setScope({ viewer: viewerA, communityOrigin: originOne });
  const plugin = mountPlugin("acme.avatar");

  const validInlineAvatars = [
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1ioAAAAASUVORK5CYII=",
    "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==",
    "data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=",
    "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  ];

  for (const [index, avatar] of validInlineAvatars.entries()) {
    expect(
      plugin.activity.upsert({
        id: `valid-${index}`,
        kind: "reply",
        title: "Thread reply",
        actorName: "Synthetic Sender",
        actorAvatar: avatar,
        channelName: "#partner-ops",
        sourceLabel: "Bridge",
        timestamp: 1_700_000_000 + index,
        unread: true,
        pageId: "channel",
      }),
    ).toBe(true);
    const stored = host.feed
      .snapshot()
      .items.find((item) => item.id === `valid-${index}`);
    expect(stored?.actorAvatar).toBe(avatar);
  }

  // Preserves actorAvatar across read/unread toggles.
  await host.feed.markItemRead("acme.avatar/valid-0");
  expect(
    host.feed.snapshot().items.find((item) => item.id === "valid-0")
      ?.actorAvatar,
  ).toBe(validInlineAvatars[0]);
  await host.feed.markItemUnread("acme.avatar/valid-0");
  expect(
    host.feed.snapshot().items.find((item) => item.id === "valid-0")
      ?.actorAvatar,
  ).toBe(validInlineAvatars[0]);

  // Unsafe, malformed, or oversized avatar values are dropped while keeping the item.
  const rejectedAvatars = [
    "data:image/svg+xml;base64,PHN2Zy8+",
    "data:image/svg+xml,<svg/>",
    "data:text/html;base64,PGI+aGk8L2I+",
    "data:image/png;base64,",
    "data:image/png;base64,AA BB",
    `data:image/png;base64,${"A".repeat(32 * 1024)}`,
    "http://cdn.example/avatar.png",
    "https://user:pass@cdn.example/avatar.png",
    "file:///tmp/avatar.png",
    "blob:https://cdn.example/123",
    "javascript:alert(1)",
  ];

  for (const [index, avatar] of rejectedAvatars.entries()) {
    expect(
      plugin.activity.upsert({
        id: `rejected-${index}`,
        kind: "message",
        title: "Update",
        actorName: "Fallback Sender",
        actorAvatar: avatar,
        timestamp: 1_700_000_100 + index,
        unread: true,
        pageId: "channel",
      }),
    ).toBe(true);
    const stored = host.feed
      .snapshot()
      .items.find((item) => item.id === `rejected-${index}`);
    expect(stored?.actorAvatar).toBeUndefined();
  }

  // Scope switch wipes RAM items and inline avatars cleanly.
  host.setScope({ viewer: viewerB, communityOrigin: originOne });
  expect(host.feed.snapshot().items).toEqual([]);
});
