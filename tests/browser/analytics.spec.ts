import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { gunzipSync } from "node:zlib";

type Sent = { event: string; properties: Record<string, unknown> };

/** Answer the event endpoint ourselves and keep what the page sent to it. */
async function record(page: Page): Promise<{ events: Sent[]; requests: string[] }> {
  const events: Sent[] = [];
  // Everything the page asks for, as "METHOD origin/path".
  const requests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    requests.push(`${request.method()} ${url.origin}${url.pathname}`);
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
  return { events, requests };
}

const ORIGIN = "http://127.0.0.1:4329";
const named = (events: Sent[], name: string) => events.filter((event) => event.event === name);
const panel = (page: Page) => page.getByRole("region", { name: "Cookies" });
const stored = (page: Page) =>
  page.evaluate(() => ({
    cookies: document.cookie.split("; ").filter(Boolean).map((pair) => pair.split("=")[0]).sort(),
    cookie: document.cookie,
    local: Object.keys(localStorage).filter((key) => key !== "sierra-theme"),
    session: Object.keys(sessionStorage),
    all: document.cookie + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
  }));
/** Requests that left the page's origin or were not an event post: there must be none. */
const stray = (requests: string[]) =>
  requests.filter((request) => !request.includes(` ${ORIGIN}/`) || (request.includes("/ingest/") && request !== `POST ${ORIGIN}/ingest/e/`));
/**
 * Events leave in batches every few seconds. A marker recorded now travels in the same queue as
 * anything recorded before it, so once it has arrived, "was X sent?" has its answer.
 */
async function flush(page: Page, events: Sent[]) {
  const before = named(events, "mark").length;
  await page.getByRole("button", { name: "Mark" }).click();
  await expect.poll(() => named(events, "mark").length, { timeout: 15_000 }).toBe(before + 1);
}

test("before a choice the visit is counted and nothing is kept on the device", async ({ page }) => {
  const { events, requests } = await record(page);
  await page.goto("/compat/analytics/?token_hash=secret&view=list#access_token=secret");
  await expect(panel(page)).toBeVisible();
  await expect.poll(() => named(events, "$pageview").length).toBe(1);
  const [view] = named(events, "$pageview");
  expect(view.properties.site).toBe("demo");
  // PostHog masks the page's own address before our scrub sees it.
  expect(view.properties.$current_url).toBe(`${ORIGIN}/compat/analytics/?token_hash=<masked>&view=list`);
  expect(view.properties.$cookieless_mode).toBe(true);
  await flush(page, events);
  const state = await stored(page);
  expect(state.cookies).toEqual([]);
  expect(state.local).toEqual([]);
  expect(state.session).toEqual([]);
  expect(stray(requests)).toEqual([]);
  const results = await new AxeBuilder({ page }).include(".consent").analyze();
  expect(results.violations).toEqual([]);
});

test("a credential in a link, a navigation or an error message is never sent or kept", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/?code=secret");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await page.getByRole("button", { name: "Reject" }).click();
  await page.getByRole("link", { name: "Next page" }).click();
  await expect(page.getByRole("heading", { name: "Next" })).toBeVisible();
  // The navigation was the router's: the page was not reloaded, and it is counted.
  await expect.poll(() => named(events, "$pageview").at(-1)?.properties.$current_url).toBe(
    `${ORIGIN}/compat/analytics-next/?token_hash=<masked>&view=list`,
  );
  await expect
    .poll(() => named(events, "$exception").some((event) => JSON.stringify(event).includes("fetch failed for")), { timeout: 15_000 })
    .toBe(true);
  expect(named(events, "$autocapture").length).toBeGreaterThan(0);
  expect(JSON.stringify(named(events, "$autocapture"))).toContain("token_hash=&view=list");
  expect(JSON.stringify(events)).not.toContain("secret");
  expect((await stored(page)).all).not.toContain("secret");
  // The control on the swapped-in page is revealed and the question is not asked again.
  await expect(page.getByRole("button", { name: "Cookies" })).toBeVisible();
  await expect(panel(page)).toBeHidden();
});

test("declining keeps counting, with only the answer kept", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "No cookies" }).click();
  await expect(panel(page)).toBeHidden();
  await page.reload();
  await expect.poll(() => named(events, "$pageview").length).toBe(2);
  await expect(panel(page)).toBeHidden();
  await flush(page, events);
  for (const view of named(events, "$pageview")) expect(view.properties.$cookieless_mode).toBe(true);
  const state = await stored(page);
  expect(state.cookies).toEqual(["sierra_analytics_consent", "sierra_analytics_consent_out_at"]);
  expect(state.cookie).toContain("sierra_analytics_consent=0");
  expect(state.local).toEqual([]);
  expect(state.session).toEqual([]);
});

test("allowing sets the cookies; asking again and declining removes them", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await expect(panel(page)).toBeHidden();
  await expect.poll(async () => (await stored(page)).cookies).toContain("ph_phc_demo_posthog");
  expect((await stored(page)).cookie).toContain("sierra_analytics_consent=1");
  await page.reload();
  await expect(panel(page)).toBeHidden();
  await expect.poll(() => named(events, "$pageview").length).toBe(2);
  const view = named(events, "$pageview").at(-1)!;
  expect(view.properties.$cookieless_mode).toBeFalsy();
  expect(String(view.properties.distinct_id)).toMatch(/^[0-9a-f-]{36}$/);

  const opener = page.getByRole("button", { name: "Cookies" });
  await opener.click();
  await expect(panel(page).getByRole("button", { name: "Allow" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeHidden();
  await expect(opener).toBeFocused();
  await flush(page, events);
  const state = await stored(page);
  expect(state.cookies).toEqual(["sierra_analytics_consent", "sierra_analytics_consent_out_at"]);
  expect(state.cookie).toContain("sierra_analytics_consent=0");
  expect(state.local).toEqual([]);
  expect(state.session).toEqual([]);
  expect(named(events, "mark").at(-1)?.properties.$cookieless_mode).toBe(true);
});

test("a member is named only with cookies allowed, and sign-out keeps the choice", async ({ page }) => {
  const { events } = await record(page);
  // Named as the page loads, with no choice made: nothing may tie the visit to them.
  await page.goto("/compat/analytics/?member");
  await expect(panel(page)).toBeVisible();
  await flush(page, events);
  expect(named(events, "$identify")).toEqual([]);
  expect(JSON.stringify(events)).not.toContain("member-1");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => named(events, "$identify").length).toBe(1);
  expect(named(events, "$identify")[0].properties.distinct_id).toBe("member-1");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator("body[data-signed-out]")).toBeAttached();
  await page.goto("/compat/analytics/");
  await expect(panel(page)).toBeHidden();
  expect((await stored(page)).cookie).toContain("sierra_analytics_consent=1");
  await flush(page, events);
  const last = named(events, "mark").at(-1)!;
  expect(last.properties.distinct_id).not.toBe("member-1");
  expect(last.properties.$cookieless_mode).toBeFalsy();
});

test("a returning member who allowed cookies is named as the page loads", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await page.goto("/compat/analytics/?member");
  await expect.poll(() => named(events, "$identify").length).toBe(1);
  expect(named(events, "$identify")[0].properties.distinct_id).toBe("member-1");
});

test("what the browser keeps is scrubbed too: the entry address and the referrer", async ({ page }) => {
  const { events } = await record(page);
  // As after a sign-in link: the page before had the credential in its address.
  await page.goto("/compat/analytics/?Token_Hash=SECa&reset_password=SECb&next=%2Fcb%3Fcode%3DSECc&who=jane%40x.org", {
    referer: `${ORIGIN}/auth/callback?code=SECd&x=1`,
  });
  expect(await page.evaluate(() => document.referrer)).toContain("SECd");
  await panel(page).getByRole("button", { name: "Allow" }).click();
  await expect.poll(async () => (await stored(page)).cookies).toContain("ph_phc_demo_posthog");
  await flush(page, events);
  for (const kept of [(await stored(page)).all, JSON.stringify(events)]) {
    expect(decodeURIComponent(kept)).not.toMatch(/SEC[a-d]|jane/);
  }
  expect(JSON.stringify(events)).toContain("/auth/callback?code=&x=1");
  await page.reload();
  await flush(page, events);
  expect(decodeURIComponent((await stored(page)).all)).not.toMatch(/SEC[a-d]|jane/);
});

// PostHog treats localhost and 127.0.0.1 as its own developer and records an event while it starts,
// which changes when it writes what it keeps. A visitor's order of events needs another hostname:
// serve the same site under one.
const ELSEWHERE = "http://grid.test:4329";
async function serveElsewhere(page: Page) {
  await page.route(`${ELSEWHERE}/**`, async (route) => {
    const url = route.request().url();
    if (new URL(url).pathname.startsWith("/ingest/")) return route.fallback();
    const response = await route.fetch({ url: url.replace(ELSEWHERE, ORIGIN) });
    await route.fulfill({ response });
  });
}

test("a visitor who allowed cookies earlier: what a later page, a sign-out and a new session keep is scrubbed", async ({ context }) => {
  const first = await context.newPage();
  const { events } = await record(first);
  await serveElsewhere(first);
  await first.goto(`${ELSEWHERE}/compat/analytics/`);
  await panel(first).getByRole("button", { name: "Allow" }).click();
  await expect.poll(async () => (await stored(first)).cookies).toContain("ph_phc_demo_posthog");
  await first.close();

  // Later, a sign-in link: the page before carried the credential, and so does this one.
  const page = await context.newPage();
  const later = await record(page);
  await serveElsewhere(page);
  await page.goto(`${ELSEWHERE}/compat/analytics/?member&reset_password=SECb&who=jane%40x.org`, {
    referer: `${ELSEWHERE}/auth/callback?code=SECd&x=1`,
  });
  expect(await page.evaluate(() => document.referrer)).toContain("SECd");
  await expect(panel(page)).toBeHidden();
  await flush(page, later.events);
  expect(named(later.events, "$pageview")).toHaveLength(1);
  expect(named(later.events, "$identify")).toHaveLength(1);
  const clean = async () => {
    const kept = decodeURIComponent((await stored(page)).all);
    expect(kept).not.toMatch(/SEC[bd]|jane/);
    expect(decodeURIComponent(JSON.stringify([...events, ...later.events]))).not.toMatch(/SEC[bd]|jane/);
    return kept;
  };
  // The identity is kept as given, and only that.
  expect(await clean()).toContain("member-1");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator("body[data-signed-out]")).toBeAttached();
  await flush(page, later.events);
  expect(await clean()).not.toContain("member-1");

  // Forty minutes idle: PostHog starts a new session on the next event and writes its entry again.
  await page.clock.install();
  await page.clock.fastForward("40:00");
  await flush(page, later.events);
  const [beforeIdle, afterIdle] = named(later.events, "mark").slice(-2).map((event) => event.properties.$session_id);
  expect(afterIdle).not.toBe(beforeIdle);
  await clean();
});

test("an uncaught error and an unhandled rejection are reported", async ({ page }) => {
  const { events } = await record(page);
  await page.goto("/compat/analytics/");
  await expect(panel(page)).toBeVisible();
  await page.getByRole("button", { name: "Throw" }).click();
  await page.getByRole("button", { name: "Reject" }).click();
  await expect.poll(() => named(events, "$exception").length, { timeout: 15_000 }).toBe(2);
  const sent = JSON.stringify(named(events, "$exception"));
  expect(sent).toContain("demo failure");
  expect(sent).toContain("fetch failed for https://m.example/auth/confirm?token_hash=");
  expect(sent).not.toContain("secret");
});

test("answering the first question by keyboard leaves focus on a control, not the top of the page", async ({ page }) => {
  await record(page);
  await page.goto("/compat/analytics/");
  await panel(page).getByRole("button", { name: "No cookies" }).focus();
  await page.keyboard.press("Enter");
  await expect(panel(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Cookies" })).toBeFocused();
});

test("on a host that is not listed nothing is loaded, asked or sent, and its controls are left alone", async ({ page }) => {
  const { events, requests } = await record(page);
  await page.goto("/compat/analytics-off/");
  await expect(page.locator("sierra-analytics")).toHaveCount(3);
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("button", { name: "Cookies" })).toBeHidden();
  await page.getByRole("link", { name: "A link that stays a link" }).click();
  await expect(page).toHaveURL(/#followed$/);
  await expect(page.locator(".consent:visible")).toHaveCount(0);
  expect(requests.filter((request) => /analytics-client|ingest/.test(request))).toEqual([]);
  expect(events).toEqual([]);
  expect((await stored(page)).cookies).toEqual([]);
});

test("without a key no question is rendered, nothing is loaded, and a sign-out still finishes", async ({ page }) => {
  const { events, requests } = await record(page);
  await page.goto("/compat/analytics-nokey/");
  await expect(page.locator(".consent")).toHaveCount(0);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-signed-out", "off");
  await expect(page.getByRole("button", { name: "Cookies" })).toBeHidden();
  expect(requests.filter((request) => /analytics-client|ingest/.test(request))).toEqual([]);
  expect(events).toEqual([]);
});
