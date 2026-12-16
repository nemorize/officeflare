import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fixture } from "./ai-fixture.mjs";

async function browserFixture(t, options = {}, actor = "alice") {
  const f = await fixture(t, { assets: true, ...options });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 1024 },
  });
  t.after(() => context.close());
  const page = await context.newPage(),
    errors = [],
    origin = (await f.mf.ready).origin;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(origin + "/login");
  await page.locator("input[type=email]").fill(actor + "@office.test");
  await page.locator("input[type=password]").fill("a long password for calendar integration tests");
  await page.locator("button[type=submit]").click();
  await page.waitForURL((url) => url.pathname !== "/login");
  return { ...f, browser, context, page, origin, errors };
}
async function choose(page, label, option) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
async function mutation(page, suffix, action) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (response) => response.url().endsWith(suffix) && response.request().method() !== "GET",
    ),
    action(),
  ]);
  assert.ok(response.ok(), `${response.status()} ${await response.text()}`);
  return response.json().catch(() => null);
}
test(
  "AI console configures providers and credentials together and orders provider models on a separate screen",
  { timeout: 90000 },
  async (t) => {
    const f = await browserFixture(t, { configure: false }, "admin"),
      { page, origin } = f;
    await page.goto(origin + "/console/ai/providers");
    await page.getByRole("button", { name: "Add provider", exact: true }).click();
    await page.waitForURL("**/console/ai/providers/new");
    const editor = page.locator(".console-detail-page");
    await editor.getByRole("heading", { name: "Add provider", exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await editor.getByRole("textbox", { name: "Name", exact: true }).fill("UI provider");
    await editor.getByRole("textbox", { name: "Identifier", exact: true }).fill("ui-provider");
    await editor
      .getByRole("textbox", { name: "API base URL", exact: true })
      .fill("https://provider.example/v1");
    await editor.getByLabel("API key", { exact: true }).fill("fixture-provider-key");
    const { item: createdProvider } = await mutation(page, "/api/ai/admin/provider-configs", () =>
      editor.getByRole("button", { name: "Add provider", exact: true }).click(),
    );
    await page.waitForURL(`**/console/ai/providers/${createdProvider.id}`);
    assert.ok(createdProvider.accounts[0].has_secret);
    assert.ok(!(await page.locator("body").textContent()).includes("fixture-provider-key"));
    await page.reload();
    assert.equal(await editor.getByLabel("API key", { exact: true }).inputValue(), "");
    await editor.getByRole("textbox", { name: "Name", exact: true }).fill("UI provider updated");
    const { item: provider } = await mutation(page, `/provider-configs/${createdProvider.id}`, () =>
      editor.getByRole("button", { name: "Save changes", exact: true }).click(),
    );
    await editor.getByRole("heading", { name: "UI provider updated", exact: true }).waitFor();
    assert.ok(page.url().endsWith("/console/ai/providers/" + provider.id));
    await page.route("**/api/ai/admin/provider-configs/*/models", async (route) =>
      route.fulfill({
        json: {
          models: [
            {
              id: "fixture-ui-model",
              name: "UI provider model",
              context_tokens: 131072,
              max_output_tokens: 8192,
              pricing: { input: 2500000, output: 10000000 },
            },
          ],
          next_cursor: null,
        },
      }),
    );
    await page.goto(origin + "/console/ai/models");
    await page.getByRole("button", { name: "Add model", exact: true }).click();
    await page.waitForURL("**/console/ai/models/new");
    await editor.getByRole("heading", { name: "Add model", exact: true }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await editor.getByRole("textbox", { name: "Identifier", exact: true }).fill("ui-model");
    await editor.getByRole("textbox", { name: "Name", exact: true }).fill("UI model");
    await choose(page, "AI provider", provider.name);
    await choose(page, "Available provider models", "UI provider model (fixture-ui-model)");
    const limits = editor.locator("section").filter({
      has: page.getByRole("heading", { name: "Model capabilities and limits", exact: true }),
    });
    await limits
      .getByRole("spinbutton", { name: "Maximum context (tokens)", exact: true })
      .fill("65536");
    await limits
      .getByRole("spinbutton", { name: "Maximum output tokens", exact: true })
      .fill("4096");
    await editor.getByText("Advanced settings", { exact: true }).click();
    await editor.getByRole("checkbox", { name: "High", exact: true }).check();
    await choose(page, "Default reasoning level", "High");
    await editor.getByText("Advanced settings", { exact: true }).click();
    await editor
      .getByRole("checkbox", { name: "The model's usage bounds are verified", exact: true })
      .check();
    assert.equal(
      await editor
        .getByRole("spinbutton", { name: "Input price (USD / 1M tokens)", exact: true })
        .inputValue(),
      "2.5",
    );
    await editor.getByRole("button", { name: "Add provider", exact: true }).click();
    const second = editor.locator(".ai-config-record").nth(1);
    await second.getByRole("combobox", { name: "AI provider", exact: true }).click();
    await page.getByRole("option", { name: provider.name, exact: true }).click();
    await second.getByRole("combobox", { name: "Available provider models", exact: true }).click();
    await page.getByRole("option", { name: "Enter a model ID", exact: true }).click();
    await second
      .getByRole("textbox", { name: "Provider model ID", exact: true })
      .fill("second-provider-model");
    await second
      .getByRole("spinbutton", { name: "Input price (USD / 1M tokens)", exact: true })
      .fill("0");
    await second
      .getByRole("spinbutton", { name: "Output price (USD / 1M tokens)", exact: true })
      .fill("0");
    await second
      .getByRole("checkbox", { name: "The model's usage bounds are verified", exact: true })
      .check();
    await second.getByRole("button", { name: "Move provider up", exact: true }).click();
    assert.equal(
      await editor
        .locator(".ai-config-record")
        .first()
        .getByRole("textbox", { name: "Provider model ID", exact: true })
        .inputValue(),
      "second-provider-model",
    );
    if (process.env.AI_UI_CAPTURE_DIR)
      await page.screenshot({
        path: process.env.AI_UI_CAPTURE_DIR + "/model-providers-desktop.png",
      });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.AI_UI_CAPTURE_DIR)
      await page.screenshot({
        path: process.env.AI_UI_CAPTURE_DIR + "/model-providers-mobile.png",
      });
    const { item: model } = await mutation(page, "/api/ai/admin/model-configs", () =>
      editor.getByRole("button", { name: "Add model", exact: true }).click(),
    );
    await page.waitForURL(`**/console/ai/models/${model.id}`);
    assert.deepEqual(
      model.providers.map((source) => source.provider_model_id),
      ["second-provider-model", "fixture-ui-model"],
    );
    assert.deepEqual(model.capabilities, {
      context_tokens: 65536,
      max_output_tokens: 4096,
      default_reasoning_effort: "high",
    });
    assert.deepEqual(model.providers[1].reasoning_levels, ["high"]);
    assert.ok((await f.admin("/model-configs")).items.some((item) => item.name === "UI model"));
    await page.setViewportSize({ width: 1440, height: 1024 });
    await page.goto(origin + "/console/ai/models/" + model.id);
    assert.equal(
      await editor.getByRole("textbox", { name: "Name", exact: true }).inputValue(),
      "UI model",
    );
    assert.equal(
      await limits
        .getByRole("spinbutton", { name: "Maximum context (tokens)", exact: true })
        .inputValue(),
      "65536",
    );
    assert.equal(
      await limits
        .getByRole("combobox", { name: "Default reasoning level", exact: true })
        .textContent(),
      "High",
    );
    assert.equal(await page.getByRole("dialog").count(), 0);
    await editor.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.waitForURL("**/console/ai/models");
    await page.goto(origin + "/console/ai/accounts");
    await page.waitForURL("**/console/ai/providers");
    assert.equal(
      await page.getByRole("tab", { name: "Provider accounts", exact: true }).count(),
      0,
    );
    assert.deepEqual(f.errors, []);
  },
);

test(
  "AI user limit screens preserve explicit zero limits and enforce read-only console access",
  { timeout: 60000 },
  async (t) => {
    const f = await browserFixture(t, {}, "admin"),
      { page, origin } = f;
    await page.goto(origin + "/console/ai/quotas");
    await choose(page, "User", "alice@office.test");
    await page.getByRole("button", { name: "Add limit", exact: true }).click();
    await page.getByRole("spinbutton", { name: "Limit", exact: true }).fill("0");
    await mutation(page, "/users/alice/quota", () =>
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    );
    const quota = await f.admin("/users/alice/quota");
    assert.equal(quota.overrides[0].limit_value, 0);
    assert.equal(quota.overrides[0].metric, "invocations");
    await page.reload();
    await choose(page, "User", "alice@office.test");
    assert.equal(
      await page.getByRole("spinbutton", { name: "Limit", exact: true }).inputValue(),
      "0",
    );
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
    );
    if (process.env.AI_UI_CAPTURE_DIR)
      await page.screenshot({
        path: process.env.AI_UI_CAPTURE_DIR + "/console-mobile.png",
        fullPage: true,
      });
    await f.db
      .prepare(
        "INSERT INTO roles(id,key,label) VALUES('ai-quota-viewer','ai-quota-viewer','AI quota viewer')",
      )
      .run();
    for (const permission of ["console.access", "admin.ai.quotas.read"])
      await f.db
        .prepare("INSERT INTO role_permissions(role_id,permission_key) VALUES('ai-quota-viewer',?)")
        .bind(permission)
        .run();
    await f.db
      .prepare("INSERT INTO user_roles(user_id,role_id) VALUES('bob','ai-quota-viewer')")
      .run();
    const context = await f.browser.newContext({ locale: "en-US" });
    t.after(() => context.close());
    const viewer = await context.newPage();
    await viewer.goto(origin + "/login");
    await viewer.locator("input[type=email]").fill("bob@office.test");
    await viewer
      .locator("input[type=password]")
      .fill("a long password for calendar integration tests");
    await viewer.locator("button[type=submit]").click();
    await viewer.waitForURL((url) => url.pathname !== "/login");
    await viewer.goto(origin + "/console/ai/quotas");
    await choose(viewer, "User", "alice@office.test");
    await viewer.getByText("Individual overrides", { exact: true }).waitFor();
    assert.equal(
      await viewer.getByRole("button", { name: "Save changes", exact: true }).count(),
      0,
    );
    assert.equal(await viewer.getByRole("button", { name: "Add limit", exact: true }).count(), 0);
    await f.call("/api/ai/admin/users/alice/quota", {
      actor: "bob",
      method: "PUT",
      data: { version: quota.subject.version, overrides: [] },
      expected: 403,
    });
    await viewer.goto(origin + "/console/ai/providers/new");
    await viewer.getByRole("heading", { name: "Access restricted", exact: true }).waitFor();
    assert.equal(await viewer.locator(".console-form").count(), 0);
    assert.deepEqual(f.errors, []);
  },
);
