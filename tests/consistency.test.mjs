/**
 * consistency.test.mjs — the prose cannot quietly disagree with the repository.
 *
 * A specification is read, not run, so the defects a compiler would catch in code land here as
 * text: a cross-reference to a section that was renumbered, a link to a file that moved, a count
 * that was true two releases ago. Each test below turns one kind of claim into a check.
 *
 * Historical documents are deliberately out of scope. CHANGELOG.md entries and decision records
 * describe the specification as it was when they were written; they are superseded, not
 * rewritten, so a § in them that no longer matches today's numbering is correct.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(root, p), "utf8");
const tracked = (...patterns) =>
  execFileSync("git", ["ls-files", ...patterns], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

const HISTORICAL = (p) => p === "CHANGELOG.md" || p.startsWith("decisions/");

const sections = new Set(
  [...read("SPEC.md").matchAll(/^#{2,3} (\d+(?:\.\d+)?)\.? /gm)].map((m) => m[1]),
);

test("every § cited outside the historical record exists in SPEC.md", () => {
  const files = tracked("*.md", "*.mjs", "*.yml", "*.json").filter((p) => !HISTORICAL(p));
  const missing = [];
  for (const file of files) {
    for (const m of read(file).matchAll(/(.{0,24})§ ?(\d+(?:\.\d+)*)/g)) {
      // A § after another document's name points into that document, not this one.
      if (/(RFC ?\d+|ECMA-\d+|BCP ?\d+|COMPARISON)\S*\s*$/i.test(m[1])) continue;
      if (!sections.has(m[2])) missing.push(`${file}: §${m[2]}`);
    }
  }
  assert.deepEqual(missing, [], `sections SPEC.md does not have:\n  ${missing.join("\n  ")}`);
});

test("every relative link in the Markdown points at a file that exists", () => {
  const broken = [];
  for (const file of tracked("*.md")) {
    for (const m of read(file).matchAll(/\]\((?!https?:|mailto:|#)([^)\s]+)\)/g)) {
      const target = m[1].split("#")[0];
      if (target && !existsSync(join(root, dirname(file), target))) {
        broken.push(`${file} → ${m[1]}`);
      }
    }
  }
  assert.deepEqual(broken, [], `dead relative links:\n  ${broken.join("\n  ")}`);
});

const schema = JSON.parse(read("open-predicate-schema.json"));
const operators = new Set(Object.values(schema["x-profiles"]).flat());

test("every stated operator count is the grammar's", () => {
  const wrong = [];
  for (const file of ["README.md", "CONTRIBUTING.md", "experiments/filter-to-sql/README.md"]) {
    for (const m of read(file).matchAll(/\b(\d+) operators\b/g)) {
      if (Number(m[1]) !== operators.size) wrong.push(`${file}: "${m[0]}"`);
    }
  }
  assert.deepEqual(wrong, [], `the grammar has ${operators.size} operators:\n  ${wrong.join("\n  ")}`);
});

test("the fixture counts CONTRIBUTING.md states are the fixture set's", () => {
  const count = (kind) =>
    readdirSync(join(root, "tests/fixtures", kind)).filter((f) => f.endsWith(".json")).length;
  const claims = [...read("CONTRIBUTING.md").matchAll(/\b(\d+) valid and (\d+) invalid\b/g)];
  assert.ok(claims.length > 0, "CONTRIBUTING.md no longer states the fixture counts");
  for (const [text, valid, invalid] of claims) {
    assert.equal(Number(valid), count("valid"), `"${text}" — tests/fixtures/valid disagrees`);
    assert.equal(Number(invalid), count("invalid"), `"${text}" — tests/fixtures/invalid disagrees`);
  }
});

test("every operator in the grammar is in the README operator reference", () => {
  const readme = read("README.md");
  const missing = [...operators].filter((op) => !readme.includes(`\`${op}\``));
  assert.deepEqual(missing, [], `operators missing from README.md: ${missing.join(", ")}`);
});
