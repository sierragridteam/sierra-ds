import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { gunzipSync } from "node:zlib";

type Sent = { event: string; properties: Record<string, unknown> };

/** Answer the event endpoint ourselves and keep what the page sent to it. */
async function record(page: Page): Promise<{ events: Sent[]; foreign: string[] }> {
  const events: Sent[] = [];
  const foreign: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.hostname !== "127.0.0.1") foreign.push(request.url());
  });
  await page.route("**/ingest/**", async (route) => {
    const request = route.request();
    const raw = request.postDataBuffer();
    if (raw) {
      const text = raw[0] === 0x1f && raw[1] === 0x8b
        ? gunzipSync(raw).toString("utf8")
        : raw.toString("utf8");
      const body = JSON.parse(text);
      for (const item of Array.isArray(body) ? body : (body.batch ?? [body])) events.push(item);
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: '{"status":1}' });
  });
  return { events, foreign };
}

const named = (events: Sent[], name: string) => events.filter((event) => event.event === name);
const panel = (page: Page) => page.getByRole("region", { name: "Cookies" });
const stored = (page: Page) =>
  page.evaluate(() => ({ cookie: document.cookie, local: Object.keys(localStorage), session: Object.keys(sessionStorage) }));

test("before a choice the visit is counted with nothing stored on the device", async ({ page }) => {
  const { events, foreign } = await record(page);
  await page.goto("/compat/analytics/?token_hash=secret&view=list#access_token=secret");
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => named(events, "$pageview").length).toBe(1);
  const [view] = named(events, "$pageview");
  expect(view.properties.site).toBe("demo");
  expect(view.properties.$current_url).toBe("http://127.0.0.1:4329/compat/analytics/?view=list");
  expect(view.properties.$cookieless_mode).toBe(true);
  expect(JSON.stringify(events)).not.toContain("secret");
  const state = await stored(page);
  expect(state.cookie).toBe("");
  expect(state.local.filter((key) => key !== "sierra-theme")).toEqual([]);
  expect(state.session).toEqual([]);
  expect(foreign).toEqual([]);
  const results = await new AxeBuilder({ page }).include(".consent").analyze();
  expect(results.violations).toEqual([]);
});

test("declining keeps counting without cookies and remembers the answer", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "No cookies" }).click();
  await expect(panel(page)).toBeHidden();
  expect((await stored(page)).cookie).toMatch(/^sierra_analytics_consent=0(;|$)/);
  await page.reload();
  await expect.poll(() => named(events, "$pageview").length).toBe(2);
  await expect(panel(page)).toBeHidden();
  for (const view of named(events, "$pageview")) expect(view.properties.$cookieless_mode).toBe(true);
  const state = await stored(page);
  expect(state.cookie).not.toContain("ph_");
  expect(state.local.filter((key) => key !== "sierra-theme")).toEqual([]);
});

test("allowing sets the cookies, and the question can be asked again", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await expect(panel(page)).toBeHidden();
  await expect.poll(async () => (await stored(page)).cookie).toContain("ph_phc_demo_posthog");
  expect((await stored(page)).cookie).toContain("sierra_analytics_consent=1");
  await page.reload();
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => named(events, "$pageview").at(-1)?.properties.$cookieless_mode).toBeFalsy();
  expect(named(events, "$pageview").at(-1)?.properties.distinct_id).toBeTruthy();

  await page.getByRole("button", { name: "Cookies" }).click();
  await expect(panel(page).getByRole("button", { name: "Allow" })).toBeFocused();
  await panel(page).getByRole("button", { name: "No cookies" }).click();
  await expect.poll(async () => (await stored(page)).cookie).toMatch(/sierra_analytics_consent=0/);
});

test("a member is named only with cookies allowed, and sign-out keeps the choice", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await expect(panel(page)).toBeVisible();
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForTimeout(500);
  expect(named(events, "$identify")).toEqual([]);
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => named(events, "$identify").length).toBe(1);
  expect(named(events, "$identify")[0].properties.distinct_id).toBe("member-1");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.reload();
  await expect(panel(page)).toBeHidden();
  expect((await stored(page)).cookie).toContain("sierra_analytics_consent=1");
  await expect.poll(() => named(events, "$pageview").at(-1)?.properties.distinct_id).not.toBe("member-1");
});

test("an uncaught error is reported", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await expect(panel(page)).toBeVisible();
  await page.getByRole("button", { name: "Throw" }).click();
  await expect.poll(() => named(events, "$exception").length).toBe(1);
  expect(JSON.stringify(named(events, "$exception")[0].properties)).toContain("demo failure");
});

test("a page without a key renders no question and sends nothing", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/");
  await expect(page.locator("sierra-analytics")).toHaveCount(0);
  await page.waitForTimeout(500);
  expect(events).toEqual([]);
});
