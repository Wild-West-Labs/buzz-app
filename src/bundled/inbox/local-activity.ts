import { useSyncExternalStore } from "react";
import type {
  ActivityFeed,
  ActivitySnapshot,
  LocalActivityItem,
} from "../../features/activity/service";
import type { Navigation } from "../../features/navigation/controller";
import type { NavigationScope } from "../../features/navigation/targets";
import type { ActivityFilter, SenderFilter } from "./InboxFilters";

const EMPTY_SNAPSHOT: ActivitySnapshot = Object.freeze({
  scope: undefined,
  items: Object.freeze([]),
  unreadCount: 0,
});
const EMPTY_GET = () => EMPTY_SNAPSHOT;
const NO_SUBSCRIBE = () => () => {};

/** Subscribe to RAM-only local plugin Activity items; safe when absent. */
export function useLocalActivity(
  activity: ActivityFeed | undefined,
): ActivitySnapshot {
  return useSyncExternalStore(
    activity?.subscribe ?? NO_SUBSCRIBE,
    activity?.snapshot ?? EMPTY_GET,
    activity?.snapshot ?? EMPTY_GET,
  );
}

/** Return only local plugin Activity items matching the active viewer + community scope. */
export function scopedLocalActivity(
  snapshot: ActivitySnapshot,
  scope: NavigationScope,
): readonly LocalActivityItem[] {
  if (
    !snapshot.scope ||
    snapshot.scope.viewer !== scope.viewer.toLowerCase() ||
    snapshot.scope.communityOrigin !== scope.communityOrigin
  )
    return [];
  return snapshot.items;
}

/** Check whether a local plugin Activity item matches the current Activity filters. */
export function matchesLocalActivityFilter(
  item: LocalActivityItem,
  activity: ActivityFilter,
  sender: SenderFilter,
  unreadOnly: boolean,
): boolean {
  if (unreadOnly && !item.unread) return false;
  if (sender === "humans" && item.actorKind !== "human") return false;
  if (sender === "agents" && item.actorKind !== "agent") return false;
  switch (activity) {
    case "all":
      return true;
    case "threads":
      return item.kind === "reply";
    case "mentions":
      return item.kind === "mention";
    case "reactions":
      return item.kind === "reaction";
    case "dms":
      return false;
  }
}

/** Display context shown beside the actor name on a local plugin Activity row. */
export function localActivityContext(item: LocalActivityItem): string {
  const parts = [item.channelName, item.sourceLabel].filter(Boolean);
  return parts.length ? parts.join(" · ") : "Activity";
}

/** Display preview line shown beneath the actor name on a local plugin Activity row. */
export function localActivityPreview(item: LocalActivityItem): string {
  if (item.kind === "reaction")
    return item.body ? `${item.title} · ${item.body}` : item.title;
  return item.body ?? item.title;
}

/** Open a local plugin Activity item and notify the owning plugin that it was read. */
export function openLocalActivityItem(
  item: LocalActivityItem,
  navigator: Navigation,
  activity: ActivityFeed | undefined,
) {
  if (item.target) void navigator.open(item.target);
  if (item.onOpen) {
    void Promise.resolve()
      .then(() => item.onOpen?.())
      .catch(() => {});
  }
  if (item.unread && activity) void activity.markItemRead(item.key);
}
