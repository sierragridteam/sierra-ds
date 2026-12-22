import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../packages/design-system/src/styles/", import.meta.url);

test("no stylesheet repeats an identical rule", () => {
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".css"))) {
    const css = readFileSync(new URL(file, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const seen = new Map();
    // Top-level and nested rules alike: "selector { declarations }" with no inner braces.
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const key = `${selector.trim().replace(/\s+/g, " ")} {${body.replace(/\s+/g, " ").trim()}}`;
      if (/^@|^\d|^from$|^to$/.test(selector.trim())) continue;
      assert.ok(!seen.has(key), `${file}: duplicate rule ${key.slice(0, 80)}`);
      seen.set(key, true);
    }
  }
});

test("a rule in a max-width block is not followed by a plain rule for the same selector that sets the same property", () => {
  // Same specificity, so the later one wins and the narrow-screen rule never applies
  // (the heatmap's phone layout up to 0.9.13). The narrow rule goes after the rule it replaces.
  const longhand = (p) => [p, p.replace(/-(top|right|bottom|left|inline|block|inline-start|inline-end|block-start|block-end|x|y|width|style|color|columns|rows|column|row)$/, ""), p.split("-")[0]];
  const overlap = (a, b) => a.filter((p) => b.some((q) => longhand(p).includes(q) || longhand(q).includes(p)));
  const rules = (text) => [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ at: m.index, selectors: m[1].trim().split(/\s*,\s*/).map((s) => s.replace(/\s+/g, " ")), props: m[2].split(";").map((d) => d.split(":")[0].trim()).filter((p) => p && !p.startsWith("--")) }))
    .filter((r) => !/^@|^\d|^from$|^to$/.test(r.selectors[0]));
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".css"))) {
    // Comments blanked in place, so offsets stay those of the file.
    const css = readFileSync(new URL(file, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
    const line = (i) => css.slice(0, i).split("\n").length;
    // Top-level blocks: at-rules with their span, so plain rules are those outside all of them.
    const blocks = [];
    for (const m of css.matchAll(/@(media|container|supports)([^{]*)\{/g)) {
      let depth = 0, end = m.index;
      for (let i = m.index + m[0].length - 1; i < css.length; i++) {
        if (css[i] === "{") depth++;
        if (css[i] === "}" && --depth === 0) { end = i; break; }
      }
      blocks.push({ kind: m[1], query: m[2].trim(), start: m.index + m[0].length, end });
    }
    const plain = rules(css).filter((r) => !blocks.some((b) => r.at >= b.start && r.at < b.end));
    let narrow = 0;
    for (const block of blocks.filter((b) => b.kind === "media" && /max-width/.test(b.query))) {
      for (const rule of rules(css.slice(block.start, block.end))) {
        narrow++;
        for (const selector of rule.selectors)
          for (const later of plain.filter((r) => r.at > block.end && r.selectors.includes(selector))) {
            const lost = overlap(rule.props, later.props);
            assert.deepEqual(lost, [], `${file}: ${selector} sets ${lost.join(", ")} for ${block.query} at line ${line(block.start + rule.at)}, and again for every width at line ${line(later.at)}`);
          }
      }
    }
    if (file === "components.css") assert.ok(narrow > 20, "the narrow-screen rules were found");
  }
});
