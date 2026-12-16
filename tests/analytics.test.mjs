import test from "node:test";
import assert from "node:assert/strict";
import { SECRET_PARAMS, analyticsEnabled, prepareEvent, scrubText } from "../packages/design-system/src/lib/analytics.ts";

test("analytics runs only with a key and on a listed host", () => {
  const hosts = ["grid.sierragridteam.org"];
  assert.equal(analyticsEnabled("phc_x", "grid.sierragridteam.org", hosts), true);
  assert.equal(analyticsEnabled("phc_x", "GRID.sierragridteam.org", hosts), true);
  assert.equal(analyticsEnabled("phc_x", "localhost", hosts), false);
  assert.equal(analyticsEnabled("phc_x", "evil-grid.sierragridteam.org.example", hosts), false);
  assert.equal(analyticsEnabled("", "grid.sierragridteam.org", hosts), false);
  assert.equal(analyticsEnabled("  ", "grid.sierragridteam.org", hosts), false);
  assert.equal(analyticsEnabled(undefined, "grid.sierragridteam.org", hosts), false);
});

test("a secret parameter loses its value and keeps its name; nothing else is rewritten", () => {
  assert.equal(
    scrubText("https://members.sierragridteam.org/auth/callback?token_hash=abc&type=email&next=%2Fdocs"),
    "https://members.sierragridteam.org/auth/callback?token_hash=&type=email&next=%2Fdocs",
  );
  assert.equal(scrubText("https://m.example/cb?Code=abc&EMAIL=a%40b.c"), "https://m.example/cb?Code=&EMAIL=");
  assert.equal(
    scrubText("https://m.example/cb#access_token=a.b-c_d&refresh_token=r&type=recovery"),
    "https://m.example/cb#access_token=&refresh_token=&type=recovery",
  );
  assert.equal(scrubText("https://m.example/cb?code=1&q=a%20b+c&flag"), "https://m.example/cb?code=&q=a%20b+c&flag");
  assert.equal(scrubText("https://m.example/cb?code=1&code=2;token=3"), "https://m.example/cb?code=&code=;token=");
  // Names nobody listed, but named like a credential.
  assert.equal(
    scrubText("/x?confirmation_token=a&invite_token=b&my.secret-thing=c&reset_password=d&X-Amz-Signature=e"),
    "/x?confirmation_token=&invite_token=&my.secret-thing=&reset_password=&X-Amz-Signature=",
  );
});

test("credentials are found in relative addresses, hash routes, nested addresses and prose", () => {
  assert.equal(scrubText("/auth/confirm?token_hash=secret&view=list"), "/auth/confirm?token_hash=&view=list");
  assert.equal(scrubText("//m.example/cb?code=secret"), "//m.example/cb?code=");
  assert.equal(scrubText("  https://m.example/cb?code=secret"), "  https://m.example/cb?code=");
  assert.equal(scrubText("https://m.example/#/cb?access_token=secret"), "https://m.example/#/cb?access_token=");
  assert.equal(
    scrubText("https://m.example/login?next=%2Fauth%2Fconfirm%3Ftoken_hash%3Dsecret%26type%3Demail"),
    "https://m.example/login?next=%2Fauth%2Fconfirm%3Ftoken_hash%3D%26type%3Demail",
  );
  assert.equal(
    scrubText("https://m.example/a?redirect_to=https%253A%252F%252Fx%252Fcb%253Fcode%253Dsecret%2526a%253D1"),
    "https://m.example/a?redirect_to=https%253A%252F%252Fx%252Fcb%253Fcode%253D%2526a%253D1",
  );
  assert.equal(scrubText("https://user:secret@m.example/x"), "https://m.example/x");
  assert.equal(
    scrubText("fetch failed for https://m.example/auth/confirm?token_hash=secret3 (503)"),
    "fetch failed for https://m.example/auth/confirm?token_hash= (503)",
  );
  assert.equal(
    scrubText('a:attr__href="/auth/confirm?token_hash=secret&v=1"nth-child="1"'),
    'a:attr__href="/auth/confirm?token_hash=&v=1"nth-child="1"',
  );
});

test("text with nothing secret is returned exactly as given", () => {
  for (const value of [
    "https://grid.sierragridteam.org/roads/?road=hwy4&from=2026-11-01#closures",
    "https://grid.sierragridteam.org/mesh/reach/?gateway=ab12&zipcode=95223&keyword=x&encoded=1",
    "https://sierragridteam.org",
    "https://members.sierragridteam.org/resources#some%20id",
    "https://x.example/#/route?a=1",
    "",
    "$direct",
    "code=abc is not in an address",
    "mailto:a@b.c",
    "Email us: a@b.c",
  ])
    assert.equal(scrubText(value), value);
});

test("private addresses lose their whole query and fragment", () => {
  assert.equal(
    scrubText("https://members.sierragridteam.org/members?q=jane+doe#row-7", true),
    "https://members.sierragridteam.org/members",
  );
  assert.equal(scrubText("https://members.sierragridteam.org/members#row-7", true), "https://members.sierragridteam.org/members");
  assert.equal(scrubText("https://members.sierragridteam.org/members", true), "https://members.sierragridteam.org/members");
  assert.equal(scrubText("failed for https://m.example/a?q=1&code=2", true), "failed for https://m.example/a?q=1&code=");
});

test("an event is named for its site and every text in it is scrubbed, however deep", () => {
  const event = prepareEvent(
    {
      properties: {
        $current_url: "https://m.example/cb?token_hash=abc",
        $referrer: "https://m.example/login?email=a%40b.c",
        $pathname: "/cb",
        count: 3,
        missing: null,
        $set: { $current_url: "https://m.example/cb?code=1" },
        $set_once: { $initial_current_url: "https://m.example/cb?code=1" },
        $elements: [{ tag_name: "a", attr__href: "/auth/confirm?token_hash=abc&v=1" }, { attr__action: "https://o.example/x?code=abc" }],
        $elements_chain: 'a:attr__href="/auth/confirm?token_hash=abc&v=1"',
        $exception_list: [{ value: "fetch failed for https://m.example/cb?token_hash=abc", stacktrace: { frames: [{ filename: "https://m.example/_astro/a.js?v=1" }] } }],
      },
      $set: { $current_url: "https://m.example/cb?code=1" },
      $set_once: { $initial_referrer: "https://m.example/a?token=1" },
    },
    "members",
  );
  assert.deepEqual(event, {
    properties: {
      $current_url: "https://m.example/cb?token_hash=",
      $referrer: "https://m.example/login?email=",
      $pathname: "/cb",
      count: 3,
      missing: null,
      site: "members",
      $set: { $current_url: "https://m.example/cb?code=" },
      $set_once: { $initial_current_url: "https://m.example/cb?code=" },
      $elements: [{ tag_name: "a", attr__href: "/auth/confirm?token_hash=&v=1" }, { attr__action: "https://o.example/x?code=" }],
      $elements_chain: 'a:attr__href="/auth/confirm?token_hash=&v=1"',
      $exception_list: [{ value: "fetch failed for https://m.example/cb?token_hash=", stacktrace: { frames: [{ filename: "https://m.example/_astro/a.js?v=1" }] } }],
    },
    $set: { $current_url: "https://m.example/cb?code=" },
    $set_once: { $initial_referrer: "https://m.example/a?token=" },
  });
  assert.deepEqual(prepareEvent({}, "grid"), { properties: { site: "grid" } });
  assert.equal(JSON.stringify(event).includes("abc"), false);
});

test("the listed parameters are all caught by the pattern", () => {
  for (const name of SECRET_PARAMS) assert.equal(scrubText(`/x?${name}=v`), `/x?${name}=`, name);
});
