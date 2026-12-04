import { finalizeEvent, getPublicKey } from "nostr-tools";
import { test, expect } from "./fixture.mjs";
import { open } from "./timeline.mjs";

const ACTION_STATUS_MARKER = "buzz:action-status:v1";
const ACTION_1 = "e70cae86-0ec5-40c1-a078-cc4da5126931";
const ACTION_2 = "e70cae86-0ec5-40c1-a078-cc4da5126932";
const ACTION_3 = "e70cae86-0ec5-40c1-a078-cc4da5126933";
const DOT = { green: "🟢", yellow: "🟡", red: "🔴" };

const fixedKey = (seed) =>
  Uint8Array.from({ length: 32 }, (_, i) => (i === 31 ? seed : 0));

// Three synthetic viewer identities + sender + unprofiled owner.
const MAYA_SEED = 10;
const NOAH_SEED = 11;
const RILEY_SEED = 12;
const SENDER_SEED = 13;
const SORA_SEED = 14;

const mayaKey = fixedKey(MAYA_SEED);
const noahKey = fixedKey(NOAH_SEED);
const rileyKey = fixedKey(RILEY_SEED);
const senderKey = fixedKey(SENDER_SEED);
const soraKey = fixedKey(SORA_SEED);

const mayaPubkey = getPublicKey(mayaKey);
const noahPubkey = getPublicKey(noahKey);
const rileyPubkey = getPublicKey(rileyKey);
const senderPubkey = getPublicKey(senderKey);
const soraPubkey = getPublicKey(soraKey);

function escapeFallback(value) {
  return value.replace(
    /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
}

function withStatusFooter(body, rows, options = {}) {
  const marker = options.marker ?? ACTION_STATUS_MARKER;
  const encoded =
    options.encoded ??
    Buffer.from(JSON.stringify(rows), "utf8").toString("base64url");
  const fallback =
    options.fallback ??
    rows
      .map((row) => {
        const label = `- ${DOT[row.color] ?? "⚪"} **${escapeFallback(row.ownerName)}**`;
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

const mayaGreen = {
  ownerPubkey: mayaPubkey,
  ownerName: "Maya",
  color: "green",
};

const noahRed = {
  ownerPubkey: noahPubkey,
  ownerName: "Noah",
  color: "red",
  actionId: ACTION_1,
  revision: 1,
  operation: "assign",
  requestedAction: "Verify the rollout plan before the release.",
};

// One exact signed channel event reused verbatim across all three viewers.
const SHARED_CHANNEL_STATUS_EVENT = finalizeEvent(
  {
    kind: 9,
    created_at: 1700001000,
    tags: [
      ["h", "alpha"],
      ["p", noahPubkey],
    ],
    content: withStatusFooter("The rollout plan is ready for a final check.", [
      mayaGreen,
      noahRed,
    ]),
  },
  senderKey,
);

// One exact signed thread reply reusing the same Maya-green / Noah-red footer.
const SHARED_THREAD_ROOT = finalizeEvent(
  {
    kind: 9,
    created_at: 1700001001,
    tags: [["h", "alpha"]],
    content: "Release review thread",
  },
  senderKey,
);

const SHARED_THREAD_STATUS_REPLY = finalizeEvent(
  {
    kind: 9,
    created_at: 1700001002,
    tags: [
      ["h", "alpha"],
      ["e", SHARED_THREAD_ROOT.id, "", "reply"],
      ["p", noahPubkey],
    ],
    content: withStatusFooter("Thread check-in before shipping.", [
      mayaGreen,
      noahRed,
    ]),
  },
  senderKey,
);

function publishEvent(app, channel, event) {
  app.histories.get(`primary/${channel}`).push(event);
  app.relay.publish("primary", event);
  return event;
}

async function expectViewerMatrix(
  page,
  app,
  [firstOwner, secondOwner],
  testInfo,
  tag,
) {
  for (const [key, name] of [
    [senderKey, "Coordinator"],
    [mayaKey, "Maya"],
    [noahKey, "Noah"],
    [rileyKey, "Riley"],
  ]) {
    if (getPublicKey(key) !== app.viewer) app.serveProfile(key, { name });
  }

  await open(page, app);
  await expect.poll(() => app.relay.hasRoute("primary", "alpha")).toBe(true);

  publishEvent(app, "alpha", SHARED_CHANNEL_STATUS_EVENT);
  publishEvent(app, "alpha", SHARED_THREAD_ROOT);
  publishEvent(app, "alpha", SHARED_THREAD_STATUS_REPLY);
  app.threadSummary(SHARED_THREAD_ROOT.id, [senderPubkey], 1);

  const channelRow = page.locator(
    `[data-channel-timeline] [data-message-id="${SHARED_CHANNEL_STATUS_EVENT.id}"]`,
  );
  await expect(channelRow).toBeVisible();
  await expect(channelRow).toContainText(
    "The rollout plan is ready for a final check.",
  );
  const channelList = channelRow.getByRole("list", { name: "Action statuses" });
  const channelItems = channelList.getByRole("listitem");
  await expect(channelRow.getByRole("list")).toHaveCount(1);
  await expect(channelItems).toHaveCount(2);
  await expect(channelItems.nth(0)).toHaveText(`${firstOwner}: 🟢`);
  await expect(
    channelItems.nth(0).getByRole("img", { name: "No action" }),
  ).toBeVisible();
  await expect(channelItems.nth(0)).not.toContainText("No action");
  await expect(channelItems.nth(1)).toHaveText(
    `${secondOwner}: 🔴 Verify the rollout plan before the release.`,
  );
  await expect(
    channelItems.nth(1).getByRole("img", { name: "Action needed" }),
  ).toBeVisible();
  await expect(channelItems.nth(1)).not.toContainText("Action needed");
  await expect(channelRow).not.toContainText("—");

  // Open the thread and verify the exact same viewer semantics in thread replies.
  const threadRootRow = page.locator(
    `[data-channel-timeline] [data-message-id="${SHARED_THREAD_ROOT.id}"]`,
  );
  await expect(threadRootRow).toBeVisible();
  await threadRootRow.getByRole("button", { name: /View thread/ }).click();

  const thread = page.getByRole("complementary", {
    name: "Thread",
    exact: true,
  });
  const threadReplyRow = thread.locator(
    `[data-message-id="${SHARED_THREAD_STATUS_REPLY.id}"]`,
  );
  await expect(threadReplyRow).toBeVisible();
  const threadList = threadReplyRow.getByRole("list", {
    name: "Action statuses",
  });
  const threadItems = threadList.getByRole("listitem");
  await expect(threadItems).toHaveCount(2);
  await expect(threadItems.nth(0)).toHaveText(`${firstOwner}: 🟢`);
  await expect(
    threadItems.nth(0).getByRole("img", { name: "No action" }),
  ).toBeVisible();
  await expect(threadItems.nth(1)).toHaveText(
    `${secondOwner}: 🔴 Verify the rollout plan before the release.`,
  );
  await expect(
    threadItems.nth(1).getByRole("img", { name: "Action needed" }),
  ).toBeVisible();

  // Move pointer away from timeline rows so hover toolbars never obscure message text.
  await page.mouse.move(10, 10);
  await page.screenshot({
    path: testInfo.outputPath(`viewer-${tag}-channel-and-thread.png`),
  });
}

test.use({
  productionBroker: true,
  pluginFixtures: true,
  localAgentActivity: true,
  fixedKeys: true,
  readState: true,
  historyCounts: { alpha: 1, beta: 1 },
  viewport: { width: 1280, height: 760 },
  video: "on",
});

test.describe("viewer 1 (green owner -> You / Noah)", () => {
  test.use({ viewerSeed: MAYA_SEED });

  test("renders You for green owner and signed ownerName for red owner in channel and thread", async ({
    page,
    app,
  }, testInfo) => {
    expect(app.viewer).toBe(mayaPubkey);
    await expectViewerMatrix(page, app, ["You", "Noah"], testInfo, "maya");
  });
});

test.describe("viewer 3 (unrelated viewer -> Maya / Noah)", () => {
  test.use({ viewerSeed: RILEY_SEED });

  test("renders signed ownerNames for both rows when neither matches the viewer", async ({
    page,
    app,
  }, testInfo) => {
    expect(app.viewer).toBe(rileyPubkey);
    await expectViewerMatrix(page, app, ["Maya", "Noah"], testInfo, "riley");
  });
});

test.describe("viewer 2 (red owner -> Maya / You + edge cases + live notifications)", () => {
  test.use({ viewerSeed: NOAH_SEED, dmLabels: true });

  test("renders Maya / You, multiple red rows, missing profile, fallback, edit, and forward", async ({
    page,
    app,
  }, testInfo) => {
    expect(app.viewer).toBe(noahPubkey);
    await expectViewerMatrix(page, app, ["Maya", "You"], testInfo, "noah");

    // 1. Multiple red rows + yellow optional + missing profile (Sora has no kind-0 served)
    //    + plain-text rendering of Markdown/HTML in requestedAction.
    const literalAction =
      "Confirm **backup** [link](https://example.com) <script>x</script>";
    const multiRedEvent = publishEvent(
      app,
      "alpha",
      finalizeEvent(
        {
          kind: 9,
          created_at: 1700001010,
          tags: [
            ["h", "alpha"],
            ["p", noahPubkey],
            ["p", soraPubkey],
          ],
          content: withStatusFooter("Two blockers and an optional check.", [
            {
              ...noahRed,
              requestedAction: literalAction,
            },
            {
              ownerPubkey: soraPubkey,
              ownerName: "Sora",
              color: "red",
              actionId: ACTION_2,
              revision: 1,
              operation: "assign",
              requestedAction: "Verify staging metrics before cutover.",
            },
            {
              ownerPubkey: rileyPubkey,
              ownerName: "Riley",
              color: "yellow",
              actionId: ACTION_3,
              revision: 1,
              operation: "assign",
              requestedAction: "Pick a release note headline if preferred.",
            },
          ]),
        },
        senderKey,
      ),
    );
    const multiRedRow = page.locator(
      `[data-channel-timeline] [data-message-id="${multiRedEvent.id}"]`,
    );
    await expect(multiRedRow).toBeVisible();
    const multiItems = multiRedRow
      .getByRole("list", { name: "Action statuses" })
      .getByRole("listitem");
    await expect(multiItems).toHaveCount(3);
    await expect(multiItems.nth(0)).toHaveText(`You: 🔴 ${literalAction}`);
    await expect(
      multiItems.nth(0).getByRole("img", { name: "Action needed" }),
    ).toBeVisible();
    await expect(multiItems.nth(0).locator("a")).toHaveCount(0);
    await expect(multiItems.nth(1)).toHaveText(
      "Sora: 🔴 Verify staging metrics before cutover.",
    );
    await expect(
      multiItems.nth(1).getByRole("img", { name: "Action needed" }),
    ).toBeVisible();
    await expect(multiItems.nth(2)).toHaveText(
      "Riley: 🟡 Pick a release note headline if preferred.",
    );
    await expect(
      multiItems.nth(2).getByRole("img", { name: "Optional" }),
    ).toBeVisible();
    await expect(multiItems.nth(2)).not.toContainText("Optional");

    await page.mouse.move(10, 10);
    await page.screenshot({
      path: testInfo.outputPath("viewer-noah-multi-red-and-yellow.png"),
    });

    // 2. Unsupported version and malformed payload fall back to ordinary Markdown.
    const unsupportedEvent = publishEvent(
      app,
      "alpha",
      finalizeEvent(
        {
          kind: 9,
          created_at: 1700001015,
          tags: [["h", "alpha"]],
          content: withStatusFooter(
            "Unsupported version fallback.",
            [mayaGreen, noahRed],
            { marker: "buzz:action-status:v2" },
          ),
        },
        senderKey,
      ),
    );
    const unsupportedRow = page.locator(
      `[data-channel-timeline] [data-message-id="${unsupportedEvent.id}"]`,
    );
    await expect(unsupportedRow).toBeVisible();
    await expect(
      unsupportedRow.getByRole("list", { name: "Action statuses" }),
    ).toHaveCount(0);
    await expect(unsupportedRow).toContainText("Unsupported version fallback.");
    await expect(unsupportedRow).toContainText("Maya");
    await expect(unsupportedRow).toContainText("Noah");

    const malformedEvent = publishEvent(
      app,
      "alpha",
      finalizeEvent(
        {
          kind: 9,
          created_at: 1700001016,
          tags: [["h", "alpha"]],
          content: withStatusFooter(
            "Malformed payload fallback.",
            [mayaGreen],
            { encoded: "not-valid-json-base64" },
          ),
        },
        senderKey,
      ),
    );
    const malformedRow = page.locator(
      `[data-channel-timeline] [data-message-id="${malformedEvent.id}"]`,
    );
    await expect(malformedRow).toBeVisible();
    await expect(
      malformedRow.getByRole("list", { name: "Action statuses" }),
    ).toHaveCount(0);
    await expect(malformedRow).toContainText("Malformed payload fallback.");

    // 3. Edit behavior: kind-40003 edit updates status to Completed, then removes footer.
    const completeEdit = finalizeEvent(
      {
        kind: 40003,
        created_at: 1700001020,
        tags: [
          ["h", "alpha"],
          ["e", SHARED_CHANNEL_STATUS_EVENT.id],
        ],
        content: withStatusFooter("Rollout check completed.", [
          mayaGreen,
          { ...noahRed, color: "green", operation: "complete", revision: 2 },
        ]),
      },
      senderKey,
    );
    app.relay.publish("primary", completeEdit);
    const editedRow = page.locator(
      `[data-channel-timeline] [data-message-id="${SHARED_CHANNEL_STATUS_EVENT.id}"]`,
    );
    await expect(editedRow).toContainText("Rollout check completed.");
    const editedItems = editedRow
      .getByRole("list", { name: "Action statuses" })
      .getByRole("listitem");
    await expect(editedItems.nth(1)).toHaveText(
      "You: 🟢 Verify the rollout plan before the release.",
    );
    await expect(
      editedItems.nth(1).getByRole("img", { name: "Completed" }),
    ).toBeVisible();
    await expect(editedItems.nth(1)).not.toContainText("Completed");

    const plainEdit = finalizeEvent(
      {
        kind: 40003,
        created_at: 1700001021,
        tags: [
          ["h", "alpha"],
          ["e", SHARED_CHANNEL_STATUS_EVENT.id],
        ],
        content: "Rollout check archived as plain text.",
      },
      senderKey,
    );
    app.relay.publish("primary", plainEdit);
    await expect(editedRow).toContainText(
      "Rollout check archived as plain text.",
    );
    await expect(
      editedRow.getByRole("list", { name: "Action statuses" }),
    ).toHaveCount(0);

    // 4. Forward behavior: forwarded snapshot renders structured status rows with zero p-tags.
    const forwardSnapshot = {
      id: SHARED_CHANNEL_STATUS_EVENT.id,
      channelId: "alpha",
      authorId: senderPubkey,
      authorName: "Coordinator",
      createdAt: SHARED_CHANNEL_STATUS_EVENT.created_at,
      content: SHARED_CHANNEL_STATUS_EVENT.content,
      attachmentUrls: [],
      mentionLabels: [],
      emoji: [],
    };
    const quotedLines = forwardSnapshot.content
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    const forwardContent = `FYI\n\nForwarded message from Coordinator · ${new Date(forwardSnapshot.createdAt * 1000).toISOString()}\n\n${quotedLines}`;
    const forwardedEvent = publishEvent(
      app,
      "alpha",
      finalizeEvent(
        {
          kind: 9,
          created_at: 1700001025,
          tags: [
            ["h", "alpha"],
            ["buzz:forward", "1", JSON.stringify(forwardSnapshot)],
          ],
          content: forwardContent,
        },
        rileyKey,
      ),
    );
    const forwardedRow = page.locator(
      `[data-channel-timeline] [data-message-id="${forwardedEvent.id}"]`,
    );
    await expect(forwardedRow).toBeVisible();
    await expect(forwardedRow).toContainText("Forwarded");
    const forwardedItems = forwardedRow
      .getByRole("list", { name: "Action statuses" })
      .getByRole("listitem");
    await expect(forwardedItems).toHaveCount(2);
    await expect(forwardedItems.nth(0)).toHaveText("Maya: 🟢");
    await expect(forwardedItems.nth(1)).toHaveText(
      "You: 🔴 Verify the rollout plan before the release.",
    );

    // Verify dark theme presentation cleanly too.
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.colorMode = "dark";
    });
    await page.mouse.move(10, 10);
    await page.screenshot({
      path: testInfo.outputPath("noah-dark-edge-cases.png"),
    });
  });

  test("delivers one mention notification on assignment/reassignment, stays silent on progress/completion/green, and preserves thread/DM preferences", async ({
    page,
    app,
  }) => {
    await page.addInitScript(() => {
      window.notificationEvents = [];
      window.Notification = class {
        static permission = "granted";
        static async requestPermission() {
          return "granted";
        }
        constructor(title, options) {
          this.title = title;
          this.options = options;
          window.notificationEvents.push({ title, body: options?.body ?? "" });
        }
        close() {}
      };
    });
    await page.clock.install();
    app.serveProfile(senderKey, { name: "Coordinator" });
    await open(page, app);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const session = window.fixtureRelay.snapshot().session;
          return (
            session.live
              .snapshot()
              .routes.some(
                (route) =>
                  route.channelId === "beta" && route.status === "live",
              ) &&
            session.live
              .snapshot()
              .routes.some(
                (route) =>
                  route.channelId === "dm-peer" && route.status === "live",
              ) &&
            session.unread.sync().completeness === "snapshot"
          );
        }),
      )
      .toBe(true);

    // Disable sound so notifications only exercise desktop Notification delivery.
    expect(
      await page.evaluate(() =>
        window.fixtureNavigation.open({
          version: 1,
          kind: "settings",
          section: "notifications",
        }),
      ),
    ).toEqual({ status: "opened" });
    await page.getByRole("switch", { name: "Sound", exact: true }).uncheck();

    const nowSec = () => Math.floor(Date.now() / 1000);
    const waitStatus = async (channel, id, expected) => {
      await expect
        .poll(() =>
          page.evaluate(
            ({ channel, id }) =>
              window.fixtureRelay
                .snapshot()
                .session.unread.attention(channel, id).status,
            { channel, id },
          ),
        )
        .toBe(expected);
      await page.clock.runFor(100);
    };

    // 1. Assignment to Noah -> 1 mention notification
    const assign = publishEvent(
      app,
      "beta",
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec(),
          tags: [
            ["h", "beta"],
            ["p", noahPubkey],
          ],
          content: withStatusFooter("Assigned check.", [mayaGreen, noahRed]),
        },
        senderKey,
      ),
    );
    await waitStatus("beta", assign.id, "eligible");
    await expect
      .poll(() => page.evaluate(() => window.notificationEvents.length))
      .toBe(1);
    expect(
      await page.evaluate(() => window.notificationEvents[0]),
    ).toMatchObject({
      title: expect.stringContaining("mentioned you in #Beta"),
    });

    // 2. Progress update, reassignment away, completion, and plain green -> 0 extra alerts
    const silentEvents = [
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 1,
          tags: [["h", "beta"]],
          content: withStatusFooter("Progress update.", [
            { ...noahRed, operation: "update", revision: 2 },
          ]),
        },
        senderKey,
      ),
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 2,
          tags: [
            ["h", "beta"],
            ["p", soraPubkey],
          ],
          content: withStatusFooter("Reassigned to Sora.", [
            {
              ...noahRed,
              ownerPubkey: soraPubkey,
              ownerName: "Sora",
              operation: "reassign",
              revision: 3,
            },
          ]),
        },
        senderKey,
      ),
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 3,
          tags: [["h", "beta"]],
          content: withStatusFooter("Completed check.", [
            {
              ...noahRed,
              ownerPubkey: soraPubkey,
              ownerName: "Sora",
              color: "green",
              operation: "complete",
              revision: 4,
            },
          ]),
        },
        senderKey,
      ),
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 4,
          tags: [["h", "beta"]],
          content: withStatusFooter("Plain green note.", [
            { ownerPubkey: noahPubkey, ownerName: "Noah", color: "green" },
          ]),
        },
        senderKey,
      ),
    ];
    for (const ev of silentEvents) {
      publishEvent(app, "beta", ev);
      await waitStatus("beta", ev.id, "ineligible");
    }
    expect(await page.evaluate(() => window.notificationEvents.length)).toBe(1);

    // 3. Reassignment back to Noah -> 1 normal mention notification
    const reassignBack = publishEvent(
      app,
      "beta",
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 5,
          tags: [
            ["h", "beta"],
            ["p", noahPubkey],
          ],
          content: withStatusFooter("Reassigned back.", [
            { ...noahRed, operation: "reassign", revision: 5 },
          ]),
        },
        senderKey,
      ),
    );
    await waitStatus("beta", reassignBack.id, "eligible");
    await expect
      .poll(() => page.evaluate(() => window.notificationEvents.length))
      .toBe(2);

    // 4. Normal thread reply preference preserved (plain green reply in Noah's own thread)
    const ownRoot = publishEvent(
      app,
      "beta",
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 6,
          tags: [["h", "beta"]],
          content: "Noah thread root",
        },
        noahKey,
      ),
    );
    await waitStatus("beta", ownRoot.id, "ineligible");
    const threadGreenReply = publishEvent(
      app,
      "beta",
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 7,
          tags: [
            ["h", "beta"],
            ["e", ownRoot.id, "", "reply"],
          ],
          content: withStatusFooter("Quiet status in your thread.", [
            { ownerPubkey: noahPubkey, ownerName: "Noah", color: "green" },
          ]),
        },
        senderKey,
      ),
    );
    await waitStatus("beta", threadGreenReply.id, "eligible");
    await expect
      .poll(() => page.evaluate(() => window.notificationEvents.length))
      .toBe(3);
    expect(
      await page.evaluate(() => window.notificationEvents[2]),
    ).toMatchObject({
      title: expect.stringContaining("replied in #Beta"),
    });

    // 5. Normal DM preference preserved (plain green DM without p-tag)
    const dmGreen = publishEvent(
      app,
      "dm-peer",
      finalizeEvent(
        {
          kind: 9,
          created_at: nowSec() + 8,
          tags: [["h", "dm-peer"]],
          content: withStatusFooter("Direct status note.", [
            { ownerPubkey: noahPubkey, ownerName: "Noah", color: "green" },
          ]),
        },
        senderKey,
      ),
    );
    await waitStatus("dm-peer", dmGreen.id, "eligible");
    await expect
      .poll(() => page.evaluate(() => window.notificationEvents.length))
      .toBe(4);
    expect(
      await page.evaluate(() => window.notificationEvents[3]),
    ).toMatchObject({
      title: expect.stringContaining("sent you a direct message"),
    });
  });
});

const LOCAL_AGENT_PUBKEY =
  "79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798";

test.describe("authorized local agent wake on assignment and reassignment", () => {
  test("wakes an authorized agent once on assignment and reassignment, and never on progress, completion, or plain green", async ({
    page,
    app,
  }) => {
    await open(page, app);
    await page.waitForFunction(
      (key) => !!window.localAgentFixture?.services().agents.find(key),
      LOCAL_AGENT_PUBKEY,
    );
    await expect.poll(() => app.relay.hasRoute("primary", "alpha")).toBe(true);

    const nowSec = Math.floor(Date.now() / 1000);
    const agentRed = {
      ownerPubkey: LOCAL_AGENT_PUBKEY,
      ownerName: "Local tester",
      color: "red",
      actionId: ACTION_1,
      revision: 1,
      operation: "assign",
      requestedAction: "Verify the canary rollout checks.",
    };
    const sendAsOwner = (content, tags = [], offset = 0) => {
      const event = app.sign({
        kind: 9,
        created_at: nowSec + offset,
        tags: [["h", "alpha"], ...tags],
        content,
      });
      app.histories.get("primary/alpha").push(event);
      app.relay.publish("primary", event);
      return event;
    };

    // 1. Initial assignment with normal p-tag -> wakes authorized agent once.
    const assign = sendAsOwner(
      withStatusFooter("Assigning canary check.", [mayaGreen, agentRed]),
      [["p", LOCAL_AGENT_PUBKEY]],
      1,
    );
    await expect(
      page.locator(`[data-channel-timeline] [data-message-id="${assign.id}"]`),
    ).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.localAgentFixture.pending()))
      .toEqual([assign.id]);
    // Finish the first turn so the agent is idle before the silent updates arrive.
    await page.evaluate(
      (id) => window.localAgentFixture.finish(id, true),
      assign.id,
    );

    // 2. Progress update, reassignment away, completion, and plain green -> 0 extra wakes.
    const silentMessages = [
      sendAsOwner(
        withStatusFooter("Progress update.", [
          { ...agentRed, operation: "update", revision: 2 },
        ]),
        [],
        2,
      ),
      sendAsOwner(
        withStatusFooter("Reassigned away.", [
          {
            ...agentRed,
            ownerPubkey: soraPubkey,
            ownerName: "Sora",
            operation: "reassign",
            revision: 3,
          },
        ]),
        [["p", soraPubkey]],
        3,
      ),
      sendAsOwner(
        withStatusFooter("Completed.", [
          {
            ...agentRed,
            ownerPubkey: soraPubkey,
            ownerName: "Sora",
            color: "green",
            operation: "complete",
            revision: 4,
          },
        ]),
        [],
        4,
      ),
      sendAsOwner(
        withStatusFooter("Plain green.", [
          {
            ownerPubkey: LOCAL_AGENT_PUBKEY,
            ownerName: "Local tester",
            color: "green",
          },
        ]),
        [],
        5,
      ),
    ];
    await expect(
      page.locator(
        `[data-channel-timeline] [data-message-id="${silentMessages.at(-1).id}"]`,
      ),
    ).toBeVisible();
    expect(
      await page.evaluate(() => window.localAgentFixture.pending()),
    ).toEqual([assign.id]);

    // 3. Reassignment back with normal p-tag -> wakes authorized agent once more.
    const reassignBack = sendAsOwner(
      withStatusFooter("Reassigned back.", [
        { ...agentRed, operation: "reassign", revision: 5 },
      ]),
      [["p", LOCAL_AGENT_PUBKEY]],
      6,
    );
    await expect(
      page.locator(
        `[data-channel-timeline] [data-message-id="${reassignBack.id}"]`,
      ),
    ).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.localAgentFixture.pending()))
      .toEqual([assign.id, reassignBack.id]);
  });
});
