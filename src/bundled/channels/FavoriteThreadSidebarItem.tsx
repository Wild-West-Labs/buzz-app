import { memo, useContext, useMemo, useSyncExternalStore } from "react";
import { channelText } from "../../features/channels/channel-icon";
import type { Navigation } from "../../features/navigation/controller";
import type { OpenTarget } from "../../features/navigation/targets";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useFavoriteThreadTitle } from "../../features/relay/favorite-threads";
import { splitPartition } from "../../features/relay/partition";
import type { RelaySession } from "../../features/relay/session";
import type { StarredThread } from "../../features/relay/sidebar-preferences";
import { writeClipboardText } from "../../shared/clipboard";
import {
  DotsThreeIcon,
  LinkIcon,
  StarOffIcon,
  ThreadIcon,
} from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import {
  MenuIcon,
  MenuItem,
  MenuTrigger,
  type MenuHandle,
} from "../../shared/design-system/ui/Menu";
import { NavigationItem } from "../../shared/design-system/ui/NavigationItem";
import { useToastNotification } from "../../shared/design-system/ui/Toast";
import { Tooltip } from "../../shared/design-system/ui/Tooltip";
import styles from "./Channels.module.css";
import rowStyles from "./ChannelSidebarRow.module.css";
import { FadingLabel } from "./FadingLabel";
import { SidebarCardDisplayContext } from "./SidebarCardDisplay";
import {
  ThreadUnreadBadge,
  ThreadUnreadCount,
  useThreadUnreadState,
} from "./UnreadBadge";

function openThreadFor(
  target: OpenTarget,
  scope: string,
): { channelId: string; rootId: string } | undefined {
  if (target.kind !== "conversation") return undefined;
  const parts = splitPartition(scope);
  if (
    !parts ||
    target.scope.viewer !== parts.viewer ||
    target.scope.communityOrigin !== parts.communityOrigin
  )
    return undefined;
  if (target.inline) {
    return {
      channelId: target.inlineChannel ?? target.channelId,
      rootId: target.inline,
    };
  }
  if (target.threadRootId) {
    return { channelId: target.channelId, rootId: target.threadRootId };
  }
  return undefined;
}

/** Shared context and actions menu items for a favorited thread sidebar row. */
export function FavoriteThreadMenuItems({
  channelId,
  rootEventId,
  writable,
  onRemove,
}: {
  channelId: string;
  rootEventId: string;
  writable: boolean;
  onRemove: () => void;
}) {
  const notify = useToastNotification();
  const params = new URLSearchParams({
    channel: channelId,
    id: rootEventId,
    thread: rootEventId,
  });
  const link = `buzz://message?${params}`;
  return (
    <>
      <MenuItem
        onClick={() =>
          writeClipboardText(link).then(
            () => notify("Link copied.", "success"),
            () => notify("Couldn’t copy the link.", "error"),
          )
        }
      >
        <MenuIcon>
          <LinkIcon size={14} />
        </MenuIcon>
        Copy link
      </MenuItem>
      <MenuItem disabled={!writable} onClick={onRemove}>
        <MenuIcon>
          <StarOffIcon size={14} />
        </MenuIcon>
        Remove from Favorites
      </MenuItem>
    </>
  );
}

export const FavoriteThreadSidebarItem = memo(
  function FavoriteThreadSidebarItem({
    session,
    scope,
    navigator,
    entry,
    channel,
    nested = false,
    onOpenThread,
    actionsMenuHandle,
    actionsMenuOpen = false,
    menuOpen = false,
    onOpenMenu,
  }: {
    session: RelaySession;
    scope: string;
    navigator: Navigation;
    entry: StarredThread;
    channel: ChannelSummary;
    /** Rendered directly beneath its favorited parent channel in list view. */
    nested?: boolean | undefined;
    onOpenThread: (channelId: string, rootEventId: string) => void;
    actionsMenuHandle?: MenuHandle | undefined;
    actionsMenuOpen?: boolean;
    menuOpen?: boolean;
    onOpenMenu: (
      entry: StarredThread,
      title: string,
      anchor?: HTMLElement,
    ) => void;
  }) {
    const titleState = useFavoriteThreadTitle(
      session,
      entry.channelId,
      entry.rootEventId,
    );
    const title =
      titleState.status === "ready"
        ? titleState.title
        : titleState.status === "unavailable"
          ? "Unavailable thread"
          : "Thread";
    const parentLabel = channelText(channel);
    const openKey = useSyncExternalStore(
      navigator.subscribe,
      () => {
        const active = openThreadFor(navigator.snapshot().entry.target, scope);
        return active ? `${active.channelId}\0${active.rootId}` : "";
      },
      () => "",
    );
    const selected = openKey === `${entry.channelId}\0${entry.rootEventId}`;
    const tiled = useContext(SidebarCardDisplayContext) === "icons";
    const dm = channel.channelType === "dm";
    const { ordinary, unread, needs } = useThreadUnreadState(
      session,
      entry.channelId,
      entry.rootEventId,
      dm,
    );
    const hasIndicator = unread || needs.waiting;
    const menuLabel = `More actions for ${title}`;
    const accessibleLabel = `${title}, ${parentLabel}`;

    const menuAction = useMemo(
      () =>
        actionsMenuHandle && (
          <MenuTrigger
            handle={actionsMenuHandle}
            render={(props) => (
              <IconButton
                {...props}
                variant="bare"
                size="compact"
                aria-label={menuLabel}
                data-channel-row-action=""
                data-row-action-thread-channel={entry.channelId}
                data-row-action-thread-root={entry.rootEventId}
                data-row-action-thread-title={title}
                data-row-action-section="starred"
                icon={<DotsThreeIcon size={15} strokeWidth={2.5} />}
              />
            )}
          />
        ),
      [actionsMenuHandle, entry.channelId, entry.rootEventId, menuLabel, title],
    );

    const contextWrap = (content: React.ReactNode) => (
      // biome-ignore lint/a11y/noStaticElementInteractions: Delegates context-menu keys for the nested row button to the shared sidebar ContextMenuRoot.
      <div
        className={styles.rowContext}
        data-favorite-thread-channel={entry.channelId}
        data-favorite-thread-root={entry.rootEventId}
        data-favorite-thread-title={title}
        data-channel-row-section="starred"
        data-context-menu-present={menuOpen || undefined}
        onKeyDown={(event) => {
          if (
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10")
          ) {
            event.preventDefault();
            onOpenMenu(entry, title, event.currentTarget);
          }
        }}
      >
        {content}
      </div>
    );

    if (tiled) {
      return (
        <div
          className={rowStyles.tileRow}
          data-channel-sidebar-row=""
          data-favorite-thread-row=""
          data-ordinary={ordinary || undefined}
          data-selected={selected || undefined}
        >
          <Tooltip content={`${title} · ${parentLabel}`} hint="dock">
            <span className={rowStyles.tileTarget}>
              {contextWrap(
                <NavigationItem
                  type="button"
                  variant="avatar"
                  selected={selected}
                  aria-current={selected ? "page" : undefined}
                  aria-label={accessibleLabel}
                  data-favorite-thread-id={entry.rootEventId}
                  data-favorite-thread-parent={entry.channelId}
                  onClick={() =>
                    onOpenThread(entry.channelId, entry.rootEventId)
                  }
                  icon={
                    <span className={rowStyles.tile} aria-hidden="true">
                      <Avatar
                        alt=""
                        fallback={title}
                        fallbackContent={<ThreadIcon size={20} />}
                        fallbackSurface="accent"
                        size="fill"
                      />
                    </span>
                  }
                  label={title}
                  trailing={
                    hasIndicator && (
                      <span className={rowStyles.tileBadge}>
                        <ThreadUnreadCount
                          session={session}
                          channelId={entry.channelId}
                          rootEventId={entry.rootEventId}
                          dm={dm}
                        />
                      </span>
                    )
                  }
                />,
              )}
            </span>
          </Tooltip>
        </div>
      );
    }

    return (
      <div
        className={rowStyles.row}
        data-channel-sidebar-row=""
        data-favorite-thread-row=""
        data-favorite-thread-nested={nested ? "" : undefined}
        data-ordinary={ordinary || undefined}
        data-selected={selected || undefined}
        data-row-action="channel"
        data-action-menu-open={actionsMenuOpen || undefined}
      >
        <div className={rowStyles.select}>
          {contextWrap(
            <NavigationItem
              type="button"
              multiline={!nested}
              selected={selected}
              aria-current={selected ? "page" : undefined}
              aria-label={accessibleLabel}
              data-favorite-thread-id={entry.rootEventId}
              data-favorite-thread-parent={entry.channelId}
              onClick={() => onOpenThread(entry.channelId, entry.rootEventId)}
              icon={
                <span className={rowStyles.iconSpace} data-channel-row-icon="">
                  <ThreadIcon size={16} aria-hidden="true" />
                </span>
              }
              label={
                nested ? (
                  <FadingLabel className={rowStyles.label}>{title}</FadingLabel>
                ) : (
                  <span className={rowStyles.threadLabel}>
                    <FadingLabel className={rowStyles.label}>
                      {title}
                    </FadingLabel>
                    <span className={`${rowStyles.threadParent} text-caption`}>
                      {parentLabel}
                    </span>
                  </span>
                )
              }
              trailing={
                hasIndicator && (
                  <span className={rowStyles.badges}>
                    <ThreadUnreadBadge
                      session={session}
                      channelId={entry.channelId}
                      rootEventId={entry.rootEventId}
                      dm={dm}
                    />
                  </span>
                )
              }
            />,
          )}
        </div>
        {menuAction}
      </div>
    );
  },
);
