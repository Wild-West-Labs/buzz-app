import { createContext, useContext, useMemo, type ReactNode } from "react";
import {
  type ComposerHandle,
  ComposerScopeProvider,
  useComposerScope,
} from "../messages/composer-overlay";
import type { ThreadPanelProps } from "../messages/ThreadPanel";
import { messageViewKey } from "../messages/view-key";
import { useListedChannel } from "../relay/listed-channel";
import {
  ConversationChannel,
  ConversationThread,
  useConversation,
} from "./Conversation";
import type {
  ConversationHostServices,
  ConversationInteractions,
} from "./ConversationHost";

/** The host owns conversation behavior; the page owns its subject and placement. */
export type EmbeddedThreadProps = Pick<
  ThreadPanelProps,
  "session" | "scope" | "channelId" | "channelName" | "messageId"
>;
/** One channel's host behavior for a page's own rows and composer, without a visit. */
export type EmbeddedConversationProps = Pick<
  ThreadPanelProps,
  "session" | "scope" | "channelId"
> & {
  channelName?: string | undefined;
  /** The thread a card shows; panels opened from it stay in that thread. */
  threadId?: string | undefined;
  children(interactions: ConversationInteractions): ReactNode;
};
type Hosted = {
  host: ConversationHostServices;
  extensions: NonNullable<ThreadPanelProps["extensions"]>;
};

/** Channel visits and recovery span threads; overlays belong to one thread. */
export function EmbeddedThread({
  messageId,
  ...props
}: EmbeddedThreadProps & Hosted) {
  return (
    <HostedChannel {...props} threadId={messageId}>
      <ConversationThread messageId={messageId} />
    </HostedChannel>
  );
}

/** Rows and composer act as in Channels; nothing marks the channel read or follows it. */
export function EmbeddedConversation({
  children,
  ...props
}: EmbeddedConversationProps & Hosted) {
  return (
    <HostedChannel {...props} active={false}>
      <Interactions>{children}</Interactions>
    </HostedChannel>
  );
}

// Only ui.Conversation offers its dock to a plugin's ui.Composer. A host
// channel or a thread nested between them owns its own dock.
const EmbeddedComposerHandle = createContext<ComposerHandle | undefined>(
  undefined,
);

export function PluginComposerScope({ children }: { children: ReactNode }) {
  const view = useComposerScope();
  const embeddedHandle = useContext(EmbeddedComposerHandle);
  if (!view || view.handle === embeddedHandle) return children;
  return (
    <ComposerScopeProvider local shown={view.shown}>
      {children}
    </ComposerScopeProvider>
  );
}

function Interactions({
  children,
}: Pick<EmbeddedConversationProps, "children">) {
  const { onOpenLink, canOpenLink, onOpenMediaReview } = useConversation();
  const handle = useComposerScope()?.handle;
  return (
    <EmbeddedComposerHandle.Provider value={handle}>
      {children({ onOpenLink, canOpenLink, onOpenMediaReview })}
    </EmbeddedComposerHandle.Provider>
  );
}

function HostedChannel({
  session,
  scope,
  channelId,
  channelName,
  threadId,
  active,
  host,
  extensions,
  children,
}: Omit<EmbeddedConversationProps, "children"> &
  Hosted & { active?: false; children: ReactNode }) {
  // Every message replaces the channel list; select only the facts shown so
  // traffic elsewhere leaves the hosted conversation alone.
  const name = useListedChannel(
    session.channels,
    channelId,
    (item) => channelName ?? item?.name ?? "",
  );
  const channelType = useListedChannel(
    session.channels,
    channelId,
    (item) => item?.channelType,
  );
  const creator = useListedChannel(
    session.channels,
    channelId,
    (item) => item?.creator,
  );
  const channel = useMemo(
    () => ({ id: channelId, name, channelType, creator }),
    [channelId, name, channelType, creator],
  );
  return (
    <ConversationChannel
      key={messageViewKey(session, scope, channelId)}
      session={session}
      scope={scope}
      extensions={extensions}
      host={host}
      threadId={threadId}
      active={active}
      channel={channel}
    >
      {children}
    </ConversationChannel>
  );
}
