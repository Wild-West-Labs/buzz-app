import { Service, type Context } from "@deepseek-ai/cordis";
import type {} from "../../plugins/api";
import type {} from "../../plugins/status";
import { isBundledOwner } from "../../plugins/provenance";
import { communityDestination, relayOrigin } from "../communities/destination";
import type { Communities } from "../communities/service";
import { plainText, shortText } from "../markdown/plain-text";
import {
  parseOpenTarget,
  type JsonValue,
  type NavigationScope,
  type OpenTarget,
} from "../navigation/targets";

export type ActivityItemKind = "mention" | "reply" | "reaction" | "message";
export type ActivityActorKind = "human" | "agent";

export type ActivityItemInput = Readonly<{
  /** Stable identifier unique within the publishing plugin. */
  id: string;
  /** Classification used by Buzz Activity tabs (All, Threads, Mentions, Reactions). */
  kind: ActivityItemKind;
  /** Short headline or fallback summary (bounded by the host). */
  title: string;
  /** Optional short message snippet (flattened and bounded by the host). */
  body?: string | undefined;
  /** Display name of the person or agent who triggered this item. */
  actorName: string;
  /** Optional avatar URL for the actor (`https:` URL or bounded raster `data:image/*;base64,...`); unsafe or oversized values are dropped. */
  actorAvatar?: string | undefined;
  /** Whether the actor is a human or an agent. Defaults to `"human"`. */
  actorKind?: ActivityActorKind | undefined;
  /** Optional channel or conversation display name. */
  channelName?: string | undefined;
  /** Optional short source label shown beside the channel name. */
  sourceLabel?: string | undefined;
  /** Event timestamp in Unix seconds or milliseconds (normalized to Unix seconds). */
  timestamp: number;
  /** Whether the item is currently unread. */
  unread: boolean;
  /** Optional viewer + community scope; must match the active scope if provided. */
  scope?: NavigationScope | undefined;
  /** Plugin page ID to navigate to when clicked (alternative to `target`). */
  pageId?: string | undefined;
  /** Optional JSON route params paired with `pageId`. */
  params?: JsonValue | undefined;
  /** Explicit plugin-owned navigation target (alternative to `pageId` + `params`). */
  target?: OpenTarget | undefined;
  /** Optional open callback invoked when the user activates this item. */
  onOpen?: (() => void | Promise<void>) | undefined;
  /** Called when Buzz marks this item read (open, row action, or Shift+Esc fallback). */
  onMarkRead?: (() => void | Promise<void>) | undefined;
  /** Called when Buzz marks this item unread from the Activity context menu. */
  onMarkUnread?: (() => void | Promise<void>) | undefined;
}>;

export type ActivityClearFilter =
  | Readonly<{
      kind?: ActivityItemKind | undefined;
      channelName?: string | undefined;
      unread?: boolean | undefined;
    }>
  | ((
      item: Readonly<{
        id: string;
        kind: ActivityItemKind;
        channelName?: string | undefined;
        unread: boolean;
        timestamp: number;
      }>,
    ) => boolean);

export type ActivityMarkAllReadHandler = (
  scope: NavigationScope,
) => void | Promise<void>;

/** Public plugin-facing RAM-only Activity capability (`ctx.activity`). */
export interface Activity {
  readonly version: 1;
  /** Insert or update a RAM-only Activity item for the active viewer and community. */
  publish(item: ActivityItemInput): boolean;
  /** Alias for `publish`. */
  upsert(item: ActivityItemInput): boolean;
  /** Remove one Activity item owned by this plugin. */
  remove(id: string): boolean;
  /** Remove all Activity items owned by this plugin, or those matching `filter`. */
  clear(filter?: ActivityClearFilter): void;
  /** Mark one Activity item read locally without invoking `onMarkRead`. */
  markRead(id: string): boolean;
  /** Mark all of this plugin's Activity items read locally. */
  markAllRead(): void;
  /** Register a callback invoked when the user triggers Mark all as read (Shift+Esc). */
  onMarkAllRead(handler: ActivityMarkAllReadHandler): () => void;
}

/** Host-internal and bundled-Inbox representation of a validated RAM-only item. */
export type LocalActivityItem = Readonly<{
  /** Globally unique key (`pluginId/itemId`). */
  key: string;
  /** Plugin-local item identifier. */
  id: string;
  pluginId: string;
  kind: ActivityItemKind;
  title: string;
  body?: string | undefined;
  actorName: string;
  actorAvatar?: string | undefined;
  actorKind: ActivityActorKind;
  channelName?: string | undefined;
  sourceLabel?: string | undefined;
  /** Normalized Unix timestamp in seconds. */
  timestamp: number;
  unread: boolean;
  scope: NavigationScope;
  target?: OpenTarget | undefined;
  onOpen?: (() => void | Promise<void>) | undefined;
}>;

export type ActivitySnapshot = Readonly<{
  scope: NavigationScope | undefined;
  items: readonly LocalActivityItem[];
  unreadCount: number;
}>;

/** Read and host-mutation surface consumed by Buzz's Activity UI, Dock badge, and shortcuts. */
export type ActivityFeed = Readonly<{
  snapshot: () => ActivitySnapshot;
  subscribe: (listener: () => void) => () => void;
  unreadCount: (allows?: (target: OpenTarget) => boolean) => number;
  markItemRead: (key: string) => Promise<void>;
  markItemUnread: (key: string) => Promise<void>;
  markAllItemsRead: () => Promise<void>;
}>;

export type ActivityHost = Readonly<{
  service: ActivityService;
  feed: ActivityFeed;
  setScope: (scope: NavigationScope | undefined) => void;
}>;

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Read with `ctx.reflect.get("activity")` for old-host compatibility. */
    activity?: Activity;
  }
}

const VALID_KINDS = new Set<ActivityItemKind>([
  "mention",
  "reply",
  "reaction",
  "message",
]);
const HEX_PUBKEY = /^[a-f0-9]{64}$/i;
const MAX_ID_LENGTH = 256;
const MAX_ITEMS_PER_PLUGIN = 100;
const MAX_TITLE_LENGTH = 140;
const MAX_BODY_LENGTH = 240;
const MAX_ACTOR_LENGTH = 80;
const MAX_CHANNEL_LENGTH = 80;
const MAX_SOURCE_LABEL_LENGTH = 32;
const MAX_AVATAR_URL_LENGTH = 2048;
const MAX_INLINE_AVATAR_LENGTH = 32 * 1024;
const INLINE_RASTER_AVATAR =
  /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;

type StoredActivityItem = {
  item: LocalActivityItem;
  onMarkRead?: (() => void | Promise<void>) | undefined;
  onMarkUnread?: (() => void | Promise<void>) | undefined;
};

type PluginBucket = {
  pluginId: string;
  revision: string;
  items: Map<string, StoredActivityItem>;
  markAllReadHandlers: Set<ActivityMarkAllReadHandler>;
  effectAttached: boolean;
};

function sanitizeAvatarUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (/[\s\p{Cc}\p{Cf}]/u.test(value)) return undefined;
  if (
    value.length <= MAX_INLINE_AVATAR_LENGTH &&
    INLINE_RASTER_AVATAR.test(value)
  )
    return value;
  if (value.length > MAX_AVATAR_URL_LENGTH) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password)
      return undefined;
    return parsed.href;
  } catch {
    return undefined;
  }
}

function normalizeScope(scope: NavigationScope): NavigationScope {
  if (
    !scope ||
    typeof scope.viewer !== "string" ||
    !HEX_PUBKEY.test(scope.viewer) ||
    typeof scope.communityOrigin !== "string"
  )
    throw new Error("Invalid activity scope");
  return Object.freeze({
    viewer: scope.viewer.toLowerCase(),
    communityOrigin: relayOrigin(scope.communityOrigin),
  });
}

function sameScope(
  a: NavigationScope | undefined,
  b: NavigationScope | undefined,
) {
  return a?.viewer === b?.viewer && a?.communityOrigin === b?.communityOrigin;
}

function normalizeTimestamp(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    throw new Error("Activity item timestamp must be a positive finite number");
  // Accept both Unix seconds and JS milliseconds; store Unix seconds.
  return value > 1e11 ? Math.floor(value / 1000) : Math.floor(value);
}

function validateId(id: unknown): string {
  if (
    typeof id !== "string" ||
    !id.length ||
    id.length > MAX_ID_LENGTH ||
    /[\p{Cc}\p{Cf}]/u.test(id)
  )
    throw new Error("Invalid activity item id");
  return id;
}

class ActivityStore {
  private readonly buckets = new Map<string, PluginBucket>();
  private readonly listeners = new Set<() => void>();
  private currentScope: NavigationScope | undefined;
  private closed = false;
  private state: ActivitySnapshot = Object.freeze({
    scope: undefined,
    items: Object.freeze([]),
    unreadCount: 0,
  });

  constructor(
    private readonly root: Context,
    private readonly authorized: (target: OpenTarget) => boolean,
  ) {}

  private isBucketActive(bucket: PluginBucket) {
    return (
      !this.root.pluginStatus ||
      this.root.pluginStatus.isActive(bucket.pluginId, bucket.revision)
    );
  }

  private bucketKey(owner: { id: string; revision: string }) {
    return `${owner.id}\0${owner.revision}`;
  }

  private ensureBucket(ctx: Context): PluginBucket {
    const owner = ctx.pluginOwner;
    if (!owner)
      throw new Error("Activity items must be managed by an installed plugin");
    const key = this.bucketKey(owner);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = {
        pluginId: owner.id,
        revision: owner.revision,
        items: new Map(),
        markAllReadHandlers: new Set(),
        effectAttached: false,
      };
      this.buckets.set(key, bucket);
    }
    if (!bucket.effectAttached) {
      bucket.effectAttached = true;
      ctx.effect(
        () => () => {
          const existing = this.buckets.get(key);
          if (!existing) return;
          existing.items.clear();
          existing.markAllReadHandlers.clear();
          this.buckets.delete(key);
          this.rebuild();
        },
        `activity:${owner.id}:${owner.revision}`,
      );
    }
    return bucket;
  }

  private getBucket(ctx: Context): PluginBucket | undefined {
    const owner = ctx.pluginOwner;
    if (!owner)
      throw new Error("Activity items must be managed by an installed plugin");
    return this.buckets.get(this.bucketKey(owner));
  }

  rebuild = () => {
    if (this.closed) return;
    const scope = this.currentScope;
    const collected: LocalActivityItem[] = [];
    if (scope) {
      for (const bucket of this.buckets.values()) {
        if (!this.isBucketActive(bucket)) continue;
        for (const stored of bucket.items.values()) {
          if (sameScope(stored.item.scope, scope)) collected.push(stored.item);
        }
      }
    }
    collected.sort(
      (a, b) => b.timestamp - a.timestamp || a.key.localeCompare(b.key),
    );
    const unreadCount = collected.reduce(
      (total, item) => total + (item.unread ? 1 : 0),
      0,
    );
    const prev = this.state;
    if (
      sameScope(prev.scope, scope) &&
      prev.unreadCount === unreadCount &&
      prev.items.length === collected.length &&
      prev.items.every((item, index) => item === collected[index])
    )
      return;
    this.state = Object.freeze({
      scope,
      items: Object.freeze(collected),
      unreadCount,
    });
    for (const listener of this.listeners) listener();
  };

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  unreadCount = (allows?: (target: OpenTarget) => boolean) => {
    let count = 0;
    for (const item of this.state.items) {
      if (!item.unread) continue;
      if (allows && item.target) {
        try {
          if (!allows(item.target)) continue;
        } catch {
          // A throwing gate is skipped, matching NotificationsService.gated.
        }
      }
      count++;
    }
    return count;
  };

  setScope(next: NavigationScope | undefined) {
    if (this.closed) return;
    const normalized = next ? normalizeScope(next) : undefined;
    if (sameScope(this.currentScope, normalized)) return;
    this.currentScope = normalized;
    // Always wipe all RAM entries on viewer or community change to prevent leaks.
    for (const bucket of this.buckets.values()) bucket.items.clear();
    this.rebuild();
  }

  upsert(ctx: Context, input: ActivityItemInput): boolean {
    if (this.closed) return false;
    const bucket = this.ensureBucket(ctx);
    if (!input || typeof input !== "object")
      throw new Error("Invalid activity item");
    const id = validateId(input.id);
    if (!VALID_KINDS.has(input.kind))
      throw new Error("Invalid activity item kind");
    if (typeof input.title !== "string")
      throw new Error("Activity item requires a string title");
    if (input.body !== undefined && typeof input.body !== "string")
      throw new Error("Activity item body must be a string");
    if (typeof input.actorName !== "string")
      throw new Error("Activity item requires an actorName");
    if (
      input.channelName !== undefined &&
      typeof input.channelName !== "string"
    )
      throw new Error("Activity item channelName must be a string");
    if (
      input.sourceLabel !== undefined &&
      typeof input.sourceLabel !== "string"
    )
      throw new Error("Activity item sourceLabel must be a string");
    if (
      input.actorKind !== undefined &&
      input.actorKind !== "human" &&
      input.actorKind !== "agent"
    )
      throw new Error("Invalid activity actorKind");
    if (typeof input.unread !== "boolean")
      throw new Error("Activity item unread must be a boolean");
    if (input.onOpen !== undefined && typeof input.onOpen !== "function")
      throw new Error("Activity item onOpen must be a function");
    if (
      input.onMarkRead !== undefined &&
      typeof input.onMarkRead !== "function"
    )
      throw new Error("Activity item onMarkRead must be a function");
    if (
      input.onMarkUnread !== undefined &&
      typeof input.onMarkUnread !== "function"
    )
      throw new Error("Activity item onMarkUnread must be a function");

    const title = shortText(input.title, MAX_TITLE_LENGTH);
    const actorName = shortText(input.actorName, MAX_ACTOR_LENGTH);
    if (!title) throw new Error("Activity item title cannot be empty");
    if (!actorName) throw new Error("Activity item actorName cannot be empty");
    const body =
      input.body !== undefined
        ? plainText(input.body, { limit: MAX_BODY_LENGTH }) || undefined
        : undefined;
    const channelName =
      input.channelName !== undefined
        ? shortText(input.channelName, MAX_CHANNEL_LENGTH) || undefined
        : undefined;
    const sourceLabel =
      input.sourceLabel !== undefined
        ? shortText(input.sourceLabel, MAX_SOURCE_LABEL_LENGTH) || undefined
        : undefined;
    const actorAvatar = sanitizeAvatarUrl(input.actorAvatar);
    const timestamp = normalizeTimestamp(input.timestamp);

    if (
      input.target === undefined &&
      input.pageId === undefined &&
      input.onOpen === undefined
    )
      throw new Error("Activity item requires target, pageId, or onOpen");

    const activeScope = this.currentScope;
    if (!activeScope) return false;
    if (input.scope !== undefined) {
      const explicitScope = normalizeScope(input.scope);
      if (!sameScope(explicitScope, activeScope)) return false;
    }

    let resolvedTarget: OpenTarget | undefined;
    if (input.target !== undefined) {
      const parsed = parseOpenTarget(input.target);
      if (parsed.kind !== "page" && parsed.kind !== "plugin")
        throw new Error(
          "Activity item target must be a plugin page or plugin target",
        );
      if (parsed.pluginId !== bucket.pluginId)
        throw new Error(
          "Activity item target must belong to the owning plugin",
        );
      if (parsed.scope !== undefined) {
        if (parsed.scope === null || !sameScope(parsed.scope, activeScope))
          return false;
        resolvedTarget = parsed;
      } else {
        resolvedTarget = parseOpenTarget({ ...parsed, scope: activeScope });
      }
      if (!this.authorized(resolvedTarget)) return false;
    } else if (input.pageId !== undefined) {
      if (typeof input.pageId !== "string" || !input.pageId)
        throw new Error("Invalid activity item pageId");
      resolvedTarget = parseOpenTarget({
        version: 1,
        kind: "page",
        pluginId: bucket.pluginId,
        pageId: input.pageId,
        scope: activeScope,
        ...(input.params !== undefined
          ? { route: { version: 1, params: input.params } }
          : {}),
      });
      if (!this.authorized(resolvedTarget)) return false;
    }

    // Evict oldest read item (else oldest item) if plugin exceeds RAM cap.
    if (!bucket.items.has(id) && bucket.items.size >= MAX_ITEMS_PER_PLUGIN) {
      let victimId: string | undefined;
      let victimItem: LocalActivityItem | undefined;
      for (const [entryId, stored] of bucket.items) {
        const candidate = stored.item;
        if (!victimItem) {
          victimId = entryId;
          victimItem = candidate;
          continue;
        }
        // Prefer evicting read items over unread items; otherwise oldest timestamp.
        if (victimItem.unread && !candidate.unread) {
          victimId = entryId;
          victimItem = candidate;
        } else if (
          victimItem.unread === candidate.unread &&
          candidate.timestamp < victimItem.timestamp
        ) {
          victimId = entryId;
          victimItem = candidate;
        }
      }
      if (victimId !== undefined) bucket.items.delete(victimId);
    }

    const item: LocalActivityItem = Object.freeze({
      key: `${bucket.pluginId}/${id}`,
      id,
      pluginId: bucket.pluginId,
      kind: input.kind,
      title,
      ...(body !== undefined ? { body } : {}),
      actorName,
      ...(actorAvatar !== undefined ? { actorAvatar } : {}),
      actorKind: input.actorKind ?? "human",
      ...(channelName !== undefined ? { channelName } : {}),
      ...(sourceLabel !== undefined ? { sourceLabel } : {}),
      timestamp,
      unread: input.unread,
      scope: activeScope,
      ...(resolvedTarget !== undefined ? { target: resolvedTarget } : {}),
      ...(input.onOpen !== undefined ? { onOpen: input.onOpen } : {}),
    });

    bucket.items.set(id, {
      item,
      onMarkRead: input.onMarkRead,
      onMarkUnread: input.onMarkUnread,
    });
    this.rebuild();
    return true;
  }

  remove(ctx: Context, id: string): boolean {
    if (this.closed) return false;
    const validId = validateId(id);
    const bucket = this.getBucket(ctx);
    if (!bucket?.items.delete(validId)) return false;
    this.rebuild();
    return true;
  }

  clear(ctx: Context, filter?: ActivityClearFilter) {
    if (this.closed) return;
    const bucket = this.getBucket(ctx);
    if (!bucket?.items.size) return;
    let changed = false;
    if (filter === undefined) {
      bucket.items.clear();
      changed = true;
    } else if (typeof filter === "function") {
      for (const [id, stored] of [...bucket.items]) {
        const view = Object.freeze({
          id: stored.item.id,
          kind: stored.item.kind,
          channelName: stored.item.channelName,
          unread: stored.item.unread,
          timestamp: stored.item.timestamp,
        });
        let matched = false;
        try {
          matched = filter(view) === true;
        } catch {
          matched = false;
        }
        if (matched) {
          bucket.items.delete(id);
          changed = true;
        }
      }
    } else {
      const targetChannel =
        filter.channelName !== undefined
          ? shortText(filter.channelName, MAX_CHANNEL_LENGTH)
          : undefined;
      for (const [id, stored] of [...bucket.items]) {
        if (filter.kind !== undefined && stored.item.kind !== filter.kind)
          continue;
        if (
          targetChannel !== undefined &&
          stored.item.channelName !== targetChannel
        )
          continue;
        if (filter.unread !== undefined && stored.item.unread !== filter.unread)
          continue;
        bucket.items.delete(id);
        changed = true;
      }
    }
    if (changed) this.rebuild();
  }

  markReadByPlugin(ctx: Context, id: string): boolean {
    if (this.closed) return false;
    const validId = validateId(id);
    const bucket = this.getBucket(ctx);
    const stored = bucket?.items.get(validId);
    if (!stored?.item.unread) return false;
    stored.item = Object.freeze({ ...stored.item, unread: false });
    this.rebuild();
    return true;
  }

  markAllReadByPlugin(ctx: Context) {
    if (this.closed) return;
    const bucket = this.getBucket(ctx);
    if (!bucket) return;
    let changed = false;
    for (const stored of bucket.items.values()) {
      if (!stored.item.unread) continue;
      stored.item = Object.freeze({ ...stored.item, unread: false });
      changed = true;
    }
    if (changed) this.rebuild();
  }

  onMarkAllRead(ctx: Context, handler: ActivityMarkAllReadHandler): () => void {
    if (typeof handler !== "function")
      throw new Error("onMarkAllRead requires a callback function");
    const bucket = this.ensureBucket(ctx);
    bucket.markAllReadHandlers.add(handler);
    const dispose = ctx.effect(() => () => {
      bucket.markAllReadHandlers.delete(handler);
    });
    return () => {
      bucket.markAllReadHandlers.delete(handler);
      dispose();
    };
  }

  private findByKey(key: string): StoredActivityItem | undefined {
    for (const bucket of this.buckets.values()) {
      if (!this.isBucketActive(bucket)) continue;
      for (const stored of bucket.items.values()) {
        if (stored.item.key === key) return stored;
      }
    }
    return undefined;
  }

  markItemRead = async (key: string) => {
    if (this.closed) return;
    const stored = this.findByKey(key);
    if (!stored) return;
    if (stored.item.unread) {
      stored.item = Object.freeze({ ...stored.item, unread: false });
      this.rebuild();
    }
    try {
      await stored.onMarkRead?.();
    } catch {
      // Plugin read callbacks cannot break host Activity state.
    }
  };

  markItemUnread = async (key: string) => {
    if (this.closed) return;
    const stored = this.findByKey(key);
    if (!stored) return;
    if (!stored.item.unread) {
      stored.item = Object.freeze({ ...stored.item, unread: true });
      this.rebuild();
    }
    try {
      await stored.onMarkUnread?.();
    } catch {
      // Plugin unread callbacks cannot break host Activity state.
    }
  };

  markAllItemsRead = async () => {
    if (this.closed || !this.currentScope) return;
    const scope = this.currentScope;
    const callbacks: Array<() => void | Promise<void>> = [];
    let changed = false;
    for (const bucket of this.buckets.values()) {
      if (!this.isBucketActive(bucket)) continue;
      const unreadCallbacks: Array<() => void | Promise<void>> = [];
      for (const stored of bucket.items.values()) {
        if (!stored.item.unread || !sameScope(stored.item.scope, scope))
          continue;
        stored.item = Object.freeze({ ...stored.item, unread: false });
        changed = true;
        if (stored.onMarkRead) unreadCallbacks.push(stored.onMarkRead);
      }
      if (bucket.markAllReadHandlers.size > 0) {
        for (const handler of bucket.markAllReadHandlers)
          callbacks.push(() => handler(scope));
      } else {
        callbacks.push(...unreadCallbacks);
      }
    }
    if (changed) this.rebuild();
    await Promise.allSettled(
      callbacks.map(async (callback) => {
        await callback();
      }),
    );
  };

  dispose() {
    this.closed = true;
    this.currentScope = undefined;
    for (const bucket of this.buckets.values()) {
      bucket.items.clear();
      bucket.markAllReadHandlers.clear();
    }
    this.buckets.clear();
    this.listeners.clear();
    this.state = Object.freeze({
      scope: undefined,
      items: Object.freeze([]),
      unreadCount: 0,
    });
  }
}

export class ActivityService extends Service implements Activity {
  readonly version = 1 as const;
  private readonly store: ActivityStore;
  private readonly hostReader: ActivityFeed;

  constructor(ctx: Context, store: ActivityStore) {
    super(ctx, "activity");
    this.store = store;
    this.hostReader = Object.freeze({
      snapshot: store.snapshot,
      subscribe: store.subscribe,
      unreadCount: store.unreadCount,
      markItemRead: store.markItemRead,
      markItemUnread: store.markItemUnread,
      markAllItemsRead: store.markAllItemsRead,
    });
    ctx.effect(() => {
      const stopStatus = ctx.pluginStatus?.subscribe(store.rebuild);
      return () => {
        stopStatus?.();
        store.dispose();
      };
    });
  }

  publish(item: ActivityItemInput): boolean {
    return this.store.upsert(this.ctx, item);
  }

  upsert(item: ActivityItemInput): boolean {
    return this.store.upsert(this.ctx, item);
  }

  remove(id: string): boolean {
    return this.store.remove(this.ctx, id);
  }

  clear(filter?: ActivityClearFilter): void {
    this.store.clear(this.ctx, filter);
  }

  markRead(id: string): boolean {
    return this.store.markReadByPlugin(this.ctx, id);
  }

  markAllRead(): void {
    this.store.markAllReadByPlugin(this.ctx);
  }

  onMarkAllRead(handler: ActivityMarkAllReadHandler): () => void {
    return this.store.onMarkAllRead(this.ctx, handler);
  }

  /** Bundled-only host feed reader; external plugins cannot inspect other plugins' items. */
  hostFeed(): ActivityFeed {
    if (this.ctx.pluginOwner && !isBundledOwner(this.ctx.pluginOwner))
      throw new Error("Activity feed is available only to bundled plugins");
    return this.hostReader;
  }
}

/** Read the bundled-only Activity feed from a Cordis `ctx.activity` handle. */
export function activityFeedOf(
  activity: Activity | undefined,
): ActivityFeed | undefined {
  if (!activity || typeof (activity as ActivityService).hostFeed !== "function")
    return undefined;
  return (activity as ActivityService).hostFeed();
}

/** Create the RAM-only Activity service and its host-scoped control surface. */
export function createActivity(
  ctx: Context,
  authorized: (target: OpenTarget) => boolean = () => true,
): ActivityHost {
  const store = new ActivityStore(ctx, authorized);
  const service = new ActivityService(ctx, store);
  return Object.freeze({
    service,
    feed: service.hostFeed(),
    setScope: (scope: NavigationScope | undefined) => store.setScope(scope),
  });
}

/** Keep RAM-only plugin Activity strictly bound to the active viewer and selected community. */
export function bindActivityScope(
  host: Pick<ActivityHost, "setScope">,
  communities: Communities,
): () => void {
  const sync = () => {
    const client = communities.snapshot();
    if (
      !client.viewer ||
      !client.selected ||
      !client.memberships.some((item) => item.id === client.selected)
    ) {
      host.setScope(undefined);
      return;
    }
    host.setScope({
      viewer: client.viewer,
      communityOrigin: communityDestination(client.selected).url,
    });
  };
  const stopCommunities = communities.subscribe(sync);
  const stopRelay = communities.relay.subscribe(sync);
  sync();
  return () => {
    stopCommunities();
    stopRelay();
    host.setScope(undefined);
  };
}
