/**
 * conformance.mjs — run the conformance vectors against an implementation.
 *
 * Usage:
 *   open-predicate-generate conformance --module <file.mjs> [--profile <name> | --vectors <file.json>] [--json]
 *   open-predicate-generate conformance --url <endpoint>    [--profile <name> | --vectors <file.json>] [--json]
 *
 * From the registry: `npx @open-predicate/open-predicate conformance …`.
 *
 * --module  An ES module exporting `evaluate(records, filter)` (or a default export of that
 *           function). It returns, or resolves to, the matching records or their ids.
 * --url     An endpoint that answers `POST { "filter": … }` with the matching records or ids:
 *           a JSON array, or an object holding one under `items`, `data` or `results`. The
 *           service must be serving exactly the vector file's `records`; this command cannot
 *           load them for you.
 * --profile The package's vectors for one SPEC.md §2.1 profile: core (the default), strings, regex,
 *           ranges, types, collections or refs. A profile's vectors use core operators too. text
 *           has none, because §5.12 leaves free-text matching to the server.
 * --vectors A vector file of your own, in conformance/vectors.schema.json's format.
 * --json    One JSON object on stdout instead of the report.
 *
 * Exits 0 when every vector passes, 1 when any fails, 2 on a usage error.
 *
 * After the vectors it runs the first one again. A vector that damaged the store, as an
 * interpolated `DROP TABLE` would, then shows up as a failure of its own rather than as a run of
 * unrelated ones.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
export const VECTORS_DIR = join(here, "..", "conformance");
export const DEFAULT_VECTORS = join(VECTORS_DIR, "core.json");
export const PROFILES = ["core", "strings", "regex", "ranges", "types", "collections", "refs"];

/** The ids in an answer, which may be records or ids. */
function idsOf(answer) {
  const list = Array.isArray(answer)
    ? answer
    : answer && typeof answer === "object"
      ? (answer.items ?? answer.data ?? answer.results)
      : undefined;
  if (!Array.isArray(list)) {
    throw new Error("expected an array of records or ids, or an object with items, data or results");
  }
  return list.map((item) => (item && typeof item === "object" ? item.id : item));
}

const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));

/**
 * Runs every vector through `evaluate` and reports each one. Never throws for a failing
 * implementation: a throw, a rejection or a malformed answer is that vector's failure.
 */
export async function runConformance(evaluate, suite) {
  const results = [];
  const once = async (vector, label = vector.id) => {
    const result = { id: label, title: vector.title, sections: vector.sections ?? [], expected: [...vector.expect].sort() };
    try {
      // A fresh copy each time, so an implementation that mutates its input cannot leak state
      // from one vector into the next.
      result.actual = idsOf(await evaluate(structuredClone(suite.records), structuredClone(vector.filter))).sort();
      result.pass = sameSet(result.actual, result.expected);
    } catch (error) {
      result.pass = false;
      result.error = error instanceof Error ? error.message : String(error);
    }
    return result;
  };
  for (const vector of suite.vectors) results.push(await once(vector));
  const recheck = await once(suite.vectors[0], `${suite.vectors[0].id} (again, after every other vector)`);
  results.push(recheck);
  return { profile: suite.profile, grammar: suite.grammar, passed: results.filter((r) => r.pass).length, failed: results.filter((r) => !r.pass).length, results };
}

/** An `evaluate` that asks an HTTP endpoint. */
export function httpEvaluator(url) {
  return async (_records, filter) => {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ filter }),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
}

export async function moduleEvaluator(path) {
  const mod = await import(pathToFileURL(resolve(path)).href);
  const evaluate = mod.evaluate ?? mod.default;
  if (typeof evaluate !== "function") throw new Error(`${path} exports neither evaluate nor a default function`);
  return evaluate;
}

function report({ profile, grammar, passed, failed, results }) {
  const lines = [`OpenPredicate conformance: profile ${profile}, grammar ${grammar}`, ""];
  for (const r of results) {
    if (r.pass) {
      lines.push(`ok    ${r.id}  ${r.title}`);
      continue;
    }
    lines.push(`FAIL  ${r.id}  ${r.title}${r.sections.length ? `  (SPEC.md ${r.sections.join(", ")})` : ""}`);
    if (r.error) lines.push(`        error:    ${r.error}`);
    else {
      lines.push(`        expected: ${JSON.stringify(r.expected)}`);
      lines.push(`        actual:   ${JSON.stringify(r.actual)}`);
    }
  }
  lines.push("", `${passed} passed, ${failed} failed`);
  return `${lines.join("\n")}\n`;
}

/** The CLI. Returns the exit code rather than exiting, so it can be tested in-process. */
export async function conformanceMain(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { module: { type: "string" }, url: { type: "string" }, vectors: { type: "string" }, profile: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
    }));
  } catch (error) {
    stderr.write(`${error.message}\n`);
    return 2;
  }
  if (values.help) {
    stdout.write(`${readFileSync(fileURLToPath(import.meta.url), "utf8").split("*/")[0].replace(/^\/\*\*\n/, "").replace(/^ \* ?/gm, "").trimEnd()}\n`);
    return 0;
  }
  if (Boolean(values.module) === Boolean(values.url)) {
    stderr.write("conformance: give exactly one of --module <file.mjs> or --url <endpoint>\n");
    return 2;
  }
  if (values.profile && values.vectors) {
    stderr.write("conformance: give --profile or --vectors, not both\n");
    return 2;
  }
  if (values.profile && !PROFILES.includes(values.profile)) {
    stderr.write(`conformance: no vectors for profile "${values.profile}"; there are ${PROFILES.join(", ")}\n`);
    return 2;
  }
  const suite = JSON.parse(readFileSync(values.vectors ?? join(VECTORS_DIR, `${values.profile ?? "core"}.json`), "utf8"));
  let evaluate;
  try {
    evaluate = values.module ? await moduleEvaluator(values.module) : httpEvaluator(values.url);
  } catch (error) {
    stderr.write(`conformance: ${error.message}\n`);
    return 2;
  }
  const outcome = await runConformance(evaluate, suite);
  stdout.write(values.json ? `${JSON.stringify(outcome)}\n` : report(outcome));
  return outcome.failed === 0 ? 0 : 1;
}
