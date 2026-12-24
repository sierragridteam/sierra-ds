import { test, expect, type Page } from "@playwright/test";

/**
 * heatmap() in a dashboard panel: the strip, its legend and its tick texts stay
 * inside the panel at any width, and a tick text stands at its column or is not shown.
 */
const phone = { width: 390, height: 844 };
type Size = { width: number; height: number };
type Options = { unit?: string; legend?: [string, string]; legacy?: boolean };

/** Runs in the page: edges of a panel, its grid, its legend and its tick texts (the text itself, not its box). */
const read = (id: string) => {
  const card = document.querySelector(id)!;
  const rect = (el: Element | Range) => el.getBoundingClientRect();
  const grid = card.querySelector(".ds-heatmap__grid")!;
  const row = card.querySelector(".ds-heatmap__row")!;
  const body = card.querySelector(".card__body")!;
  const cells = [...row.querySelectorAll(".ds-heatmap__cell")].map((c) => ({ left: rect(c).left, top: rect(c).top, width: rect(c).width }));
  const row2 = card.querySelector(".ds-heatmap__ticks")!;
  const ticks = [...row2.querySelectorAll(".ds-heatmap__tick")].flatMap((tick, index) => {
    if (!tick.textContent) return [];
    const range = document.createRange();
    range.selectNodeContents(tick.querySelector(".ds-heatmap__tick-text") ?? tick);
    const text = rect(range);
    // A text that is not shown has wrapped to a line under its one-line box, which cuts off what is under it.
    const shown = !(text.top >= rect(tick).bottom - 1 && getComputedStyle(tick).overflowY !== "visible") && text.width > 0;
    return [{ index, text: tick.textContent, left: text.left, right: text.right, shown, column: cells[index].left }];
  });
  const legend = card.querySelector(".ds-heatmap__legend")!;
  return {
    page: document.scrollingElement!.scrollWidth,
    card: rect(card).right,
    body: rect(body).right - parseFloat(getComputedStyle(body).paddingRight),
    gridLeft: rect(grid).left,
    grid: rect(grid).right,
    rows: Math.max(...[...card.querySelectorAll(".ds-heatmap__row")].map((r) => rect(r).right)),
    legend: Math.max(...[...legend.children].map((c) => rect(c).right)),
    legendTexts: [...legend.querySelectorAll("span:not(.ds-heatmap__ramp)")].map((s) => ({ lines: s.getClientRects().length, left: rect(s).left, right: rect(s).right, top: rect(s).top, bottom: rect(s).bottom })),
    ramp: rect(legend.querySelector(".ds-heatmap__ramp")!).width,
    rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
    label: { top: rect(row.querySelector(".ds-heatmap__label")!).top, bottom: rect(row.querySelector(".ds-heatmap__label")!).bottom, left: rect(row.querySelector(".ds-heatmap__label")!).left, right: rect(row.querySelector(".ds-heatmap__label")!).right },
    cells,
    ticks,
  };
};
type Reading = ReturnType<typeof read>;

const open = async (page: Page, size: Size) => {
  await page.setViewportSize(size);
  await page.goto("/compat/heatmap");
  await expect(page.locator("html")).toHaveAttribute("data-fixtures-ready", "");
  await page.evaluate(() => document.fonts.ready);
};
const measure = (page: Page, id: string) => page.evaluate(read, id);
/** Draws one panel with these tick texts in place of the fixtures, and reads it. */
const draw = async (page: Page, cols: number, ticks: Record<number, string>, options: Options = {}) => {
  await page.evaluate(([cols, ticks, options]) => (window as any).heatmapDraw(cols, ticks, options), [cols, ticks, options] as const);
  return measure(page, "#heat-drawn");
};

/** Every tick text is at its column, inside the strip and clear of the next one, or is not shown. */
function expectTicksInPlace(m: Reading, what: string) {
  const shown = m.ticks.filter((t) => t.shown);
  for (const tick of shown) {
    const name = `${what}: "${tick.text}" at column ${tick.index}`;
    expect(Math.abs(tick.left - tick.column), `${name} stands at its column`).toBeLessThan(0.75);
    expect(tick.right, `${name} ends inside the strip`).toBeLessThanOrEqual(m.grid + 0.5);
  }
  for (let i = 1; i < shown.length; i++)
    expect(shown[i].left - shown[i - 1].right, `${what}: room between "${shown[i - 1].text}" (${shown[i - 1].index}) and "${shown[i].text}" (${shown[i].index})`).toBeGreaterThanOrEqual(1);
  return shown;
}
function expectInsidePanel(m: Reading, width: number) {
  expect(m.page, "page width").toBe(width);
  expect(m.grid, "grid's right edge").toBeLessThanOrEqual(m.body + 0.5);
  expect(m.rows, "widest row").toBeLessThanOrEqual(m.body + 0.5);
  expect(m.legend, "legend").toBeLessThanOrEqual(m.body + 0.5);
  expect(m.body).toBeLessThan(m.card);
}

const days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** A week of hours with a day name at each midnight, the first one `first` columns in (a fleet overview). */
const week = (first: number) => Object.fromEntries(days.map((day, d) => [first + d * 24, day]).filter(([i]) => (i as number) < 168));
/** 48 hours with a date at midnight and "12:00" at noon, the first midnight `first` columns in (a forecast). */
const forecast = (first: number) => {
  const ticks: Record<number, string> = {};
  for (let i = 0, date = 28; i < 48; i++) {
    const hour = (i - first + 48) % 24;
    if (hour === 0) ticks[i] = `${days[date % 7]} ${date++}`;
    else if (hour === 12) ticks[i] = "12:00";
  }
  return ticks;
};

for (const [name, id, hidden] of [["at the start", "#heat-start", 0], ["in the middle", "#heat-middle", 0], ["at the far right", "#heat-end", 1], ["of a 48-hour forecast", "#heat-forecast", 1]] as const) {
  test(`phone: a heatmap with ticks ${name} stays inside its panel and the page does not scroll sideways`, async ({ page }) => {
    await open(page, phone);
    const m = await measure(page, id);
    expectInsidePanel(m, phone.width);
    const shown = expectTicksInPlace(m, id);
    // Only a text with no room before the end of the strip is left out.
    expect(m.ticks.length - shown.length).toBe(hidden);
    if (hidden) expect(m.ticks.at(-1)!.shown).toBe(false);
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
  expect(m.cells.at(-1)!.left + m.cells.at(-1)!.width).toBeCloseTo(m.grid, 0);
  // A tick stands over its own column: Monday's midnight is the 24th.
  expect(m.ticks[0]).toMatchObject({ index: 23, text: "Mon", shown: true });
  expect(m.ticks[0].left).toBeCloseTo(m.cells[23].left, 0);
});

const widths: Size[] = [{ width: 320, height: 700 }, phone, { width: 700, height: 900 }, { width: 1024, height: 900 }, { width: 1100, height: 900 }, { width: 1440, height: 1000 }];

for (const [cols, text] of [[168, "Wed"], [48, "Wed 30"], [24, "12:00"]] as const) {
  for (const size of widths) {
    test(`one tick text ("${text}", ${cols} columns) at every column in turn: at its column, or not shown, at ${size.width}px`, async ({ page }) => {
      await open(page, size);
      let last = -1;
      for (let index = 0; index < cols; index++) {
        const m = await draw(page, cols, { [index]: text });
        expect(m.page, `page width with the text at column ${index}`).toBe(size.width);
        expect(m.grid).toBeLessThanOrEqual(m.body + 0.5);
        // Shown up to the last column it fits from, and at none after.
        if (expectTicksInPlace(m, `column ${index}`).length) expect(last, `shown at column ${index}, so at every column before`).toBe(index - 1), (last = index);
      }
      expect(last, "shown at the first column").toBeGreaterThanOrEqual(0);
      expect(last, "not shown at the last column").toBeLessThan(cols - 1);
    });
  }
}

for (const size of widths) {
  test(`a week of day names, whichever hour it starts at: no two touch and none passes the strip at ${size.width}px`, async ({ page }) => {
    await open(page, size);
    for (let first = 0; first < 24; first++) {
      const m = await draw(page, 168, week(first));
      expect(m.page, `page width, first midnight at column ${first}`).toBe(size.width);
      const shown = expectTicksInPlace(m, `first midnight at column ${first}`);
      expect(shown.length, `some day shown, first midnight at column ${first}`).toBeGreaterThan(0);
      expect(shown[0].text).toBe("Mon");
    }
  });

  test(`a 48-hour forecast with dates and "12:00", whichever hour it starts at: no two touch and none passes the strip at ${size.width}px`, async ({ page }) => {
    await open(page, size);
    for (let first = 0; first < 24; first++) {
      const ticks = forecast(first);
      const m = await draw(page, 48, ticks);
      expect(m.page, `page width, first midnight at column ${first}`).toBe(size.width);
      const shown = expectTicksInPlace(m, `first midnight at column ${first}`);
      expect(shown[0].index, `the first text is shown, first midnight at column ${first}`).toBe(+Object.keys(ticks)[0]);
    }
  });

  test(`two and three tick texts 12 and 24 columns apart, at the end of narrow and medium strips, at ${size.width}px`, async ({ page }) => {
    await open(page, size);
    for (const cols of [48, 96, 168])
      for (const gap of [12, 24])
        for (const end of [0, 1, 2, 6, 11])
          for (const texts of [["Thu 3", "12:00"], ["Mon", "Tue", "Wed"], ["12:00", "Thu 3", "12:00"]]) {
            const last = cols - 1 - end;
            if (last - (texts.length - 1) * gap < 0) continue;
            const ticks = Object.fromEntries(texts.map((text, i) => [last - (texts.length - 1 - i) * gap, text]));
            const m = await draw(page, cols, ticks);
            const what = `${cols} columns, ${texts.join("/")} ${gap} apart, the last ${end} from the end`;
            expect(m.page, what).toBe(size.width);
            expectTicksInPlace(m, what);
            // The first is shown exactly when its text has room before the end of the strip; the last one here never has.
            const first = m.ticks[0];
            expect(first.shown, `${what}: the first`).toBe(first.column + (first.right - first.left) <= m.grid + 0.5);
            if (end === 0) expect(m.ticks.at(-1)!.shown, `${what}: the last`).toBe(false);
          }
  });
}

test("where the texts do not all fit they thin out evenly from the first, and come back as the strip widens", async ({ page }) => {
  const ticks = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [i * 10, `Wed ${10 + i}`]));
  const shownAt = async (width: number) => {
    await open(page, { width, height: 900 });
    return expectTicksInPlace(await draw(page, 168, ticks), `${width}px`).map((t) => t.index / 10);
  };
  // 1.5px a column at 320px: a text (41px with its clearance) needs more than two ticks' room, so one in four is shown.
  expect(await shownAt(320)).toEqual([0, 4, 8, 12]);
  expect(await shownAt(500)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
  expect(await shownAt(2000)).toEqual(Array.from({ length: 16 }, (_, i) => i));
});

for (const size of [{ width: 320, height: 700 }, phone]) {
  for (const rem of [16, 24]) {
    test(`phone legend with long ends wraps inside the panel and keeps its ramp at ${size.width}px, ${rem}px root font`, async ({ page }) => {
      await open(page, size);
      await page.addStyleTag({ content: `html { font-size: ${rem}px; }` });
      const m = await draw(page, 168, week(0), { unit: "packets/min", legend: ["no traffic", "heavy traffic"] });
      expectInsidePanel(m, size.width);
      expect(m.ramp, "ramp width").toBeGreaterThanOrEqual(3 * rem - 0.5);
      // Each end stays on one line; the ends are not on top of each other.
      if (rem === 16) for (const text of m.legendTexts) expect(text.lines).toBe(1);
      const [low, high] = m.legendTexts;
      expect(high.top >= low.bottom - 0.5 || high.left >= low.right).toBe(true);
    });
  }
}

test("phone legend with short ends stays on one line, the ramp between them", async ({ page }) => {
  await open(page, phone);
  const m = await measure(page, "#heat-start");
  const [low, high] = m.legendTexts;
  expect(Math.abs(low.top - high.top)).toBeLessThan(1);
  expect(low.left).toBeCloseTo(m.gridLeft, 0);
  expect(high.right).toBeCloseTo(m.grid, 0);
  expect(m.ramp).toBeGreaterThan(48);
});

test("a legend end that cannot fit the panel does not widen the strip with it", async ({ page }) => {
  await open(page, { width: 320, height: 700 });
  // No place to break it: the end's text runs past the panel, alone.
  const m = await draw(page, 168, week(0), { unit: "kilowatthours_per_square_metre_per_day", legend: ["least", "most"] });
  // The figure is as wide as the panel's body whatever its content would like.
  expect(m.grid, "grid's right edge").toBeLessThanOrEqual(m.body + 0.5);
  expect(m.rows, "widest row").toBeLessThanOrEqual(m.body + 0.5);
  expectTicksInPlace(m, "long legend");
});

for (const size of [{ width: 320, height: 700 }, phone, { width: 1440, height: 1000 }]) {
  test(`tick markup from before --at keeps its layout and does not widen the page at ${size.width}px`, async ({ page }) => {
    await open(page, size);
    for (const first of [0, 12, 23]) {
      const m = await draw(page, 168, week(first), { legacy: true });
      expect(m.page, `page width, first midnight at column ${first}`).toBe(size.width);
      expect(m.grid).toBeLessThanOrEqual(m.body + 0.5);
      // Every text where it always was: starting at its column, none moved left.
      expect(m.ticks.length).toBe(Object.keys(week(first)).length);
      for (const tick of m.ticks) expect(Math.abs(tick.left - tick.column), `"${tick.text}" at column ${tick.index}`).toBeLessThan(0.75);
    }
    // A text that runs past the end of the strip is cut there; it cannot widen the page.
    const long = await draw(page, 168, { 0: "Monday 28", 167: "Wednesday 30 December" }, { legacy: true });
    expect(long.ticks[1].right, "the text does run past the panel").toBeGreaterThan(long.card);
    expect(long.page).toBe(size.width);
  });
}

test("desktop: names beside the strip, and every tick text that fits starts at its column", async ({ page }) => {
  await open(page, { width: 1440, height: 1000 });
  const m = await measure(page, "#heat-start");
  expect(m.page).toBe(1440);
  expect(m.cells[0].top).toBeCloseTo(m.label.top, 0);
  expect(m.cells[0].left).toBeCloseTo(m.label.right, 0);
  expect(m.label.right - m.label.left).toBeCloseTo(144, 0);
  expect(expectTicksInPlace(m, "desktop").map((t) => t.text)).toEqual(days);
  // One line of legend at the right, the ramp its fixed 8rem.
  expect(m.ramp).toBeCloseTo(128, 0);
  expect(m.legendTexts[1].right).toBeCloseTo(m.grid, 0);
  expect(Math.abs(m.legendTexts[0].top - m.legendTexts[1].top)).toBeLessThan(1);
});

test("readout: the line follows pointer and keyboard, a press selects and offers its actions, and nothing moves", async ({ page }) => {
  await open(page, { width: 1200, height: 900 });
  await page.evaluate(() => (window as any).heatmapReadout());
  const cell = (r: number, c: number) => page.locator(`#heat-readout [data-row="${r}"][data-column="${c}"]`);
  const point = page.locator("#heat-readout .ds-heatmap__point"), chosen = page.locator("#heat-readout .ds-heatmap__chosen"), link = chosen.getByRole("link", { name: "Open node" });
  const height = async () => (await page.locator("#heat-readout").boundingBox())!.height;
  const before = await height();
  await cell(1, 5).hover();
  await expect(point).toHaveText("Bear Valley Ridge Solar Relay · h5: 6/min");
  expect(await height()).toBe(before);
  await cell(1, 5).click();
  await expect(point).toBeEmpty();
  await expect(cell(1, 5)).toHaveAttribute("aria-pressed", "true");
  await expect(chosen).toContainText("Bear Valley Ridge Solar Relay · h5: 6/min");
  await expect(link).toBeVisible();
  expect(await height()).toBe(before);
  // Another cell is read over the choice, which is back once the pointer is off the strip.
  await cell(0, 3).hover();
  await expect(point).toContainText("h3: no reading");
  await expect(link).toBeHidden();
  await page.mouse.move(2, 2);
  await expect(link).toBeVisible();
  // Pressing it again lets go.
  await cell(1, 5).click();
  await expect(cell(1, 5)).toHaveAttribute("aria-pressed", "false");
  await expect(link).toHaveCount(0);
  await expect(point).toContainText("h5: 6/min");
  await page.keyboard.press("ArrowRight");
  await expect(cell(1, 6)).toBeFocused();
  await expect(point).toContainText("h6: 7/min");
  await page.keyboard.press("Enter");
  await expect(chosen).toContainText("h6: 7/min");
  await expect(link).toBeVisible();
});

test("readout: a cell at the bottom of the window is read steadily and can be pressed", async ({ page }) => {
  await open(page, { width: 1200, height: 500 });
  await page.evaluate(() => (window as any).heatmapReadout(60));
  // The middles of the last two rows wholly in the window; between rows there is a gap that names nothing.
  const rows = await page.locator('#heat-readout [data-column="5"]').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).filter((r) => r.bottom <= innerHeight).slice(-2).map((r) => r.top + r.height / 2));
  expect(rows[1]).toBeGreaterThan(470);
  for (const y of rows) {
    await page.mouse.move(700, 200);
    await page.mouse.move(700, y);
    const point = page.locator("#heat-readout .ds-heatmap__point");
    await expect(point).toContainText("/min");
    const said = await point.innerText();
    await page.mouse.down(); await page.mouse.up();
    await expect(page.locator("#heat-readout .ds-heatmap__chosen [role=status]")).toHaveText(said);
    await page.locator('#heat-readout [aria-pressed="true"]').evaluate((el: HTMLElement) => el.click());
    await expect(page.locator('#heat-readout [aria-pressed="true"]')).toHaveCount(0);
  }
});

test("readout: from a selected cell the mouse reaches what the line offers, though the line lies over other cells", async ({ page }) => {
  await open(page, { width: 1200, height: 500 });
  await page.evaluate(() => (window as any).heatmapReadout(60));
  const cell = page.locator('#heat-readout [data-row="4"][data-column="5"]'), link = page.locator("#heat-readout .ds-heatmap__chosen a");
  await cell.click();
  // The name is long enough for the link to stand over the strip, not over the names beside it.
  const at = (await link.boundingBox())!, strip = (await page.locator('#heat-readout [data-row="4"][data-column="0"]').boundingBox())!;
  expect(at.x + at.width).toBeGreaterThan(strip.x); expect(at.y).toBeGreaterThan(440);
  await page.mouse.move(at.x + at.width - 4, at.y + at.height / 2, { steps: 25 });
  await expect(link).toBeVisible();
  await page.mouse.down(); await page.mouse.up();
  await expect(page).toHaveURL(/#open$/);
  await expect(cell).toHaveAttribute("aria-pressed", "true");
});

test("readout: the line and the tab stop follow what a render changed under them", async ({ page }) => {
  await open(page, { width: 1200, height: 900 });
  await page.evaluate(() => (window as any).heatmapReadout(4, 0));
  const cell = (r: number, c: number) => page.locator(`#heat-readout [data-row="${r}"][data-column="${c}"]`);
  const point = page.locator("#heat-readout .ds-heatmap__point"), stops = page.locator('#heat-readout [data-row][tabindex="0"]');
  await cell(1, 5).hover();
  await expect(point).toContainText("h5: 6/min");
  // The hours move on by one under a pointer at rest.
  await page.evaluate(() => (window as any).heatmapReadout(4, 1));
  await expect(point).toContainText("h6: 7/min");
  await cell(1, 5).click();
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("ArrowDown");
  await expect(cell(3, 5)).toBeFocused();
  await page.evaluate(() => (window as any).heatmapReadout(2, 1));
  await expect(stops).toHaveCount(1);
  await expect(point).toBeEmpty();
});

test("readout by touch: letting go of a cell leaves no reading behind", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 390, height: 800 } }), page = await context.newPage();
  await open(page, { width: 390, height: 800 });
  await page.evaluate(() => (window as any).heatmapReadout(3));
  const cell = page.locator('#heat-readout [data-row="1"][data-column="5"]');
  await cell.tap(); await expect(cell).toHaveAttribute("aria-pressed", "true");
  await cell.tap(); await expect(cell).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#heat-readout .ds-heatmap__readout")).toHaveText("");
  await context.close();
});

test("readout on a phone: a strip taller than the screen keeps the selected cell's line in view", async ({ page }) => {
  await open(page, { width: 390, height: 500 });
  await page.evaluate(() => (window as any).heatmapReadout(20));
  const line = page.locator("#heat-readout .ds-heatmap__readout");
  // With nothing to say it covers no row.
  await expect(line).toHaveCSS("position", "static");
  await page.locator('#heat-readout [data-row="1"][data-column="5"]').click();
  await expect(page.locator("#heat-readout .ds-heatmap__chosen a")).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});
