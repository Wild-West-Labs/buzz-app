import { expect, test } from "./fixture.mjs";
import { open } from "./timeline.mjs";

test.use({
  productionBroker: true,
  savedSidebar: true,
  savedSidebarStars: ["beta"],
  historyCounts: { alpha: 2, beta: 1 },
});

test("adds an individual thread to Favorites via context menu, navigates to it across reload, and removes it while preserving conversation favorites", async ({
  page,
  app,
}) => {
  await open(page, app);
  const favorites = page.locator('[data-sidebar-section="starred"]');

  // Existing conversation favorite is shown in Favorites.
  await expect(
    favorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();

  // Right-click a message in Alpha and add its thread to Favorites.
  const messageRow = page
    .locator("[data-message-id]")
    .filter({ hasText: "primary alpha message 1" })
    .first();
  await expect(messageRow).toBeVisible();
  const rootEventId = await messageRow.getAttribute("data-message-id");
  expect(rootEventId).toMatch(/^[0-9a-f]{64}$/);
  const messageText = "primary alpha message 1";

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
  await expect(threadFavorite).toContainText("#Alpha");
  await expect(
    favorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();

  // Navigate away to Beta, then click the favorited thread to jump directly into the thread.
  await favorites.locator('button[data-channel-id="beta"]').click();
  await expect(page.locator("[data-message-id]").first()).toBeVisible();

  await threadFavorite.click();
  await expect(
    page.getByRole("complementary", { name: "Thread" }),
  ).toBeVisible();
  await expect(
    page.getByRole("complementary", { name: "Thread" }).getByText(messageText),
  ).toBeVisible();
  await expect(threadFavorite).toHaveAttribute("aria-current", "page");

  // Reload and verify both conversation and thread favorites persist from relay sync.
  await page.reload();
  const reloadedFavorites = page.locator('[data-sidebar-section="starred"]');
  await expect(
    reloadedFavorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();
  const reloadedThreadFavorite = reloadedFavorites.locator(
    `button[data-favorite-thread-id="${rootEventId}"]`,
  );
  await expect(reloadedThreadFavorite).toBeVisible();
  await expect(reloadedThreadFavorite).toContainText(messageText);
  await expect(reloadedThreadFavorite).toContainText("#Alpha");

  // Remove the thread favorite from the Favorites sidebar context menu; Beta stays favorited.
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
    reloadedFavorites.locator('button[data-channel-id="beta"]'),
  ).toBeVisible();
});
