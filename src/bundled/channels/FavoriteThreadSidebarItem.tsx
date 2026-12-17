import {
  memo,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { channelText } from "../../features/channels/channel-icon";
import type { Navigation } from "../../features/navigation/controller";
import type { ChannelSummary } from "../../features/relay/contracts";
import { useFavoriteThreadTitle } from "../../features/relay/favorite-threads";
import type { RelaySession } from "../../features/relay/session";
import type { StarredThread } from "../../features/relay/sidebar-preferences";
import { readFavoriteThreadCustomName } from "../../features/relay/thread-tab-names";
import { writeClipboardText } from "../../shared/clipboard";
import {
  DotsThreeIcon,
  LinkIcon,
  PencilSimpleIcon,
  StarOffIcon,
  ThreadIcon,
  XIcon,
} from "../../shared/design-system/icons";
import { Avatar } from "../../shared/design-system/ui/Avatar";
import { Button } from "../../shared/design-system/ui/Button";
import { Dialog } from "../../shared/design-system/ui/Dialog";
import { Field } from "../../shared/design-system/ui/Field";
import { IconButton } from "../../shared/design-system/ui/IconButton";
import { Input } from "../../shared/design-system/ui/Input";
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
import { renameSessionThread, useActiveThread } from "./useChannelTabState";

/** Shared context and actions menu items for a favorited thread sidebar row. */
export function FavoriteThreadMenuItems({
  channelId,
  rootEventId,
  writable,
  onRename,
  onRemove,
}: {
  channelId: string;
  rootEventId: string;
  writable: boolean;
  onRename?: (() => void) | undefined;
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
      {onRename && (
        <MenuItem onClick={onRename}>
          <MenuIcon>
            <PencilSimpleIcon size={14} />
          </MenuIcon>
          Rename
        </MenuItem>
      )}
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

function FavoriteThreadInlineRename({
  session,
  entry,
  initialValue,
  displayTitle,
  nested,
  onFinish,
}: {
  session: RelaySession;
  entry: StarredThread;
  initialValue: string;
  displayTitle: string;
  nested: boolean;
  onFinish: (focus: boolean) => void;
}) {
  const [draft, setDraft] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  const initialRef = useRef(initialValue.trim());

  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const finish = (save: boolean, focus: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) {
      const trimmed = draft.trim();
      if (trimmed !== initialRef.current) {
        renameSessionThread(
          session,
          entry.channelId,
          entry.rootEventId,
          trimmed,
        );
      }
    }
    onFinish(focus);
  };

  return (
    <div
      className={rowStyles.row}
      data-channel-sidebar-row=""
      data-favorite-thread-row=""
      data-favorite-thread-nested={nested ? "" : undefined}
    >
      <form
        className={rowStyles.threadRenameForm}
        aria-label={`Rename ${displayTitle}`}
        onSubmit={(event) => {
          event.preventDefault();
          finish(true, true);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            finish(true, false);
          }
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return;
          if (event.key === "Escape") {
            event.preventDefault();
            finish(false, true);
          }
        }}
        onContextMenu={(event) => {
          event.nativeEvent.stopPropagation();
        }}
      >
        <span className={rowStyles.iconSpace} aria-hidden="true">
          <ThreadIcon size={16} />
        </span>
        <div className={rowStyles.threadRenameField}>
          <Field label="Thread name" labelVisibility="hidden">
            <Input
              ref={inputRef}
              controlSize="sm"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === "Enter" &&
                  (event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229)
                ) {
                  event.preventDefault();
                }
              }}
            />
          </Field>
        </div>
        <IconButton
          type="button"
          variant="bare"
          size="compact"
          aria-label="Cancel rename"
          icon={<XIcon size={14} />}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => finish(false, true)}
        />
      </form>
    </div>
  );
}

function FavoriteThreadRenameDialog({
  session,
  entry,
  initialValue,
  onFinish,
}: {
  session: RelaySession;
  entry: StarredThread;
  initialValue: string;
  onFinish: (focus: boolean) => void;
}) {
  const [draft, setDraft] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);
  const initialRef = useRef(initialValue.trim());

  useLayoutEffect(() => {
    inputRef.current?.select();
  }, []);

  const save = () => {
    const trimmed = draft.trim();
    if (trimmed !== initialRef.current) {
      renameSessionThread(session, entry.channelId, entry.rootEventId, trimmed);
    }
    onFinish(true);
  };

  return (
    <Dialog
      open
      size="compact"
      title="Rename thread"
      description="Leave blank to restore the thread’s original title."
      initialFocus={inputRef}
      onOpenChange={(open) => {
        if (!open) onFinish(true);
      }}
      actions={
        <>
          <Button type="button" variant="subtle" onClick={() => onFinish(true)}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="prominent"
            form="favorite-thread-rename-form"
          >
            Save
          </Button>
        </>
      }
    >
      <form
        id="favorite-thread-rename-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <Field label="Thread name">
          <Input
            ref={inputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
        </Field>
      </form>
    </Dialog>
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
    selected: selectedOverride,
    renaming = false,
    onFinishRename,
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
    /** Authoritative active-thread selection computed by the sidebar inventory. */
    selected?: boolean | undefined;
    /** Inline (or dialog in icon-only mode) rename active for this row. */
    renaming?: boolean | undefined;
    onFinishRename?: ((focus: boolean) => void) | undefined;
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
    const activeThread = useActiveThread(session, navigator, scope);
    const selected =
      selectedOverride ??
      (!!activeThread &&
        activeThread.channelId === entry.channelId &&
        activeThread.rootId === entry.rootEventId);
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

    const initialRenameValue =
      readFavoriteThreadCustomName(
        session,
        entry.channelId,
        entry.rootEventId,
      ) ?? (titleState.status === "ready" ? titleState.title : "");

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

    if (renaming && !tiled && onFinishRename) {
      return (
        <FavoriteThreadInlineRename
          session={session}
          entry={entry}
          initialValue={initialRenameValue}
          displayTitle={title}
          nested={nested}
          onFinish={onFinishRename}
        />
      );
    }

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
          {renaming && onFinishRename && (
            <FavoriteThreadRenameDialog
              session={session}
              entry={entry}
              initialValue={initialRenameValue}
              onFinish={onFinishRename}
            />
          )}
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
