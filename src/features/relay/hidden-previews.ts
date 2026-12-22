import type { ChannelSummary } from "./contracts";

/** NIP-CL label of channels that carry people's text messages. A label can
 * only hide text here, so it needs no trust. */
const HIDDEN_PREVIEW_LABEL = "member-sms";

/** What alerts and Inbox previews say in place of a hidden message. */
export const HIDDEN_PREVIEW = "Open the channel to read this message.";

/** Whether alerts and Inbox previews must leave out this channel's message
 * text, whoever wrote it. Without the channel's signed metadata its labels are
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
