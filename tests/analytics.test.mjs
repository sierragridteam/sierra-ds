import test from "node:test";
import assert from "node:assert/strict";
import { analyticsEnabled, prepareEvent, scrubUrl } from "../packages/design-system/src/lib/analytics.ts";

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

test("credentials are removed from the query and the fragment, the rest stays", () => {
  assert.equal(
    scrubUrl("https://members.sierragridteam.org/auth/callback?token_hash=abc&type=email&next=%2Fdocs"),
    "https://members.sierragridteam.org/auth/callback?type=email&next=%2Fdocs",
  );
  assert.equal(scrubUrl("https://m.example/cb?code=abc"), "https://m.example/cb");
  assert.equal(scrubUrl("https://m.example/cb?Code=abc&EMAIL=a%40b.c"), "https://m.example/cb");
  assert.equal(
    scrubUrl("https://m.example/cb#access_token=a.b.c&refresh_token=r&type=recovery"),
    "https://m.example/cb#type=recovery",
  );
  assert.equal(scrubUrl("https://m.example/cb?x=1#access_token=a"), "https://m.example/cb?x=1");
});

test("an address with nothing secret is returned exactly as given", () => {
  for (const url of [
    "https://grid.sierragridteam.org/roads/?road=hwy4&from=2026-11-01#closures",
    "https://grid.sierragridteam.org/mesh/reach/?gateway=ab12",
    "https://sierragridteam.org",
    "https://members.sierragridteam.org/resources#some%20id",
    "https://x.example/#/route?a=1",
  ])
    assert.equal(scrubUrl(url), url);
});

test("a value that is not an address is left alone", () => {
  for (const value of ["", "$direct", "code=abc", "/auth/callback?code=abc", "mailto:a@b.c", "https://"])
    assert.equal(scrubUrl(value), value);
});

test("private addresses lose their whole query and fragment", () => {
  assert.equal(
    scrubUrl("https://members.sierragridteam.org/members?q=jane+doe#row-7", true),
    "https://members.sierragridteam.org/members",
  );
  assert.equal(scrubUrl("https://members.sierragridteam.org/members", true), "https://members.sierragridteam.org/members");
});

test("an event is named for its site and every address on it is scrubbed", () => {
  const event = prepareEvent(
    {
      properties: {
        $current_url: "https://m.example/cb?token_hash=abc",
        $referrer: "https://m.example/login?email=a%40b.c",
        $pathname: "/cb",
        count: 3,
        $set: { $current_url: "https://m.example/cb?code=1" },
        $set_once: { $initial_current_url: "https://m.example/cb?code=1" },
      },
      $set: { $current_url: "https://m.example/cb?code=1" },
      $set_once: { $initial_referrer: "https://m.example/a?token=1" },
    },
    "members",
  );
  assert.deepEqual(event, {
    properties: {
      $current_url: "https://m.example/cb",
      $referrer: "https://m.example/login",
      $pathname: "/cb",
      count: 3,
      site: "members",
      $set: { $current_url: "https://m.example/cb" },
      $set_once: { $initial_current_url: "https://m.example/cb" },
    },
    $set: { $current_url: "https://m.example/cb" },
    $set_once: { $initial_referrer: "https://m.example/a" },
  });
  assert.deepEqual(prepareEvent({}, "grid"), { properties: { site: "grid" } });
});
