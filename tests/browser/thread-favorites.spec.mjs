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
  await expect(
    favorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();

  // Reload and verify both conversation favorites (channel-stars) and thread favorite (thread-stars) persist from relay sync.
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
  await expect(reloadedThreadFavorite).toContainText("#Beta");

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
