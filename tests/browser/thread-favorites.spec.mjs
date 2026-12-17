import { expect, test } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  productionBroker: true,
  savedSidebar: true,
  historyCounts: { alpha: 1, beta: 2 },
});

test("adds an individual thread to Favorites via context menu, navigates to it across reload, and removes it while preserving conversation favorites", async ({
  page,
  app,
}) => {
  await open(page, app);
  const favorites = page.locator('[data-sidebar-section="starred"]');

  // Existing conversation favorite is shown in Favorites.
  await expect(
    favorites.locator('button[data-channel-id="alpha"]'),
  ).toBeVisible();

  // Open Beta and right-click a message to add its thread to Favorites.
  await page.locator('button[data-channel-id="beta"]').click();
  const messageRow = page
    .locator("[data-message-id]")
    .filter({ hasText: "primary beta message 1" })
    .first();
  await expect(messageRow).toBeVisible();
  const rootEventId = await messageRow.getAttribute("data-message-id");
  expect(rootEventId).toMatch(/^[0-9a-f]{64}$/);
  const messageText = "primary beta message 1";

  const starSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
      response.ok(),
  );
  await messageRow.click({ button: "right" });
  const addToFavorites = page.getByRole("menuitem", {
    name: "Add to Favorites",
    exact: true,
  });
  await expect(addToFavorites).toBeVisible();
  await addToFavorites.click();
  await starSaved;

  // Favorites now shows both the favorited conversation and the favorited thread with title + parent.
  const threadFavorite = favorites.locator(
    `button[data-favorite-thread-id="${rootEventId}"]`,
  );
  await expect(threadFavorite).toBeVisible();
  await expect(threadFavorite).toContainText(messageText);
  await expect(threadFavorite).toContainText("#Beta");
  await expect(
    favorites.locator('button[data-channel-id="alpha"]'),
  ).toBeVisible();

  // Navigate away to Alpha, then click the favorited thread to jump directly into the thread.
  await favorites.locator('button[data-channel-id="alpha"]').click();
  await expect(page.locator("[data-message-id]").first()).toBeVisible();

  await threadFavorite.click();
  await expect(
    page.getByRole("complementary", { name: "Thread" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Thread" }).getByText(messageText),
  ).toBeVisible();
  await expect(threadFavorite).toHaveAttribute("aria-current", "page");

  // Also star Beta via the regular channel-stars flow; thread favorite must survive and chat star must sync across reload.
  const chatStarSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/sidebar-star") &&
      response.ok(),
  );
  await page
    .locator('button[data-channel-id="beta"]')
    .click({ button: "right" });
  const moveTo = page.getByRole("menuitem", { name: "Move to" });
  await expect(moveTo).toBeVisible();
  await moveTo.hover();
  const moveToFavorites = page.getByRole("menuitemradio", {
    name: /Favorites/,
  });
  await expect(moveToFavorites).toBeVisible();
  await moveToFavorites.click();
  await chatStarSaved;
  await page.keyboard.press("Escape");
  // Starring Beta nests its saved thread directly beneath Beta without the redundant #Beta subtitle.
  await expect(
    favorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();
  await expect(
    favorites.locator(
      `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${rootEventId}"]`,
    ),
  ).toBeVisible();
  await expect(threadFavorite).not.toContainText("#Beta");

  // Reload and verify both conversation favorites (channel-stars) and nested thread favorite (thread-stars) persist from relay sync.
  await page.reload();
  const reloadedFavorites = page.locator('[data-sidebar-section="starred"]');
  await expect(
    reloadedFavorites.locator('button[data-channel-id="alpha"]'),
  ).toBeVisible();
  await expect(
    reloadedFavorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();
  const reloadedThreadFavorite = reloadedFavorites.locator(
    `button[data-favorite-thread-id="${rootEventId}"]`,
  );
  await expect(reloadedThreadFavorite).toBeVisible();
  await expect(reloadedThreadFavorite).toContainText(messageText);
  await expect(reloadedThreadFavorite).not.toContainText("#Beta");
  await expect(
    reloadedFavorites.locator(
      `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${rootEventId}"]`,
    ),
  ).toBeVisible();

  // Remove the thread favorite from the Favorites sidebar context menu; Alpha and Beta stay favorited.
  const starRemoved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
      response.ok(),
  );
  await reloadedThreadFavorite.click({ button: "right" });
  const removeFromFavorites = page.getByRole("menuitem", {
    name: "Remove from Favorites",
    exact: true,
  });
  await expect(removeFromFavorites).toBeVisible();
  await removeFromFavorites.click();
  await starRemoved;

  await expect(reloadedThreadFavorite).toHaveCount(0);
  await expect(
    reloadedFavorites.locator('button[data-channel-id="alpha"]'),
  ).toBeVisible();
  await expect(
    reloadedFavorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();
});

test("updates a favorited thread's Favorites sidebar title immediately on rename, across reload and from another conversation", async ({
  page,
  app,
}) => {
  await open(page, app);
  const favorites = page.locator('[data-sidebar-section="starred"]');

  // Open Beta and favorite a thread.
  await page.locator('button[data-channel-id="beta"]').click();
  const messageRow = page
    .locator("[data-message-id]")
    .filter({ hasText: "primary beta message 1" })
    .first();
  await expect(messageRow).toBeVisible();
  const rootEventId = await messageRow.getAttribute("data-message-id");
  expect(rootEventId).toMatch(/^[0-9a-f]{64}$/);
  const originalTitle = "primary beta message 1";
  const renamedTitle = "Quarterly launch plan";

  const starSaved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
      response.ok(),
  );
  await messageRow.click({ button: "right" });
  await page
    .getByRole("menuitem", { name: "Add to Favorites", exact: true })
    .click();
  await starSaved;

  const threadFavorite = favorites.locator(
    `button[data-favorite-thread-id="${rootEventId}"]`,
  );
  await expect(threadFavorite).toBeVisible();
  await expect(threadFavorite).toContainText(originalTitle);

  // Open the already-favorited thread — it opens as a side-pane tab.
  await threadFavorite.click();

  // Rename the open thread tab through the normal UI.
  const threadTab = page.locator(
    `[role="tab"][data-tab-value="thread:beta:${rootEventId}"]`,
  );
  await expect(threadTab).toBeVisible();
  await threadTab.click({ button: "right" });
  const tabMenu = page.getByRole("menu", { name: /^Actions for .* tab$/ });
  await expect(tabMenu).toBeFocused();
  await tabMenu
    .getByRole("menuitem", { name: "Rename tab", exact: true })
    .click();
  const nameInput = page.getByRole("textbox", {
    name: "Tab name",
    exact: true,
  });
  await expect(nameInput).toBeFocused();
  await nameInput.fill(renamedTitle);
  await nameInput.press("Enter");

  // Both the open tab and the already-favorited sidebar row update immediately without reload or re-favoriting.
  await expect(threadTab).toContainText(renamedTitle);
  await expect(threadFavorite).toContainText(renamedTitle);
  await expect(threadFavorite).toContainText("#Beta");

  // Closing the tab preserves the renamed title for the favorited thread.
  await page
    .locator(`[data-tab-value="thread:beta:${rootEventId}"]`)
    .locator("..")
    .getByRole("button", { name: /^Close / })
    .click();
  await expect(threadTab).toHaveCount(0);
  await expect(threadFavorite).toContainText(renamedTitle);

  // Navigate to another conversation (#Alpha) and reload: Favorites still shows the renamed title.
  await favorites.locator('button[data-channel-id="alpha"]').click();
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  await expect(threadFavorite).toContainText(renamedTitle);

  await page.reload();
  const reloadedFavorites = page.locator('[data-sidebar-section="starred"]');
  const reloadedThreadFavorite = reloadedFavorites.locator(
    `button[data-favorite-thread-id="${rootEventId}"]`,
  );
  await expect(reloadedThreadFavorite).toBeVisible();
  await expect(reloadedThreadFavorite).toContainText(renamedTitle);
  await expect(reloadedThreadFavorite).toContainText("#Beta");

  // Reopen the favorited thread, clear the custom tab name, and verify fallback to the root message title.
  await reloadedThreadFavorite.click();
  const reopenedTab = page.locator(
    `[role="tab"][data-tab-value="thread:beta:${rootEventId}"]`,
  );
  await expect(reopenedTab).toContainText(renamedTitle);
  await reopenedTab.click({ button: "right" });
  const reopenedMenu = page.getByRole("menu", { name: /^Actions for .* tab$/ });
  await expect(reopenedMenu).toBeFocused();
  await reopenedMenu
    .getByRole("menuitem", { name: "Rename tab", exact: true })
    .click();
  const clearInput = page.getByRole("textbox", {
    name: "Tab name",
    exact: true,
  });
  await expect(clearInput).toBeFocused();
  await clearInput.fill("");
  await clearInput.press("Enter");

  await expect(reloadedThreadFavorite).toContainText(originalTitle);
});

test.describe("nested Favorites layout and per-thread notification badges", () => {
  test.use({
    productionBroker: true,
    savedSidebar: true,
    readState: true,
    threadUnread: true,
    threadUnreadMentions: true,
    historyCounts: { alpha: 3, beta: 2 },
  });

  test("nests under favorited parent channel, shows per-thread notification badge without leaking from other threads, and clears badge on read", async ({
    page,
    app,
  }) => {
    await open(page, app);
    const favorites = page.locator('[data-sidebar-section="starred"]');
    const alphaFavorite = favorites.locator('button[data-channel-id="alpha"]');
    await expect(alphaFavorite).toBeVisible();

    const roots = app.histories
      .get("primary/alpha")
      .filter((row) => row.content.startsWith("Thread root"));
    expect(roots).toHaveLength(2);
    const [root0, root1] = roots;

    // Favorite both Alpha threads (Alpha is already in Favorites -> both nest under Alpha without #Alpha subtitle).
    for (const root of [root0, root1]) {
      const row = page.locator(`[data-message-id="${root.id}"]`).first();
      await expect(row).toBeVisible();
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
          response.ok(),
      );
      await row.click({ button: "right" });
      await page
        .getByRole("menuitem", { name: "Add to Favorites", exact: true })
        .click();
      await saved;
    }

    // Also favorite a Beta thread (Beta is NOT in Favorites -> top-level WITH #Beta subtitle).
    await page.locator('button[data-channel-id="beta"]').click();
    const betaRow = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary beta message 1" })
      .first();
    await expect(betaRow).toBeVisible();
    const betaRootId = await betaRow.getAttribute("data-message-id");
    expect(betaRootId).toMatch(/^[0-9a-f]{64}$/);
    const betaSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
        response.ok(),
    );
    await betaRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Add to Favorites", exact: true })
      .click();
    await betaSaved;

    const fav0 = favorites.locator(
      `button[data-favorite-thread-id="${root0.id}"]`,
    );
    const fav1 = favorites.locator(
      `button[data-favorite-thread-id="${root1.id}"]`,
    );
    const favBeta = favorites.locator(
      `button[data-favorite-thread-id="${betaRootId}"]`,
    );

    // Alpha threads are nested (no #Alpha subtitle); Beta thread is top-level (with #Beta subtitle).
    await expect(
      favorites.locator(
        `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${root0.id}"]`,
      ),
    ).toBeVisible();
    await expect(fav0).not.toContainText("#Alpha");
    await expect(fav1).not.toContainText("#Alpha");
    await expect(favBeta).toContainText("#Beta");
    await expect(
      favorites.locator(
        `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${betaRootId}"]`,
      ),
    ).toHaveCount(0);

    // Both Alpha threads have unread notifications (root0 followed reply, root1 mention),
    // parent #Alpha has its aggregate badge, and Beta thread has NO badge.
    await expect(
      alphaFavorite.locator("[data-channel-needs-you]"),
    ).toBeVisible();
    await expect(fav0.locator("[data-channel-needs-you]")).toBeVisible();
    await expect(fav1.locator("[data-channel-needs-you]")).toBeVisible();
    await expect(favBeta.locator("[data-channel-needs-you]")).toHaveCount(0);

    // Open and read Thread root 0 (including its collapsed unread branch) -> clears root0's badge while keeping root1 and parent #Alpha badged.
    await fav0.click();
    const threadPanel = page.getByRole("complementary", { name: "Thread" });
    await expect(threadPanel.getByText("Unread reply 0")).toBeVisible();
    const expandBranch = threadPanel.getByRole("button", {
      name: /^View 1 reply/,
    });
    if (await expandBranch.isVisible()) {
      await expandBranch.click();
    }
    await threadPanel.getByRole("textbox", { name: "Reply to thread" }).focus();
    await expect(fav0.locator("[data-channel-needs-you]")).toHaveCount(0);
    await expect(fav1.locator("[data-channel-needs-you]")).toBeVisible();
    await expect(
      alphaFavorite.locator("[data-channel-needs-you]"),
    ).toBeVisible();

    // Switch back to #Beta before unstarring #Alpha so #Alpha's channel timeline does not dwell-read root1.
    await page.locator('button[data-channel-id="beta"]').click();

    // Unstar #Alpha -> Alpha threads move to top-level with #Alpha subtitle, and root1 keeps its badge while root0 stays cleared.
    const unstarSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-star") &&
        response.ok(),
    );
    await alphaFavorite.click({ button: "right" });
    const moveTo = page.getByRole("menuitem", { name: "Move to" });
    await expect(moveTo).toBeVisible();
    await moveTo.hover();
    const removeFav = page.getByRole("menuitemradio", { name: /Favorites/ });
    await expect(removeFav).toBeVisible();
    await removeFav.click();
    await unstarSaved;
    await page.keyboard.press("Escape");

    await expect(
      favorites.locator('button[data-channel-id="alpha"]'),
    ).toHaveCount(0);
    await expect(fav0).toContainText("#Alpha");
    await expect(fav1).toContainText("#Alpha");
    await expect(fav0.locator("[data-channel-needs-you]")).toHaveCount(0);
    await expect(fav1.locator("[data-channel-needs-you]")).toBeVisible();

    // A new peer reply in root0 re-badges ONLY root0 (not beta) even in top-level layout.
    app.reply(root0.id);
    await expect(fav0.locator("[data-channel-needs-you]")).toBeVisible();
    await expect(favBeta.locator("[data-channel-needs-you]")).toHaveCount(0);
  });
});

test.describe("Favorites right-click rename, active highlight sync, and right-pane tab Favorites action", () => {
  test.use({
    productionBroker: true,
    savedSidebar: true,
    historyCounts: { alpha: 3, beta: 2 },
  });

  test("renames saved threads via Favorites context menu in top-level and nested layouts, syncs open tabs and persists across reload", async ({
    page,
    app,
  }) => {
    await open(page, app);
    const favorites = page.locator('[data-sidebar-section="starred"]');

    // Open Beta (not in Favorites -> top-level) and favorite a thread.
    await page.locator('button[data-channel-id="beta"]').click();
    const betaRow = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary beta message 1" })
      .first();
    await expect(betaRow).toBeVisible();
    const betaRootId = await betaRow.getAttribute("data-message-id");
    expect(betaRootId).toMatch(/^[0-9a-f]{64}$/);

    const starSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
        response.ok(),
    );
    await betaRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Add to Favorites", exact: true })
      .click();
    await starSaved;

    const topLevelFavorite = favorites.locator(
      `button[data-favorite-thread-id="${betaRootId}"]`,
    );
    await expect(topLevelFavorite).toBeVisible();

    // Open the thread so its right-pane tab is open too.
    await topLevelFavorite.click();
    const betaTab = page.locator(
      `[role="tab"][data-tab-value="thread:beta:${betaRootId}"]`,
    );
    await expect(betaTab).toBeVisible();

    // Right-click the saved thread directly in Favorites and rename it in place.
    await topLevelFavorite.click({ button: "right" });
    const renameItem = page.getByRole("menuitem", {
      name: "Rename",
      exact: true,
    });
    await expect(renameItem).toBeVisible();
    await renameItem.click();
    const renameInput = favorites.getByRole("textbox", {
      name: "Thread name",
      exact: true,
    });
    await expect(renameInput).toBeFocused();
    await renameInput.fill("Beta Launch Spec");
    await renameInput.press("Enter");

    // Both Favorites row (top-level with #Beta) and open right-pane tab update immediately.
    await expect(topLevelFavorite).toContainText("Beta Launch Spec");
    await expect(topLevelFavorite).toContainText("#Beta");
    await expect(betaTab).toContainText("Beta Launch Spec");

    // Now favorite a thread in Alpha (Alpha IS in Favorites -> nested layout).
    await favorites.locator('button[data-channel-id="alpha"]').click();
    const alphaRow = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary alpha message 1" })
      .first();
    await expect(alphaRow).toBeVisible();
    const alphaRootId = await alphaRow.getAttribute("data-message-id");
    expect(alphaRootId).toMatch(/^[0-9a-f]{64}$/);

    const alphaStarSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
        response.ok(),
    );
    await alphaRow.click({ button: "right" });
    await page
      .getByRole("menuitem", { name: "Add to Favorites", exact: true })
      .click();
    await alphaStarSaved;

    const nestedFavorite = favorites.locator(
      `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${alphaRootId}"]`,
    );
    await expect(nestedFavorite).toBeVisible();

    // Escape cancels rename on nested row without changing title.
    await nestedFavorite.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const cancelInput = favorites.getByRole("textbox", {
      name: "Thread name",
      exact: true,
    });
    await expect(cancelInput).toBeFocused();
    await cancelInput.fill("Should Not Save");
    await cancelInput.press("Escape");
    await expect(nestedFavorite).toContainText("primary alpha message 1");

    // Rename nested saved thread and confirm it stays nested without #Alpha subtitle.
    await nestedFavorite.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const nestedInput = favorites.getByRole("textbox", {
      name: "Thread name",
      exact: true,
    });
    await expect(nestedInput).toBeFocused();
    await nestedInput.fill("Alpha Architecture Notes");
    await nestedInput.press("Enter");
    await expect(nestedFavorite).toContainText("Alpha Architecture Notes");
    await expect(nestedFavorite).not.toContainText("#Alpha");

    // Reload and verify both renamed Favorites titles persist.
    await page.reload();
    const reloadedFavorites = page.locator('[data-sidebar-section="starred"]');
    await expect(
      reloadedFavorites.locator(
        `button[data-favorite-thread-id="${betaRootId}"]`,
      ),
    ).toContainText("Beta Launch Spec");
    await expect(
      reloadedFavorites.locator(
        `[data-favorite-thread-row][data-favorite-thread-nested] button[data-favorite-thread-id="${alphaRootId}"]`,
      ),
    ).toContainText("Alpha Architecture Notes");

    // Clearing the custom name from Favorites restores the original root message title.
    const reloadedBeta = reloadedFavorites.locator(
      `button[data-favorite-thread-id="${betaRootId}"]`,
    );
    await reloadedBeta.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const clearInput = reloadedFavorites.getByRole("textbox", {
      name: "Thread name",
      exact: true,
    });
    await expect(clearInput).toBeFocused();
    await clearInput.fill("");
    await clearInput.press("Enter");
    await expect(reloadedBeta).toContainText("primary beta message 1");
  });

  test("keeps Favorites active highlight synced when navigating right-pane thread tabs and lets users favorite/unfavorite from the right-pane tab menu", async ({
    page,
    app,
  }) => {
    await open(page, app);
    const favorites = page.locator('[data-sidebar-section="starred"]');
    const alphaFavorite = favorites.locator('button[data-channel-id="alpha"]');
    await expect(alphaFavorite).toBeVisible();

    // Locate three messages in Alpha (two will be favorited, one stays unfavorited).
    const row1 = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary alpha message 0" })
      .first();
    const row2 = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary alpha message 1" })
      .first();
    const row3 = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary alpha message 2" })
      .first();
    await expect(row1).toBeVisible();
    await expect(row2).toBeVisible();
    await expect(row3).toBeVisible();
    const id1 = (await row1.getAttribute("data-message-id")) ?? "";
    const id2 = (await row2.getAttribute("data-message-id")) ?? "";
    const id3 = (await row3.getAttribute("data-message-id")) ?? "";

    // Open threads 1, 2, and 3 in the right panel via message context menu -> Reply.
    for (const row of [row1, row2, row3]) {
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
    }
    const tab1 = page.locator(
      `[role="tab"][data-tab-value="thread:alpha:${id1}"]`,
    );
    const tab2 = page.locator(
      `[role="tab"][data-tab-value="thread:alpha:${id2}"]`,
    );
    const tab3 = page.locator(
      `[role="tab"][data-tab-value="thread:alpha:${id3}"]`,
    );
    await expect(tab1).toBeVisible();
    await expect(tab2).toBeVisible();
    await expect(tab3).toBeVisible();

    // Add thread 1 and thread 2 to Favorites directly from the right-pane tab context menu!
    for (const tab of [tab1, tab2]) {
      const saved = page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
          response.ok(),
      );
      await tab.click({ button: "right" });
      const menu = page.getByRole("menu", { name: /^Actions for .* tab$/ });
      await expect(
        menu.getByRole("menuitem", { name: "Rename tab", exact: true }),
      ).toBeVisible();
      const addFav = menu.getByRole("menuitem", {
        name: "Add to Favorites",
        exact: true,
      });
      await expect(addFav).toBeVisible();
      await addFav.click();
      await saved;
    }

    const fav1 = favorites.locator(`button[data-favorite-thread-id="${id1}"]`);
    const fav2 = favorites.locator(`button[data-favorite-thread-id="${id2}"]`);
    await expect(fav1).toBeVisible();
    await expect(fav2).toBeVisible();

    // Currently thread 3 (unfavorited) is selected in the right pane -> neither fav1 nor fav2 is highlighted, #Alpha IS highlighted.
    await expect(fav1).not.toHaveAttribute("aria-current", "page");
    await expect(fav2).not.toHaveAttribute("aria-current", "page");
    await expect(alphaFavorite).toHaveAttribute("aria-current", "page");

    // Click thread 1's tab in the right panel -> fav1 highlights immediately, parent #Alpha is not double-highlighted.
    await tab1.click();
    await expect(fav1).toHaveAttribute("aria-current", "page");
    await expect(fav2).not.toHaveAttribute("aria-current", "page");
    await expect(alphaFavorite).not.toHaveAttribute("aria-current", "page");

    // Switch to thread 2's tab in the right panel -> highlight moves from fav1 to fav2 (no stale highlight!).
    await tab2.click();
    await expect(fav2).toHaveAttribute("aria-current", "page");
    await expect(fav1).not.toHaveAttribute("aria-current", "page");
    await expect(alphaFavorite).not.toHaveAttribute("aria-current", "page");

    // Switch to unfavorited thread 3's tab in the right panel -> saved thread highlight clears, parent #Alpha highlights again.
    await tab3.click();
    await expect(fav1).not.toHaveAttribute("aria-current", "page");
    await expect(fav2).not.toHaveAttribute("aria-current", "page");
    await expect(alphaFavorite).toHaveAttribute("aria-current", "page");

    // Switch back to thread 2, then close thread 2's tab -> highlight moves to adjacent thread tab (or clears cleanly).
    await tab2.click();
    await expect(fav2).toHaveAttribute("aria-current", "page");

    // Right-click thread 2's tab -> now shows Remove from Favorites alongside Rename tab.
    const removed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
        response.ok(),
    );
    await tab2.click({ button: "right" });
    const menu2 = page.getByRole("menu", { name: /^Actions for .* tab$/ });
    await expect(
      menu2.getByRole("menuitem", { name: "Rename tab", exact: true }),
    ).toBeVisible();
    await menu2
      .getByRole("menuitem", { name: "Remove from Favorites", exact: true })
      .click();
    await removed;
    await expect(fav2).toHaveCount(0);

    // Switch to thread 1 -> fav1 highlighted; close the right panel -> fav1 highlight clears and #Alpha highlights.
    await tab1.click();
    await expect(fav1).toHaveAttribute("aria-current", "page");
    await page.getByRole("button", { name: "Toggle tab pane" }).click();
    await expect(fav1).not.toHaveAttribute("aria-current", "page");
    await expect(alphaFavorite).toHaveAttribute("aria-current", "page");

    // Verify top-level saved thread highlight sync in #Beta (parent not in Favorites).
    await page.locator('button[data-channel-id="beta"]').click();
    const betaRow0 = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary beta message 0" })
      .first();
    const betaRow1 = page
      .locator("[data-message-id]")
      .filter({ hasText: "primary beta message 1" })
      .first();
    await expect(betaRow0).toBeVisible();
    await expect(betaRow1).toBeVisible();
    const betaId0 = (await betaRow0.getAttribute("data-message-id")) ?? "";
    const betaId1 = (await betaRow1.getAttribute("data-message-id")) ?? "";
    for (const row of [betaRow0, betaRow1]) {
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
    }
    const betaTab0 = page.locator(
      `[role="tab"][data-tab-value="thread:beta:${betaId0}"]`,
    );
    const betaTab1 = page.locator(
      `[role="tab"][data-tab-value="thread:beta:${betaId1}"]`,
    );
    await expect(betaTab0).toBeVisible();
    await expect(betaTab1).toBeVisible();
    const betaSaved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.endsWith("/sidebar-thread-star") &&
        response.ok(),
    );
    await betaTab0.click({ button: "right" });
    await page
      .getByRole("menu", { name: /^Actions for .* tab$/ })
      .getByRole("menuitem", { name: "Add to Favorites", exact: true })
      .click();
    await betaSaved;
    const favBeta0 = favorites.locator(
      `button[data-favorite-thread-id="${betaId0}"]`,
    );
    await expect(favBeta0).toBeVisible();
    await expect(favBeta0).toContainText("#Beta");
    // betaTab1 (unfavorited) is active -> favBeta0 is not highlighted; click betaTab0 -> favBeta0 highlights.
    await expect(favBeta0).not.toHaveAttribute("aria-current", "page");
    await betaTab0.click();
    await expect(favBeta0).toHaveAttribute("aria-current", "page");
    await betaTab1.click();
    await expect(favBeta0).not.toHaveAttribute("aria-current", "page");
  });
});
