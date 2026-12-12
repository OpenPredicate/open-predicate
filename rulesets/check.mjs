#!/usr/bin/env node
/**
 * check.mjs — the Spectral ruleset reports exactly what each fixture says it should.
 *
 *   node rulesets/check.mjs          (npm run test:ruleset)
 *
 * Every file in fixtures/ opens with `# expect: <rule>, <rule>` (empty for a file that must
 * pass), and both OpenAPI examples must pass. The ruleset is linted with a pinned Spectral
 * through npx, because CONTRIBUTING.md keeps the dev toolchain to ajv: so this is not part of
 * `npm test`, and needs the network the first time it runs. CI runs it beside the OpenAPI lint.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Pinned: bump it deliberately, in a PR of its own, as with the Redocly lint. */
const SPECTRAL = "@stoplight/spectral-cli@6.17.1";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const ruleset = join(here, "openpredicate.spectral.yaml");

const expected = new Map();
for (const name of readdirSync(join(here, "fixtures")).filter((f) => f.endsWith(".yaml"))) {
  const file = join(here, "fixtures", name);
  const line = readFileSync(file, "utf8").match(/^# expect:(.*)$/m);
  assert.ok(line, `${name} has no "# expect:" line`);
  assert.equal(name.startsWith("pass-"), line[1].trim() === "", `${name}: a pass- fixture expects nothing, a fail- fixture expects something`);
  expected.set(file, line[1].split(",").map((s) => s.trim()).filter(Boolean).sort());
}
for (const example of ["openapi-3.1-post-search.yaml", "openapi-3.2-query-method.yaml"]) {
  expected.set(join(root, "examples", example), []);
}

let output;
try {
  output = execFileSync("npx", ["--yes", SPECTRAL, "lint", ...expected.keys(), "--ruleset", ruleset, "--format", "json", "--quiet"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
} catch (error) {
  // Spectral exits non-zero whenever it finds an error, which the fail- fixtures exist to cause.
  if (!error.stdout) throw error;
  output = error.stdout;
}

const found = new Map([...expected.keys()].map((f) => [f, new Set()]));
for (const result of JSON.parse(output)) {
  // Only this ruleset's rules: anything else (a parse error, say) is a broken fixture.
  assert.ok(result.code.startsWith("openpredicate-"), `${relative(root, result.source)}: ${result.code}: ${result.message}`);
  found.get(result.source)?.add(result.code);
}

const wrong = [];
for (const [file, codes] of expected) {
  const got = [...found.get(file)].sort();
  if (JSON.stringify(got) !== JSON.stringify(codes)) wrong.push(`${relative(root, file)}: expected [${codes}], got [${got}]`);
}
const rules = readFileSync(ruleset, "utf8").match(/^ {2}(openpredicate-[\w-]+):$/gm).map((r) => r.trim().slice(0, -1));
const exercised = new Set([...expected.values()].flat());
for (const rule of rules) if (!exercised.has(rule)) wrong.push(`${rule}: no fail- fixture expects it`);

assert.deepEqual(wrong, [], `\n  ${wrong.join("\n  ")}`);
console.log(`ruleset: ${rules.length} rules, ${expected.size} documents, all as expected`);
