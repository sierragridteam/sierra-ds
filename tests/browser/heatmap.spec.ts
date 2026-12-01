import { test, expect, type Page } from "@playwright/test";

/** heatmap() in a dashboard panel: the strip and its tick texts stay inside the panel at any width. */
const phone = { width: 390, height: 844 };

/** Edges of a panel, its grid and its tick texts (the text itself, not the tick's box). */
const measure = (page: Page, id: string) =>
  page.locator(id).evaluate((card) => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const grid = card.querySelector(".ds-heatmap__grid")!;
    const row = card.querySelector(".ds-heatmap__row")!;
    const cells = [...row.querySelectorAll(".ds-heatmap__cell")];
    const ticks = [...card.querySelectorAll(".ds-heatmap__tick")].flatMap((tick, index) => {
      if (!tick.textContent) return [];
      const range = document.createRange();
      range.selectNodeContents(tick);
      const text = range.getBoundingClientRect();
      return [{ index, text: tick.textContent, left: text.left, right: text.right }];
    });
    return {
      page: document.scrollingElement!.scrollWidth,
      card: rect(card).right,
      body: rect(card.querySelector(".card__body")!).right - parseFloat(getComputedStyle(card.querySelector(".card__body")!).paddingRight),
      gridLeft: rect(grid).left,
      grid: rect(grid).right,
      rows: Math.max(...[...card.querySelectorAll(".ds-heatmap__row")].map((r) => rect(r).right)),
      legend: rect(card.querySelector(".ds-heatmap__legend")!).right,
      label: rect(row.querySelector(".ds-heatmap__label")!),
      cells: cells.map((c) => ({ left: rect(c).left, top: rect(c).top, width: rect(c).width })),
      ticks,
    };
  });

/** One tick text at every column in turn: how far the worst one passes the strip's ends, and the page's width. */
const sweep = (page: Page, cols: number, text: string) =>
  page.evaluate(([cols, text]) => {
    let past = -Infinity, before = -Infinity, wide = 0, worst = -1;
    for (let index = 0; index < cols; index++) {
      (window as any).heatmapSweep(cols, index, text);
      const grid = document.querySelector("#heat-sweep .ds-heatmap__grid")!.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(document.querySelectorAll("#heat-sweep .ds-heatmap__tick")[index]);
      const box = range.getBoundingClientRect();
      if (box.right - grid.right > past) { past = box.right - grid.right; worst = index; }
      before = Math.max(before, grid.left - box.left);
      wide = Math.max(wide, document.scrollingElement!.scrollWidth);
    }
    return { past, before, wide, worst, card: document.querySelector("#heat-sweep")!.getBoundingClientRect().right, grid: document.querySelector("#heat-sweep .ds-heatmap__grid")!.getBoundingClientRect().right };
  }, [cols, text] as const);

const open = async (page: Page, size: { width: number; height: number }) => {
  await page.setViewportSize(size);
  await page.goto("/compat/heatmap");
  await expect(page.locator("html")).toHaveAttribute("data-fixtures-ready", "");
  await page.evaluate(() => document.fonts.ready);
};

for (const [name, id] of [["at the start", "#heat-start"], ["in the middle", "#heat-middle"], ["at the far right", "#heat-end"], ["of a 48-hour forecast", "#heat-forecast"]]) {
  test(`phone: a heatmap with ticks ${name} stays inside its panel and the page does not scroll sideways`, async ({ page }) => {
    await open(page, phone);
    const m = await measure(page, id);
    expect(m.page, "page width").toBe(phone.width);
    expect(m.grid, "grid's right edge").toBeLessThanOrEqual(m.body + 0.5);
    expect(m.rows, "widest row").toBeLessThanOrEqual(m.body + 0.5);
    expect(m.legend, "legend").toBeLessThanOrEqual(m.body + 0.5);
    expect(m.body).toBeLessThan(m.card);
    expect(m.ticks.length).toBeGreaterThan(0);
    for (const tick of m.ticks) {
      expect(tick.right, `"${tick.text}" at column ${tick.index}`).toBeLessThanOrEqual(m.grid + 0.5);
      expect(tick.left, `"${tick.text}" at column ${tick.index}`).toBeGreaterThanOrEqual(m.gridLeft - 0.5);
    }
  });
}

test("phone: the row name sits above its strip, which takes the full width in equal columns", async ({ page }) => {
  await open(page, phone);
  const m = await measure(page, "#heat-end");
  expect(m.cells[0].top, "strip under the name").toBeGreaterThanOrEqual(m.label.bottom - 0.5);
  expect(m.label.right - m.label.left).toBeGreaterThan(300);
  expect(m.cells[0].left).toBeCloseTo(m.gridLeft, 0);
  // No cell stretched over a name column: the first hour is as wide as the others.
  const widths = m.cells.map((c) => c.width);
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
  // A tick stands over its own column: Monday's midnight is the 24th.
  expect(m.ticks[0]).toMatchObject({ index: 23, text: "Mon" });
  expect(m.ticks[0].left).toBeCloseTo(m.cells[23].left, 0);
});

for (const [cols, text] of [[168, "Wed"], [48, "Wed 30"], [24, "12:00"]] as const) {
  for (const size of [phone, { width: 320, height: 700 }, { width: 700, height: 900 }, { width: 1440, height: 1000 }]) {
    test(`a tick text ("${text}", ${cols} columns) at every column in turn stays inside the strip at ${size.width}px`, async ({ page }) => {
      await open(page, size);
      const s = await sweep(page, cols, text);
      expect(s.past, `column ${s.worst} passes the right end`).toBeLessThanOrEqual(0.5);
      expect(s.before, "passes the left end").toBeLessThanOrEqual(0.5);
      expect(s.grid).toBeLessThan(s.card);
      expect(s.wide, "page width").toBe(size.width);
    });
  }
}

test("desktop: names beside the strip, and a tick text that fits starts at its column", async ({ page }) => {
  await open(page, { width: 1440, height: 1000 });
  const m = await measure(page, "#heat-start");
  expect(m.page).toBe(1440);
  expect(m.cells[0].top).toBeCloseTo(m.label.top, 0);
  expect(m.cells[0].left).toBeCloseTo(m.label.right, 0);
  expect(m.label.right - m.label.left).toBeCloseTo(144, 0);
  expect(m.ticks.map((t) => t.text)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
  for (const tick of m.ticks) expect(tick.left, tick.text).toBeCloseTo(m.cells[tick.index].left, 0);
});
