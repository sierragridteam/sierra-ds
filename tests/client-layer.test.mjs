import test from "node:test";
import assert from "node:assert/strict";
import { param, parseQuery, toQuery } from "../packages/design-system/src/lib/url-state.ts";
import { toHTML } from "../packages/design-system/src/lib/ssr.ts";
import { badge, card, choiceTiles, feedItem, moreLink, segmented, sparkline } from "../packages/design-system/src/lib/ui.ts";
import { selectTemplate } from "../packages/design-system/src/lib/select-template.ts";
import { dataDiffTemplate } from "../packages/design-system/src/lib/data-diff-template.ts";
import { geoMapTemplate } from "../packages/design-system/src/lib/geo-map-template.ts";
import { chartFrameTemplate, lineFrameProps } from "../packages/design-system/src/lib/chart-frame.ts";
import { html } from "../packages/design-system/src/lib/template.ts";

const schema = {
  metric: param.oneOf(["batteryVolts", "snr"], "batteryVolts"),
  page: param.int(1, { min: 1 }),
  live: param.bool(false),
  from: param.date(),
  layers: param.list(["ALL"], ["ALL", "MESH", "WILDFIRE"]),
  q: param.string(""),
};

test("URL state parses typed values and falls back on anything malformed", () => {
  assert.deepEqual(parseQuery(schema, "?metric=snr&page=3&live=1&from=2026-11-09T20:00:00Z&layers=MESH,BOGUS&q=hwy%204"), {
    metric: "snr",
    page: 3,
    live: true,
    from: new Date("2026-11-09T20:00:00Z"),
    layers: ["MESH"],
    q: "hwy 4",
  });
  assert.deepEqual(parseQuery(schema, "?metric=nope&page=0&live=maybe&from=yesterday"), {
    metric: "batteryVolts",
    page: 1,
    live: false,
    from: null,
    layers: ["ALL"],
    q: "",
  });
});

test("URL state omits defaults, keeps foreign parameters and orders keys", () => {
  assert.equal(toQuery(schema, parseQuery(schema, "")), "");
  assert.equal(
    toQuery(schema, { ...parseQuery(schema, ""), page: 2, metric: "snr", layers: ["MESH", "WILDFIRE"] }, "?utm=x&page=9"),
    "?layers=MESH%2CWILDFIRE&metric=snr&page=2&utm=x",
  );
});

test("design-system templates render on the server and escape text", () => {
  const out = toHTML(feedItem({ title: "<img src=x onerror=alert(1)>", href: "?a=1&b=2", tags: ["Roads"], severity: { tone: "alarm", label: "Severe" } }));
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(out, /href="\?a=1&amp;b=2"/);
  assert.match(out, /<span class="\s*badge badge--alarm\s*">Severe<\/span>/);
  assert.doesNotMatch(out, /lit-part|<\?>/);
});

test("radio templates check the chosen option exactly once", () => {
  const out = toHTML(segmented({ label: "Unit", name: "u", options: [{ value: "f", label: "°F" }, { value: "c", label: "°C" }], value: "c" }));
  assert.equal((out.match(/checked/g) ?? []).length, 1);
  assert.match(out, /value="c"\s*checked/);
  assert.doesNotMatch(out, /checked="/);
  const tiles = toHTML(choiceTiles({ label: "Station", name: "s", value: "b", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }));
  assert.equal((tiles.match(/checked/g) ?? []).length, 1);
});

test("every server-rendered template module loads without a DOM", () => {
  for (const out of [
    toHTML(badge("Active", { tone: "ok" })),
    toHTML(moreLink("/events", "Browse all events")),
    toHTML(card({ variant: "panel", kicker: "On the ground", title: "Roads", source: "Caltrans" }, html`<p>Body</p>`)),
    toHTML(sparkline({ label: "Temp", values: [1, 2, 3] })),
    toHTML(selectTemplate({ id: "s", options: [{ value: "a", label: "A" }] })),
    toHTML(dataDiffTemplate({ label: "R", changes: [] })),
    toHTML(geoMapTemplate({ label: "Map", data: { type: "FeatureCollection", features: [] } })),
    toHTML(chartFrameTemplate(lineFrameProps({ label: "C", series: [] }))),
  ])
    assert.ok(out.length > 20);
});

test("panel cards put kicker and title in the header and the source in the footer", () => {
  const out = toHTML(card({ variant: "panel", kicker: "Looking ahead", title: "Weather", source: "NWS" }, "Body"));
  assert.match(out, /class="\s*card card--panel\s*"/);
  assert.match(out, /<span class="kicker">Looking ahead<\/span>\s*<h2 class="card__title">Weather<\/h2>/);
  assert.match(out, /<p class="card__source">NWS<\/p>/);
});

test("list params fall back when nothing usable remains; invalid dates are dropped", () => {
  assert.deepEqual(parseQuery(schema, "?layers=BOGUS").layers, ["ALL"]);
  assert.deepEqual(parseQuery(schema, "?layers=").layers, []);
  assert.equal(toQuery(schema, { from: new Date("nope") }), "");
});

test("timestamps carry their zone", async () => {
  const { formatTimestamp } = await import("../packages/design-system/src/lib/chart-model.ts");
  assert.equal(formatTimestamp(Date.UTC(2026, 10, 9, 22, 5)), "Mon 9 Nov, 14:05 PT");
  assert.equal(formatTimestamp(Date.UTC(2026, 10, 9, 22, 5), "UTC"), "Mon 9 Nov, 22:05 UTC");
});

test("a panel card renders the same element on server and client paths", () => {
  assert.match(toHTML(card({ variant: "panel", title: "T" }, "B")), /^<section/);
  assert.match(toHTML(card({ title: "T", as: "article", class: "x" }, "B")), /^<article[^>]*class="[^"]*\bx\b/);
});

test("list values in a diff render as identifier pills, not JSON", () => {
  const changed = toHTML(dataDiffTemplate({ label: "Update 3", count: false, changes: [
    { path: "Gateways", kind: "changed", before: ["0b0b037985e4980662d3", "aaaa11112222333344445555"], after: ["0b0b037985e4980662d3", "cccc11112222333344445555"] },
    { path: "Tags", kind: "added", after: ["alpha", "beta"] },
  ] }));
  assert.doesNotMatch(changed, /\[&quot;|\["/);
  assert.match(changed, /data-kind="removed"[^>]*>.*?aaaa11/s);
  assert.match(changed, /data-kind="added"[^>]*>.*?cccc11/s);
  assert.match(changed, /1 unchanged/);
  assert.match(changed, /alpha/);
  assert.doesNotMatch(changed, /changes<\/span>/);
});

test("record header, metric grid and message sign escape text", async () => {
  const { recordHeader, metricGrid, messageSign } = await import("../packages/design-system/src/lib/ui.ts");
  const header = toHTML(recordHeader({ title: "<b>x</b>", meta: "a & b" }));
  assert.match(header, /&lt;b&gt;x&lt;\/b&gt;/);
  const grid = toHTML(metricGrid({ label: "L", items: [{ label: "Keys", identifiers: ["55678f4147f9d04a32c89aa857a1fdb2"] }] }));
  assert.match(grid, /title="55678f4147f9d04a32c89aa857a1fdb2"/);
  assert.match(grid, />55678f</);
  const blank = toHTML(messageSign({ location: "EB 88", pages: null }));
  assert.match(blank, /Sign is blank/);
});

test("timeline marks now, planned and system moments; progress clamps", async () => {
  const { timeline, progress } = await import("../packages/design-system/src/lib/ui.ts");
  const out = toHTML(timeline({ label: "T", items: [{ time: "1", label: "a", kind: "system" }, { time: "2", label: "Now", state: "now" }, { time: "3", label: "b", state: "future" }] }));
  assert.match(out, /is-past[^"]*is-system|is-system[^"]*is-past/);
  assert.match(out, /aria-current="time"/);
  assert.match(out, /is-future/);
  assert.match(toHTML(progress({ value: 1.4, label: "P" })), /aria-valuenow="100"/);
});

test("trend list: one row per measurement with label, value, detail and sparkline", async () => {
  const { trendList } = await import("../packages/design-system/src/lib/ui.ts");
  const out = toHTML(trendList({ label: "Measurements", items: [
    { label: "Battery <V>", value: "4.01 V", detail: "+0.02 over 24 h", values: [4, null, 4.01], unit: "V", decimals: 2 },
    { label: "Noise floor", value: "-120 dBm", values: [-120, -118] },
  ] }));
  assert.equal((out.match(/class="ds-trend"/g) ?? []).length, 2);
  assert.match(out, /Battery &lt;V&gt;/);
  assert.match(out, /\+0\.02 over 24 h/);
  assert.equal((out.match(/sierra-sparkline/g) ?? []).length >= 2, true);
  // Rows take the palette in turn.
  assert.match(out, /--spark: var\(--chart-lake\)[\s\S]*--spark: var\(--chart-ochre\)/);
});

test("heatmap: percentile range, empty cells for missing data, escaped labels", async () => {
  const { heatmap } = await import("../packages/design-system/src/lib/ui.ts");
  const values = [...Array(20).keys()].map((i) => i); // 0..19, plus an outlier
  const out = toHTML(heatmap({ label: "Battery", summary: "2 nodes.", columns: values.concat(0, 0).map((_, i) => ({ label: `h${i}`, tick: i === 0 ? "Mon" : undefined })),
    rows: [{ label: "Node <A>", values: [...values, 1000, null] }, { label: "B", values: values.concat(5, 5) }], unit: "V", decimals: 0, lowColor: "manzanita" }));
  assert.match(out, /Node &lt;A&gt;/);
  assert.match(out, /is-empty/);
  assert.match(out, /no reading/);
  assert.match(out, /--heat-low: var\(--chart-manzanita\)/);
  // The 1000 outlier does not set the top of the range (95th percentile does).
  assert.doesNotMatch(out, /1000 V high/);
  assert.match(out, /role="img" aria-label="Battery\. 2 nodes\."/);
  // The one tick text says which column it stands over and how far its room runs (to the end: 22 columns).
  assert.match(out, /class="ds-heatmap__row ds-heatmap__ticks ds-heatmap__ticks--placed" aria-hidden="true"/);
  assert.match(out, /<span class="ds-heatmap__tick" style="--at: 0; --from: 0; --to: 22; --ds-heatmap-clear: 0px" data-fit=""><span class="ds-heatmap__tick-text">Mon<\/span><\/span>/);
  // A column without a text keeps an empty span, as before.
  assert.equal((out.match(/<span class="ds-heatmap__tick"><\/span>/g) ?? []).length, 21);
});

test("heatmap: tick texts give way every second one first, then every fourth, counted from the first", async () => {
  const { heatmap } = await import("../packages/design-system/src/lib/ui.ts");
  const texts = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const out = toHTML(heatmap({ label: "Week", summary: "1 node.", rows: [{ label: "A", values: Array(168).fill(1) }],
    columns: Array.from({ length: 168 }, (_, i) => ({ label: `h${i}`, tick: i % 24 === 5 ? texts[(i - 5) / 24] : undefined })) }));
  const placed = [...out.matchAll(/style="--at: (\d+); --from: (\d+); --to: (\d+)(; --ds-heatmap-clear: 0px)?" data-fit="([^"]*)"><span class="ds-heatmap__tick-text">(\w+)</g)].map(([, at, from, to, end, fit, text]) => ({ text, at: +at, from: +from, to: +to, end: !!end, fit }));
  // Each between the ticks that outlast it; 168 is the end of the strip, where no clearance is kept.
  assert.deepEqual(placed.map(({ text, at, from, to, end }) => [text, at, from, to, end]), [
    ["Mon", 5, 5, 168, true],
    ["Tue", 29, 5, 53, false],
    ["Wed", 53, 5, 101, false],
    ["Thu", 77, 53, 101, false],
    ["Fri", 101, 5, 168, true],
    ["Sat", 125, 101, 149, false],
    ["Sun", 149, 101, 168, true],
  ]);
  // Every text of the row, one a line, for the stylesheet to find the widest; the first has none before it.
  assert.equal(placed[0].fit, "");
  for (const tick of placed.slice(1)) assert.equal(tick.fit, texts.join("\n"));
});

test("heatmap: cells that open are one tab stop, and not-listening, missing and outside the period are told apart", async () => {
  const { heatmap } = await import("../packages/design-system/src/lib/ui.ts");
  const columns = ["a", "b", "c", "d"].map((label) => ({ label, href: `/at/${label}` }));
  const out = toHTML(heatmap({ label: "Week", summary: "2 radios.", columns, offLabel: "not listening", selected: { row: 1, column: 0 },
    rows: [{ label: "A", group: "Gateways", values: [1, null, null, undefined], off: [false, true, false, false] }, { label: "B", group: "Gateways", values: [1, 2, 3, 4], hrefs: ["/b/0", undefined, undefined, undefined] }] }));
  assert.match(out, /role="group"/);
  assert.equal((out.match(/tabindex="0"/g) ?? []).length, 1);
  assert.match(out, /href="\/b\/0"[^>]*aria-label="B · a: 1.0"[^>]*tabindex="0"[^>]*aria-current="true"/);
  assert.match(out, /aria-label="A · b: not listening"/);
  assert.match(out, /aria-label="A · c: no reading"/);
  // Outside the period: blank, and leads nowhere.
  assert.equal((out.match(/is-outside/g) ?? []).length, 1);
  assert.doesNotMatch(out, /A · d/);
  // Row B's own links stand in for the columns': its other cells do not open.
  assert.equal((out.match(/<a class="\s*ds-heatmap__cell/g) ?? []).length, 4);
  assert.equal((out.match(/ds-heatmap__group/g) ?? []).length, 1);
  // Without links it is a picture, as before, with no key for a state it does not show.
  const plain = toHTML(heatmap({ label: "Week", summary: "", columns: [{ label: "a" }], rows: [{ label: "A", values: [null] }] }));
  assert.match(plain, /role="img"/);
  assert.doesNotMatch(plain, /ds-heatmap__key|tabindex/);
});
test("heatmap with a readout: cells are pressed, not followed, and only the selected one offers actions", async () => {
  const { heatmap } = await import("../packages/design-system/src/lib/ui.ts");
  const { html } = await import("../packages/design-system/src/lib/template.ts");
  const draw = (selected) => toHTML(heatmap({ label: "Week", summary: "1 radio.", columns: ["a", "b", "c"].map((label) => ({ label, href: `/at/${label}` })), rows: [{ label: "A", href: "/a", values: [1, null, undefined], off: [false, true] }],
    offLabel: "not listening", selected, readout: { onSelect() {}, actions: html`<a href="/open">Open</a>` } }));
  const none = draw(), one = draw({ row: 0, column: 1 });
  assert.doesNotMatch(none, /\/at\/|\/open|title="A ·/);
  assert.equal((none.match(/<button/g) ?? []).length, 2, "a cell outside the period cannot be pressed");
  assert.equal((none.match(/tabindex="0"/g) ?? []).length, 1);
  assert.doesNotMatch(none, /aria-pressed="true"/);
  assert.match(one, /aria-label="A · b: not listening" aria-pressed="true"/);
  assert.match(one, /role="status">(<!--.*?-->)*A · b: not listening/);
  assert.match(one, /href="\/open"/);
  // The period moved on and the choice is outside it: nothing is claimed or offered.
  assert.doesNotMatch(draw({ row: 0, column: 2 }), /\/open|no reading/);
});
test("recordLayout keeps its order and leaves out what a record does not have", async () => {
  const { recordLayout, recordSection } = await import("../packages/design-system/src/lib/ui.ts");
  const { html } = await import("../packages/design-system/src/lib/template.ts");
  const out = toHTML(recordLayout({ raw: html`RAW`, aside: html`ASIDE`, main: recordSection({ title: "Path", note: "n" }, html`MAIN`), lead: html`LEAD`, facts: html`FACTS`, notice: html`NOTICE`, header: html`HEADER`, asideLabel: "Beside" }));
  const at = ["HEADER", "NOTICE", "FACTS", "LEAD", "MAIN", "ASIDE", "RAW"].map((x) => out.indexOf(x));
  assert.deepEqual(at, [...at].sort((a, b) => a - b)); assert.ok(at[0] >= 0);
  assert.match(out, /record__columns--both/);
  const bare = toHTML(recordLayout({ header: html`H`, main: html`M` }));
  assert.doesNotMatch(bare, /record__(columns--both|facts|lead|aside|raw)/);
});
test("a dense feed row leads with its time and ends with its figure", () => {
  const out = toHTML(feedItem({ dense: true, title: "SENDER", time: "14:33:09", timeAt: "2026-12-21T22:33:09Z", trailing: "7 hops", href: "/p" }));
  assert.ok(out.indexOf("14:33:09") < out.indexOf("SENDER") && out.indexOf("SENDER") < out.indexOf("7 hops"));
  assert.match(out, /feed-item--dense/);
});
