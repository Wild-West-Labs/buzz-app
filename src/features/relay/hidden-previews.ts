import type { ChannelList, ChannelSummary } from "./contracts";

/** NIP-CL label of channels that carry people's text messages. A label can
 * only hide text here, so it needs no trust. */
const HIDDEN_PREVIEW_LABEL = "member-sms";

/** What alerts and Inbox previews say in place of a hidden message. */
export const HIDDEN_PREVIEW = "Open the channel to read this message.";

/** Whether this channel's message text must stay out of alerts, previews and
 * saved copies, and must never reach a decisions or speech provider, whoever
 * wrote it. Without the channel's signed metadata its labels are
 * unknown, so its text stays out too. */
export const hidesPreviews = (
  channel:
    | Pick<ChannelSummary, "labels" | "metadataMissing" | "metadataPending">
    | undefined,
): boolean =>
  !channel ||
  !!channel.metadataPending ||
  !!channel.metadataMissing ||
  !!channel.labels?.includes(HIDDEN_PREVIEW_LABEL);

/** Whether something typed or spoken to find a place or message may be about a
 * channel that hides previews: the list holds one, or can't yet say it
 * doesn't. Those words then stay off decisions and speech providers too. */
export const mayNameHidden = (
  list: Pick<ChannelList, "status" | "coverage" | "channels">,
): boolean =>
  list.status !== "ready" ||
  list.coverage === "partial" ||
  list.channels.some(hidesPreviews);
