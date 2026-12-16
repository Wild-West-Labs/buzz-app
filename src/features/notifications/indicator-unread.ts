import type { ActivityFeed } from "../activity/service";
import type { Communities } from "../communities/service";
import type { RelaySession } from "../relay/session";
import { communityDestination } from "../communities/destination";
import { activityCount } from "../relay/inbox";
import { observeCommunityUnread, type UnreadGates } from "./community-unread";

/** Notification gates: only conversations they allow light the indicator. */
export type IndicatorGates = UnreadGates;

/** What the Activity tab counts as unread: its badge's rule and mutes. */
function observeCommunityActivity(
  session: RelaySession,
  scope: Readonly<{ viewer: string; communityOrigin: string }>,
  publish: (count: number) => void,
  gates?: IndicatorGates,
) {
  const changed = () => {
    // While the live connection is down the count could be stale, so the Dock hides it.
    if (session.live.snapshot().status !== "connected") return publish(0);
    const preferences = session.sidebarPreferences.snapshot();
    const muted = new Set(
      preferences.cached ? undefined : preferences.data?.muted,
    );
    publish(
      activityCount(
        session.unread.inbox(),
        muted,
        gates &&
          ((channelId) =>
            gates.allows({
              version: 1,
              kind: "conversation",
              scope,
              channelId,
            })),
      ),
    );
  };
  // The live view also changes with catch-up and roster progress; only its
  // status matters here.
  let status = session.live.snapshot().status;
  const stops = [
    session.unread.subscribeInbox(changed),
    session.sidebarPreferences.subscribe(changed),
    session.live.subscribe(() => {
      const next = session.live.snapshot().status;
      if (next === status) return;
      status = next;
      changed();
    }),
    gates?.subscribe(changed) ?? (() => {}),
  ];
  changed();
  return () => {
    for (const stop of stops) stop();
  };
}

/** A host projection of the selected community's existing evidence, never a
 * new read owner: whether any row is unread, and how many conversations
 * Activity counts (plus additive local plugin Activity when supplied). */
export function bindUnreadIndicator(
  communities: Communities,
  project: (unread: boolean) => void,
  gates?: IndicatorGates,
  projectActivity?: (count: number) => void,
  localActivity?: Pick<ActivityFeed, "snapshot" | "subscribe" | "unreadCount">,
  projectLocalActivity?: (count: number) => void,
) {
  let closed = false;
  let session: RelaySession | undefined;
  let identity = "";
  let relayUnread = false;
  let relayActivity = 0;
  let localCount = 0;
  let previous: boolean | undefined;
  let previousActivity: number | undefined;
  let previousLocalActivity: number | undefined;
  let stopObserving = () => {};
  const emit = () => {
    const unread = relayUnread || localCount > 0;
    if (unread !== previous) {
      previous = unread;
      project(unread);
    }
    if (projectLocalActivity) {
      if (projectActivity && relayActivity !== previousActivity) {
        previousActivity = relayActivity;
        projectActivity(relayActivity);
      }
      if (localCount !== previousLocalActivity) {
        previousLocalActivity = localCount;
        projectLocalActivity(localCount);
      }
    } else if (projectActivity) {
      const combined = relayActivity + localCount;
      if (combined !== previousActivity) {
        previousActivity = combined;
        projectActivity(combined);
      }
    }
  };
  const readLocalCount = () => {
    if (closed || !localActivity) return 0;
    const client = communities.snapshot();
    if (
      !client.viewer ||
      !client.selected ||
      !client.memberships.some((item) => item.id === client.selected)
    )
      return 0;
    const scope = localActivity.snapshot().scope;
    const origin = communityDestination(client.selected).url;
    if (
      !scope ||
      scope.viewer !== client.viewer.toLowerCase() ||
      scope.communityOrigin !== origin
    )
      return 0;
    return localActivity.unreadCount(
      gates ? (target) => gates.allows(target) : undefined,
    );
  };
  const syncLocal = () => {
    if (closed) return;
    localCount = readLocalCount();
    emit();
  };
  const update = () => {
    if (closed) return;
    const client = communities.snapshot();
    const relay = communities.relay.snapshot();
    const next = `${client.viewer ?? ""}:${client.selected ?? ""}`;
    const owned =
      relay.status === "ready" &&
      client.viewer &&
      relay.viewer === client.viewer &&
      client.memberships.some((item) => item.id === client.selected)
        ? relay.session
        : undefined;
    localCount = readLocalCount();
    if (session === owned && identity === next) {
      emit();
      return;
    }
    stopObserving();
    stopObserving = () => {};
    session = owned;
    identity = next;
    relayUnread = false;
    relayActivity = 0;
    emit();
    if (!owned) return;
    const viewer = client.viewer as string;
    const communityOrigin = communityDestination(client.selected as string).url;
    const stops = [
      observeCommunityUnread(
        owned,
        viewer,
        communityOrigin,
        (state) => {
          relayUnread = !!state?.unread;
          emit();
        },
        gates,
      ),
      projectActivity
        ? observeCommunityActivity(
            owned,
            { viewer, communityOrigin },
            (count) => {
              relayActivity = count;
              emit();
            },
            gates,
          )
        : () => {},
    ];
    stopObserving = () => {
      for (const stop of stops) stop();
    };
  };
  const stop = communities.subscribe(update);
  const stopRelay = communities.relay.subscribe(update);
  const stopLocal = localActivity?.subscribe(syncLocal) ?? (() => {});
  const stopLocalGates =
    localActivity && gates ? gates.subscribe(syncLocal) : () => {};
  update();
  return () => {
    if (closed) return;
    closed = true;
    stop();
    stopRelay();
    stopLocal();
    stopLocalGates();
    stopObserving();
    session = undefined;
    relayUnread = false;
    relayActivity = 0;
    localCount = 0;
    emit();
  };
}
