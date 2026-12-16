import { useSyncExternalStore } from "react";
import type { ActivityFeed } from "../../features/activity/service";
import { useRelayConnection } from "../../features/relay/react";
import type { RelayData } from "../../features/relay/service";
import { CountBadge } from "../../shared/design-system/ui/CountBadge";
import { activityCount } from "../../features/relay/inbox";
import { useLocalActivity } from "./local-activity";
import { useActivityMutes } from "./useActivityMutes";

/** Sidebar count of unread Activity items (native conversations + local plugin activity). */
export function InboxBadge({
  relay,
  activity,
}: {
  relay: RelayData;
  activity?: ActivityFeed | undefined;
}) {
  const connection = useRelayConnection(relay);
  const { unread } = connection.session;
  const muted = useActivityMutes(connection.session);
  const inbox = useSyncExternalStore(
    unread.subscribeInbox,
    unread.inbox,
    unread.inbox,
  );
  const local = useLocalActivity(activity);
  const relayCount =
    connection.status === "ready" ? activityCount(inbox, muted) : 0;
  const localCount =
    connection.status === "ready" &&
    local.scope &&
    connection.scope === `${local.scope.communityOrigin}:${local.scope.viewer}`
      ? local.unreadCount
      : 0;
  const count = relayCount + localCount;
  return <CountBadge count={count} label={`${count} unread`} />;
}
