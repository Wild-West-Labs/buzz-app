import { afterEach, describe, expect, it, vi } from "vitest";
import { addressedTo } from "../agents/attention";
import { messageEditText, validateMessageEdit } from "../messages/message-edit";
import { messageNotificationText } from "../notifications/content";
import { cleanups, setup } from "../notifications/messages-testing";
import {
  ACTION_STATUS_MARKER,
  extractActionStatus,
  formatActionStatusPlainText,
  type ActionStatusRow,
} from "./action-status";
import { foldMessages } from "./fold";
import { forwardBody, forwardTag, snapshotMessage } from "./forwarded-message";
import { shareMessageRows } from "./row-identity";
import { flush, keypair, message, metadata, roster, signed } from "./testing";

const relay = keypair();
const sender = keypair();
const maya = keypair();
const noah = keypair();
const riley = keypair();
const sora = keypair();
const channel = "11111111-1111-4111-8111-111111111111";
const actionId = "e70cae86-0ec5-40c1-a078-cc4da5126931";
const secondActionId = "e70cae86-0ec5-40c1-a078-cc4da5126932";

const dot = { green: "🟢", yellow: "🟡", red: "🔴" } as const;

function escapeMarkdownFallback(value: string): string {
  return value.replace(
    /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
}

function encodeBase64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

function buildStatusFooter(
  body: string,
  rows: readonly Record<string, unknown>[],
  options: { marker?: string; encoded?: string; fallback?: string } = {},
): string {
  const marker = options.marker ?? ACTION_STATUS_MARKER;
  const encoded = options.encoded ?? encodeBase64Url(JSON.stringify(rows));
  const fallback =
    options.fallback ??
    rows
      .map((row) => {
        const color = row.color as keyof typeof dot;
        const label = `- ${dot[color] ?? "⚪"} **${escapeMarkdownFallback(String(row.ownerName ?? ""))}**`;
        if (typeof row.requestedAction !== "string") return label;
        const status = row.operation === "complete" ? "Completed: " : "";
        return `${label} — ${status}${escapeMarkdownFallback(row.requestedAction)}`;
      })
      .join("\n");
  return [
    body.trimEnd(),
    `<!-- ${marker} ${encoded} -->`,
    fallback,
    `<!-- /${marker} -->`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

const mayaGreen: ActionStatusRow = {
  ownerPubkey: maya.pubkey,
  ownerName: "Maya",
  color: "green",
};

const noahRed: ActionStatusRow = {
  ownerPubkey: noah.pubkey,
  ownerName: "Noah",
  color: "red",
  actionId,
  revision: 1,
  operation: "assign",
  requestedAction: "Verify the rollout plan before the release.",
};

const rileyYellow: ActionStatusRow = {
  ownerPubkey: riley.pubkey,
  ownerName: "Riley",
  color: "yellow",
  actionId: secondActionId,
  revision: 1,
  operation: "assign",
  requestedAction: "Pick a screenshot if you have a preference.",
};

describe("action status footer parsing and folding", () => {
  it("extracts a valid v1 footer, strips only the fallback, and preserves signed sourceContent", () => {
    const content = buildStatusFooter(
      "The rollout plan is ready for a final check.",
      [mayaGreen, noahRed],
    );
    const event = message(sender, channel, content, 100, [["p", noah.pubkey]]);
    const [row] = foldMessages(channel, relay.pubkey, [event]);

    expect(row?.content).toBe("The rollout plan is ready for a final check.");
    expect(row?.sourceContent).toBe(content);
    expect(row?.actionStatuses).toEqual([mayaGreen, noahRed]);
    expect(row?.mentions).toEqual([noah.pubkey]);
  });

  it("supports status-only messages, yellow optional rows, completed rows, and up to 8 rows", () => {
    const completed: ActionStatusRow = {
      ...noahRed,
      color: "green",
      operation: "complete",
      revision: 2,
    };
    const statusOnly = buildStatusFooter("", [rileyYellow, completed]);
    const extracted = extractActionStatus(statusOnly);
    expect(extracted?.content).toBe("");
    expect(extracted?.rows).toEqual([rileyYellow, completed]);

    const eightRows: ActionStatusRow[] = Array.from({ length: 8 }, (_, i) => ({
      ownerPubkey: keypair().pubkey,
      ownerName: `Owner ${i + 1}`,
      color: "green",
    }));
    expect(
      extractActionStatus(buildStatusFooter("Summary", eightRows))?.rows,
    ).toHaveLength(8);
  });

  it("falls back to ordinary Markdown for malformed, nested, trailing, or unsupported footers", () => {
    const validPayload = encodeBase64Url(JSON.stringify([mayaGreen]));
    const paddedBase64 = `${validPayload}=`;
    const nonCanonicalBase64 = `${validPayload.slice(0, -1)}B`;
    const nineRows = Array.from({ length: 9 }, (_, i) => ({
      ownerPubkey: keypair().pubkey,
      ownerName: `Owner ${i + 1}`,
      color: "green",
    }));
    const oversized = encodeBase64Url(
      JSON.stringify([
        {
          ...noahRed,
          requestedAction: "a".repeat(25_000),
        },
      ]),
    );

    const invalidCases = [
      // Missing closing delimiter
      `Body\n\n<!-- ${ACTION_STATUS_MARKER} ${validPayload} -->\n\n- 🟢 **Maya**`,
      // Missing opening delimiter
      `Body\n\n- 🟢 **Maya**\n\n<!-- /${ACTION_STATUS_MARKER} -->`,
      // Unsupported version
      buildStatusFooter("Body", [mayaGreen], {
        marker: "buzz:action-status:v2",
      }),
      // Inside fenced code block
      `\`\`\`\n${buildStatusFooter("Body", [mayaGreen])}\n\`\`\``,
      // Inside blockquote
      buildStatusFooter("Body", [mayaGreen])
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n"),
      // Trailing text after closing delimiter
      `${buildStatusFooter("Body", [mayaGreen])}\n\nTrailing paragraph`,
      // Duplicate opening delimiters
      `<!-- ${ACTION_STATUS_MARKER} ${validPayload} -->\n\n${buildStatusFooter("Body", [mayaGreen])}`,
      // Padded or non-canonical base64url
      buildStatusFooter("Body", [mayaGreen], { encoded: paddedBase64 }),
      buildStatusFooter("Body", [mayaGreen], { encoded: nonCanonicalBase64 }),
      // Invalid UTF-8 bytes in base64url (0xff 0xfe)
      buildStatusFooter("Body", [mayaGreen], {
        encoded: Buffer.from([0xff, 0xfe]).toString("base64url"),
      }),
      // Oversized payload
      buildStatusFooter("Body", [mayaGreen], { encoded: oversized }),
      // Non-array, empty, or > 8 rows
      buildStatusFooter("Body", [mayaGreen], {
        encoded: encodeBase64Url(JSON.stringify({ rows: [mayaGreen] })),
      }),
      buildStatusFooter("Body", [mayaGreen], {
        encoded: encodeBase64Url(JSON.stringify([])),
      }),
      buildStatusFooter("Body", nineRows),
      // Invalid row fields & bounds
      buildStatusFooter("Body", [{ ...mayaGreen, ownerName: "You" }]),
      buildStatusFooter("Body", [{ ...mayaGreen, ownerName: "@you" }]),
      buildStatusFooter("Body", [{ ...mayaGreen, ownerName: "a".repeat(81) }]),
      buildStatusFooter("Body", [{ ...mayaGreen, ownerName: "Maya\nLine" }]),
      buildStatusFooter("Body", [
        { ...mayaGreen, ownerPubkey: maya.pubkey.toUpperCase() },
      ]),
      buildStatusFooter("Body", [{ ...mayaGreen, extra: true }]),
      buildStatusFooter("Body", [
        { ownerPubkey: noah.pubkey, ownerName: "Noah", color: "red" },
      ]),
      buildStatusFooter("Body", [{ ...noahRed, color: "green" }]),
      buildStatusFooter("Body", [
        { ...noahRed, operation: "complete", color: "red" },
      ]),
      buildStatusFooter("Body", [{ ...noahRed, revision: 0 }]),
      buildStatusFooter("Body", [{ ...noahRed, revision: 1.5 }]),
      buildStatusFooter("Body", [{ ...noahRed, actionId: "not-a-uuid" }]),
      buildStatusFooter("Body", [
        { ...noahRed, requestedAction: "x".repeat(501) },
      ]),
      // Duplicate actionId within a single message
      buildStatusFooter("Body", [
        noahRed,
        { ...noahRed, ownerPubkey: riley.pubkey, ownerName: "Riley" },
      ]),
      // Non-list fallback prose smuggled between delimiters
      buildStatusFooter("Body", [mayaGreen], {
        fallback: "Hidden prose paragraph",
      }),
      // Mismatched fallback bullet count
      buildStatusFooter("Body", [mayaGreen, noahRed], {
        fallback: "- 🟢 **Maya**",
      }),
    ];

    for (const raw of invalidCases) {
      expect(extractActionStatus(raw)).toBeUndefined();
      const [row] = foldMessages(channel, relay.pubkey, [
        message(sender, channel, raw, 101),
      ]);
      expect(row?.actionStatuses).toBeUndefined();
      expect(row?.content).toBe(raw);
      expect(row?.sourceContent).toBeUndefined();
    }
  });

  it("keeps attachment projection, seams, and sourceContent intact alongside a valid footer", () => {
    const fileUrl = "https://files.example.com/plan.pdf";
    const body = `Review [rollout plan](${fileUrl}) before shipping.`;
    const content = buildStatusFooter(body, [mayaGreen, noahRed]);
    const event = message(sender, channel, content, 120, [
      ["p", noah.pubkey],
      ["imeta", `url ${fileUrl}`, "m application/pdf"],
    ]);
    const [row] = foldMessages(channel, relay.pubkey, [event]);

    expect(row?.content).toBe("Review  before shipping.");
    expect(row?.sourceContent).toBe(content);
    expect(row?.attachmentSeams).toEqual([7]);
    expect(row?.attachments).toEqual([
      {
        url: fileUrl,
        kind: "file",
        mime: "application/pdf",
        name: "rollout plan",
      },
    ]);
    expect(row?.actionStatuses).toEqual([mayaGreen, noahRed]);
  });

  it("preserves signed sourceContent on edit and updates or clears statuses cleanly", () => {
    const originalContent = buildStatusFooter("Initial update.", [
      mayaGreen,
      noahRed,
    ]);
    const original = message(sender, channel, originalContent, 200, [
      ["p", noah.pubkey],
    ]);
    const [initialRow] = foldMessages(channel, relay.pubkey, [original]);
    if (!initialRow) throw new Error("Expected folded row");

    // Editor starts from signed sourceContent and validates attachments without inventing recipients.
    const editInitial = messageEditText(initialRow, new Map());
    expect(editInitial).toBe(originalContent);
    expect(validateMessageEdit(initialRow, editInitial, editInitial)).toBe(
      originalContent,
    );

    // Edit updating the status rows
    const updatedContent = buildStatusFooter("Updated rollout check.", [
      mayaGreen,
      { ...noahRed, color: "green", operation: "complete", revision: 2 },
    ]);
    const editEvent = signed(sender, {
      kind: 40003,
      content: updatedContent,
      created_at: 205,
      tags: [
        ["h", channel],
        ["e", original.id],
      ],
    });
    const [editedRow] = foldMessages(channel, relay.pubkey, [
      original,
      editEvent,
    ]);
    expect(editedRow?.edited).toBe(true);
    expect(editedRow?.content).toBe("Updated rollout check.");
    expect(editedRow?.sourceContent).toBe(updatedContent);
    expect(editedRow?.actionStatuses?.[1]?.color).toBe("green");
    expect(editedRow?.actionStatuses?.[1]?.operation).toBe("complete");

    // Edit removing the footer falls back to ordinary text
    const plainEdit = signed(sender, {
      kind: 40003,
      content: "Plain edited message.",
      created_at: 210,
      tags: [
        ["h", channel],
        ["e", original.id],
      ],
    });
    const [plainRow] = foldMessages(channel, relay.pubkey, [
      original,
      editEvent,
      plainEdit,
    ]);
    expect(plainRow?.content).toBe("Plain edited message.");
    expect(plainRow?.actionStatuses).toBeUndefined();
    expect(plainRow?.sourceContent).toBeUndefined();
  });

  it("preserves signed footer in forwarded snapshots without creating recipients or outer statuses", () => {
    const content = buildStatusFooter("Rollout status", [mayaGreen, noahRed]);
    const original = message(sender, channel, content, 300, [
      ["p", noah.pubkey],
    ]);
    const [row] = foldMessages(channel, relay.pubkey, [original]);
    if (!row) throw new Error("Expected folded row");

    const snapshot = snapshotMessage(row, "Sender", new Map());
    expect(snapshot.content).toBe(content);
    expect(snapshot.mentionLabels).toEqual([]);

    const forwarded = message(
      riley,
      "22222222-2222-4222-8222-222222222222",
      forwardBody(snapshot, "FYI"),
      310,
      [forwardTag(snapshot)],
    );
    const [foldedForward] = foldMessages(
      "22222222-2222-4222-8222-222222222222",
      relay.pubkey,
      [forwarded],
    );
    expect(foldedForward?.mentions).toEqual([]);
    expect(foldedForward?.actionStatuses).toBeUndefined();
    expect(foldedForward?.forward?.snapshot.content).toBe(content);
    expect(
      extractActionStatus(foldedForward?.forward?.snapshot.content ?? "")?.rows,
    ).toEqual([mayaGreen, noahRed]);
  });

  it("tracks actionStatuses in shareMessageRows row equality", () => {
    const first = foldMessages(channel, relay.pubkey, [
      message(
        sender,
        channel,
        buildStatusFooter("Note", [mayaGreen, noahRed]),
        400,
      ),
    ]);
    const initial = first[0];
    if (!initial) throw new Error("Expected folded row");
    const same = shareMessageRows(first, [
      { ...initial, actionStatuses: [{ ...mayaGreen }, { ...noahRed }] },
    ]);
    expect(same[0]).toBe(initial);

    const changed = shareMessageRows(first, [
      {
        ...initial,
        actionStatuses: [
          mayaGreen,
          { ...noahRed, revision: 2, operation: "update" },
        ],
      },
    ]);
    expect(changed[0]).not.toBe(initial);
  });

  it("formats plain-text copy with signed ownerName and without You", () => {
    expect(
      formatActionStatusPlainText([
        mayaGreen,
        noahRed,
        { ...rileyYellow, color: "green", operation: "complete", revision: 2 },
      ]),
    ).toBe(
      [
        "- 🟢 Maya",
        "- 🔴 Noah — Verify the rollout plan before the release.",
        "- 🟢 Riley — Completed: Pick a screenshot if you have a preference.",
      ].join("\n"),
    );
  });
});

describe("action status notifications, unread attention, and agent wake", () => {
  afterEach(async () => {
    for (const stop of cleanups.splice(0)) await stop();
    vi.restoreAllMocks();
  });

  it("notifies and wakes only newly assigned owners via normal p-tags, staying silent on progress, completion, and green", async () => {
    const nowSec = 1_780_000_000;
    vi.spyOn(Date, "now").mockReturnValue(nowSec * 1000);
    const h = await setup();
    const viewerRow: ActionStatusRow = {
      ownerPubkey: h.viewer.pubkey,
      ownerName: "Noah",
      color: "red",
      actionId,
      revision: 1,
      operation: "assign",
      requestedAction: "Verify the rollout plan before the release.",
    };
    const otherOwnerRow: ActionStatusRow = {
      ownerPubkey: sora.pubkey,
      ownerName: "Sora",
      color: "red",
      actionId,
      revision: 3,
      operation: "reassign",
      requestedAction: "Verify the rollout plan before the release.",
    };

    const assignEvent = message(
      h.peer,
      "room",
      buildStatusFooter("Initial check", [mayaGreen, viewerRow]),
      nowSec,
      [["p", h.viewer.pubkey]],
    );
    const updateEvent = message(
      h.peer,
      "room",
      buildStatusFooter("Progress note", [
        { ...viewerRow, operation: "update", revision: 2 },
      ]),
      nowSec + 1,
    );
    const reassignAwayEvent = message(
      h.peer,
      "room",
      buildStatusFooter("Reassigning", [otherOwnerRow]),
      nowSec + 2,
      [["p", sora.pubkey]],
    );
    const completeEvent = message(
      h.peer,
      "room",
      buildStatusFooter("Done", [
        {
          ...otherOwnerRow,
          color: "green",
          operation: "complete",
          revision: 4,
        },
      ]),
      nowSec + 3,
    );
    const greenOnlyEvent = message(
      h.peer,
      "room",
      buildStatusFooter("All clear", [
        { ownerPubkey: h.viewer.pubkey, ownerName: "Noah", color: "green" },
      ]),
      nowSec + 4,
    );

    // Agent wake path (`addressedTo`) depends only on normal signed p-tags.
    expect(addressedTo(assignEvent, h.viewer.pubkey)).toBe(true);
    expect(addressedTo(assignEvent, maya.pubkey)).toBe(false);
    expect(addressedTo(assignEvent, sora.pubkey)).toBe(false);
    expect(addressedTo(updateEvent, h.viewer.pubkey)).toBe(false);
    expect(addressedTo(reassignAwayEvent, sora.pubkey)).toBe(true);
    expect(addressedTo(reassignAwayEvent, h.viewer.pubkey)).toBe(false);
    expect(addressedTo(completeEvent, sora.pubkey)).toBe(false);
    expect(addressedTo(greenOnlyEvent, h.viewer.pubkey)).toBe(false);

    // Live notification pipeline: exactly 1 mention alert for initial assignment,
    // and 0 extra alerts for update, reassignment away, completion, or plain green.
    h.emit([assignEvent], "live");
    await vi.waitFor(() => expect(h.show).toHaveBeenCalledTimes(1));
    expect(
      h.owner.session.unread.attention("room", assignEvent.id).category,
    ).toBe("mention");

    for (const silentEvent of [
      updateEvent,
      reassignAwayEvent,
      completeEvent,
      greenOnlyEvent,
    ]) {
      h.emit([silentEvent], "live");
      await flush();
      expect(
        h.owner.session.unread.attention("room", silentEvent.id).category,
      ).toBeUndefined();
    }
    expect(h.show).toHaveBeenCalledTimes(1);

    // Reassignment to the viewer triggers 1 normal mention alert and agent wake.
    const reassignToViewer = message(
      h.peer,
      "room",
      buildStatusFooter("Reassigned back", [
        { ...viewerRow, operation: "reassign", revision: 5 },
      ]),
      nowSec + 5,
      [["p", h.viewer.pubkey]],
    );
    expect(addressedTo(reassignToViewer, h.viewer.pubkey)).toBe(true);
    h.emit([reassignToViewer], "live");
    await vi.waitFor(() => expect(h.show).toHaveBeenCalledTimes(2));

    // Notification preview strips hidden comments cleanly.
    const preview = messageNotificationText(
      {
        channelId: "room",
        messageId: assignEvent.id,
        createdAt: assignEvent.created_at,
        authorId: h.peer.pubkey,
        previewContent: assignEvent.content,
      },
      "mention",
      { id: "room", name: "General", channelType: "stream" },
      { name: "Sender" },
    );
    expect(preview.title).toBe("Sender mentioned you in #General");
    expect(preview.body).not.toContain("buzz:action-status");
    expect(preview.body).toContain("Initial check");
  });

  it("preserves normal thread and DM attention preferences regardless of action-status metadata", async () => {
    const nowSec = 1_780_000_000;
    vi.spyOn(Date, "now").mockReturnValue(nowSec * 1000);
    const h = await setup();
    const viewerGreen: ActionStatusRow = {
      ownerPubkey: h.viewer.pubkey,
      ownerName: "Maya",
      color: "green",
    };

    // Add a DM channel to the session alongside "room".
    h.emit(
      [
        metadata(h.relay, "dm", "Direct", nowSec - 20, [["t", "dm"]]),
        roster(h.relay, "dm", [h.viewer.pubkey, h.peer.pubkey], nowSec - 20),
      ],
      "live",
      "dm",
    );
    await flush();

    const root = message(h.viewer, "room", "Kickoff thread", nowSec - 10);
    h.emit([root], "live");
    await flush();

    // Plain-green reply in the viewer's own thread keeps normal "thread" attention.
    const threadGreenReply = message(
      h.peer,
      "room",
      buildStatusFooter("Progress update in thread", [viewerGreen]),
      nowSec + 1,
      [["e", root.id, "", "reply"]],
    );
    h.emit([threadGreenReply], "live");
    await vi.waitFor(() => expect(h.show).toHaveBeenCalledTimes(1));
    expect(
      h.owner.session.unread.attention("room", threadGreenReply.id).category,
    ).toBe("thread");

    // Plain-green DM keeps normal "direct" attention.
    const dmGreenMessage = message(
      h.peer,
      "dm",
      buildStatusFooter("DM status note", [viewerGreen]),
      nowSec + 2,
    );
    h.emit([dmGreenMessage], "live", "dm");
    await vi.waitFor(() => expect(h.show).toHaveBeenCalledTimes(2));
    expect(
      h.owner.session.unread.attention("dm", dmGreenMessage.id).category,
    ).toBe("direct");
  });
});
