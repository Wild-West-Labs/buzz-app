// @vitest-environment jsdom
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  ACTION_STATUS_MARKER,
  type ActionStatusRow,
} from "../relay/action-status";
import { foldMessages } from "../relay/fold";
import {
  forwardBody,
  forwardTag,
  snapshotMessage,
} from "../relay/forwarded-message";
import { keypair, message } from "../relay/testing";
import { MessageRow } from "./MessageRow";

afterEach(cleanup);

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const relay = keypair();
const sender = keypair();
const maya = keypair();
const noah = keypair();
const riley = keypair();
const sora = keypair();
const channel = "11111111-1111-4111-8111-111111111111";
const action1 = "e70cae86-0ec5-40c1-a078-cc4da5126931";
const action2 = "e70cae86-0ec5-40c1-a078-cc4da5126932";

const dot = { green: "🟢", yellow: "🟡", red: "🔴" } as const;

function escapeFallback(value: string): string {
  return value.replace(
    /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
}

function withFooter(
  body: string,
  rows: readonly ActionStatusRow[],
  marker = ACTION_STATUS_MARKER,
): string {
  const encoded = Buffer.from(JSON.stringify(rows), "utf8").toString(
    "base64url",
  );
  const fallback = rows
    .map((row) => {
      const label = `- ${dot[row.color]} **${escapeFallback(row.ownerName)}**`;
      if (!row.requestedAction) return label;
      const prefix = row.operation === "complete" ? "Completed: " : "";
      return `${label} — ${prefix}${escapeFallback(row.requestedAction)}`;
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
  actionId: action1,
  revision: 1,
  operation: "assign",
  requestedAction: "Verify the rollout plan before release.",
};

const baseRowProps = {
  profile: undefined,
  media: () => undefined,
  onOpenLink: () => false,
  day: false,
  retry: undefined,
};

describe("MessageRow action status rendering", () => {
  it.each([
    {
      viewerLabel: "green owner",
      viewer: maya.pubkey,
      expectedOwners: ["You", "Noah"],
    },
    {
      viewerLabel: "red owner",
      viewer: noah.pubkey,
      expectedOwners: ["Maya", "You"],
    },
    {
      viewerLabel: "unrelated viewer",
      viewer: riley.pubkey,
      expectedOwners: ["Maya", "Noah"],
    },
  ])(
    "renders You only for matching pubkey rows across channel and thread layouts ($viewerLabel)",
    ({ viewer, expectedOwners }) => {
      const event = message(
        sender,
        channel,
        withFooter("The rollout plan is ready.", [mayaGreen, noahRed]),
        100,
        [["p", noah.pubkey]],
      );
      const [row] = foldMessages(channel, relay.pubkey, [event]);
      if (!row) throw new Error("Expected folded row");

      for (const layout of ["timeline", "thread"] as const) {
        const view = render(
          <MessageRow
            {...baseRowProps}
            row={row}
            viewer={viewer}
            layout={layout}
          />,
        );
        expect(view.getByText("The rollout plan is ready.")).toBeTruthy();
        const list = view.getByRole("list", { name: "Action statuses" });
        const [firstItem, secondItem] = within(list).getAllByRole("listitem");
        const [firstOwner, secondOwner] = expectedOwners;
        if (!firstItem || !secondItem || !firstOwner || !secondOwner)
          throw new Error("Expected two action status items");

        expect(within(firstItem).getByText("No action")).toBeTruthy();
        expect(within(firstItem).getByText(firstOwner)).toBeTruthy();

        expect(within(secondItem).getByText("Action needed")).toBeTruthy();
        expect(within(secondItem).getByText(secondOwner)).toBeTruthy();
        expect(
          within(secondItem).getByText(
            "Verify the rollout plan before release.",
          ),
        ).toBeTruthy();

        // Fallback bullet list was stripped from the rendered body.
        expect(view.queryByText(/🟢/)).toBeNull();
        expect(view.queryByText(/🔴/)).toBeNull();
        view.unmount();
      }
    },
  );

  it("renders multiple red rows, yellow optional, completed green, missing profiles, and literal action text", () => {
    const literalAction =
      "Check **bold** [link](https://example.com) <script>alert(1)</script> and @Maya";
    const rows: ActionStatusRow[] = [
      {
        ownerPubkey: noah.pubkey,
        ownerName: "Noah",
        color: "red",
        actionId: action1,
        revision: 1,
        operation: "assign",
        requestedAction: literalAction,
      },
      {
        ownerPubkey: sora.pubkey,
        ownerName: "Sora",
        color: "red",
        actionId: action2,
        revision: 1,
        operation: "assign",
        requestedAction: "Confirm database backup before cutover.",
      },
      {
        ownerPubkey: riley.pubkey,
        ownerName: "Riley",
        color: "yellow",
        actionId: "e70cae86-0ec5-40c1-a078-cc4da5126933",
        revision: 1,
        operation: "assign",
        requestedAction: "Share theme preference if any.",
      },
      {
        ownerPubkey: maya.pubkey,
        ownerName: "Maya",
        color: "green",
        actionId: "e70cae86-0ec5-40c1-a078-cc4da5126934",
        revision: 2,
        operation: "complete",
        requestedAction: "Prepare release checklist.",
      },
    ];
    const [row] = foldMessages(channel, relay.pubkey, [
      message(sender, channel, withFooter("", rows), 200),
    ]);
    if (!row) throw new Error("Expected folded row");

    const view = render(
      <MessageRow
        {...baseRowProps}
        row={row}
        viewer={riley.pubkey}
        participantProfiles={new Map()}
      />,
    );
    const list = view.getByRole("list", { name: "Action statuses" });
    const [firstItem, secondItem, thirdItem, fourthItem] =
      within(list).getAllByRole("listitem");
    if (!firstItem || !secondItem || !thirdItem || !fourthItem)
      throw new Error("Expected four action status items");

    // Action text renders as plain text: no anchor or script elements created.
    expect(within(firstItem).getByText(literalAction)).toBeTruthy();
    expect(firstItem.querySelector("a")).toBeNull();
    expect(firstItem.querySelector("script")).toBeNull();
    expect(within(firstItem).getByText("Action needed")).toBeTruthy();

    // Missing profile still uses signed ownerName fallback.
    expect(within(secondItem).getByText("Sora")).toBeTruthy();
    expect(within(secondItem).getByText("Action needed")).toBeTruthy();

    // Yellow optional row matches signed-in viewer Riley -> You.
    expect(within(thirdItem).getByText("Optional")).toBeTruthy();
    expect(within(thirdItem).getByText("You")).toBeTruthy();

    // Completed green row exposes Completed status without relying on color alone.
    expect(within(fourthItem).getByText("Completed")).toBeTruthy();
    expect(within(fourthItem).getByText("Maya")).toBeTruthy();
    expect(
      within(fourthItem).getByText("Prepare release checklist."),
    ).toBeTruthy();
  });

  it("renders structured rows inside a forwarded message card and falls back on malformed footers", () => {
    const validContent = withFooter("Original status", [mayaGreen, noahRed]);
    const [original] = foldMessages(channel, relay.pubkey, [
      message(sender, channel, validContent, 300, [["p", noah.pubkey]]),
    ]);
    if (!original) throw new Error("Expected folded original row");
    const snapshot = snapshotMessage(original, "Sender", new Map());
    const [forwarded] = foldMessages(channel, relay.pubkey, [
      message(
        riley,
        channel,
        forwardBody(snapshot, "Passing this along"),
        310,
        [forwardTag(snapshot)],
      ),
    ]);
    if (!forwarded) throw new Error("Expected folded forwarded row");

    const view = render(
      <MessageRow {...baseRowProps} row={forwarded} viewer={noah.pubkey} />,
    );
    expect(view.getByText("Passing this along")).toBeTruthy();
    const list = view.getByRole("list", { name: "Action statuses" });
    const [firstItem, secondItem] = within(list).getAllByRole("listitem");
    if (!firstItem || !secondItem)
      throw new Error("Expected two forwarded status items");
    expect(within(firstItem).getByText("Maya")).toBeTruthy();
    expect(within(secondItem).getByText("You")).toBeTruthy();
    view.unmount();

    // Unsupported version falls back to ordinary Markdown list.
    const unsupportedContent = withFooter(
      "Future format message",
      [mayaGreen, noahRed],
      "buzz:action-status:v2",
    );
    const [unsupportedRow] = foldMessages(channel, relay.pubkey, [
      message(sender, channel, unsupportedContent, 320),
    ]);
    if (!unsupportedRow) throw new Error("Expected folded unsupported row");
    const fallbackView = render(
      <MessageRow
        {...baseRowProps}
        row={unsupportedRow}
        viewer={maya.pubkey}
      />,
    );
    expect(
      fallbackView.queryByRole("list", { name: "Action statuses" }),
    ).toBeNull();
    expect(fallbackView.getByText("Future format message")).toBeTruthy();
    expect(fallbackView.getByText("Maya")).toBeTruthy();
    expect(fallbackView.getByText("Noah")).toBeTruthy();
  });
});
