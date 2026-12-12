import { expect, test } from "@playwright/test";
import { login, openNewProjectDialog } from "./helpers";

test("an Owner enables the Log, and updates land on one day page", async ({
  page,
}) => {
  await login(page, "owner@weaver.local");
  await openNewProjectDialog(page);
  await page
    .getByRole("dialog", { name: "New project" })
    .getByLabel("Name")
    .fill("Log E2E");
  await page.getByRole("button", { name: "Create", exact: true }).click();
  await page.waitForURL(/\/projects\/[0-9a-f-]{36}\/settings$/);

  const sections = page.getByRole("list", { name: "Log E2E sections" });
  const logLink = sections.getByRole("link", { name: "Log", exact: true });
  await expect(logLink).toHaveCount(0);
  await page.getByRole("button", { name: "Enable log", exact: true }).click();
  await expect(page.getByText("Log enabled", { exact: true })).toBeVisible();
  // Nothing to save until an option differs.
  await expect(
    page
      .getByRole("group", { name: "Log options" })
      .getByRole("button", { name: "Save", exact: true }),
  ).toBeDisabled();

  await logLink.click();
  await expect(
    page.getByRole("heading", { name: "Log", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "breadcrumb" })
      .getByText("Log", { exact: true }),
  ).toBeVisible();

  const update = page.getByRole("textbox", { name: "Update", exact: true });
  const add = page.getByRole("button", { name: "Add to log", exact: true });
  await update.fill("- deploy\n  - [api]: restarted");
  await update.press("ControlOrMeta+Enter");
  const dayLink = page.getByRole("link", { name: /^Log \d{4}-\d{2}-\d{2}$/ });
  await expect(dayLink).toBeVisible();
  await expect(update).toHaveValue("");

  // The field keeps focus, so the next update needs no click.
  await expect(update).toBeFocused();
  await page.keyboard.type("Second update");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(update).toHaveValue("");

  const tooLong = "x".repeat(20_001);
  await update.fill(tooLong);
  await expect(
    page.getByText(/The update is 1 character too long/),
  ).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(update).toHaveValue(tooLong);
  await update.fill("");

  await dayLink.click();
  await expect(
    page.getByRole("textbox", { name: "Document title" }),
  ).toHaveValue(/^Log \d{4}-\d{2}-\d{2}$/);
  const content = page.getByRole("textbox", { name: "Document content" });
  await expect(content).toContainText("[api]: restarted");
  await expect(content).toContainText("Second update");
  await expect(
    content.getByRole("heading", { name: /^\d{2}:\d{2}$/ }),
  ).toHaveCount(2);
});
