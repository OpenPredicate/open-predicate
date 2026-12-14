/**
 * conformance.mjs — run the conformance vectors against an implementation.
 *
 * Usage:
 *   open-predicate-generate conformance --module <file.mjs> [--profile <name> | --vectors <file.json>] [--conflated <path>]… [--json]
 *   open-predicate-generate conformance --url <endpoint>    [--profile <name> | --vectors <file.json>] [--conflated <path>]… [--json]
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
 * --conflated <path>
 *           A path whose store cannot tell an absent field from a null one, such as a nullable
 *           SQL column. Repeat it for each such path. SPEC.md §4.2 recommends rejecting $exists
 *           there, and §2.1 lets that rejection conform to core. A vector that uses $exists on
 *           the path then also passes when the filter is rejected with unsupported-operator at
 *           that $exists. An answer is still checked against `expect`. The path is matched as the
 *           filter writes it: inside $some or $every that is the element's member (§3.4), so
 *           `boosterDue` names the one in {"vaccinations": {"$some": {"boosterDue": …}}}.
 *           The runner reads a rejection from what the module throws, or from the body of a
 *           non-2xx response: an object with a `type` (a problem type URI or the bare condition)
 *           and a `pointer`, at the top level or under `problem`. The pointer may be into the
 *           request body (/filter/microchip/$exists) or into the filter (/microchip/$exists).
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

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isPath = (key) => !key.startsWith("$") || key.startsWith("$$");
const pointerTo = (segments) => segments.map((s) => `/${String(s).replaceAll("~", "~0").replaceAll("/", "~1")}`).join("");

/**
 * Every `$exists` in a filter: the path it is on, as the filter writes it, and a JSON Pointer to
 * it from the filter's root. Only members that hold filters or constraints are walked. An operand
 * such as a `$literal` object is data, and a key inside it is not a path.
 */
export function existsClauses(filter) {
  const found = [];
  const inFilter = (node, at) => {
    if (!isObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$and" || key === "$or" || key === "$nor") {
        if (Array.isArray(value)) value.forEach((member, i) => inFilter(member, [...at, key, i]));
      } else if (key === "$not") inFilter(value, [...at, key]);
      else if (isPath(key)) inConstraint(value, [...at, key], key);
    }
  };
  // `path` is null for a constraint on a quantified element itself, which has no path.
  const inConstraint = (node, at, path) => {
    if (!isObject(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === "$exists" && path !== null) found.push({ path, pointer: pointerTo([...at, key]) });
      else if (key === "$not") inConstraint(value, [...at, key], path);
      else if (key === "$some" || key === "$every") {
        // The operand is a Filter over the element's members or a constraint on the element.
        // Walking it as both is safe: each walk only looks at the members its own shape allows.
        inFilter(value, [...at, key]);
        inConstraint(value, [...at, key], null);
      }
    }
  };
  inFilter(filter, []);
  return found;
}

/** The §8 condition and pointer a rejection carries, or null when it carries no condition. */
function rejectionOf(error) {
  for (const candidate of [error, error?.problem, error?.cause]) {
    if (!isObject(candidate)) continue;
    const type = candidate.type ?? candidate.condition;
    if (typeof type === "string") return { condition: type.split("/").at(-1), pointer: candidate.pointer };
  }
  return null;
}

const messageOf = (error) => (error instanceof Error ? error.message : isObject(error) ? JSON.stringify(error) : String(error));

/**
 * Runs every vector through `evaluate` and reports each one. Never throws for a failing
 * implementation: a throw, a rejection or a malformed answer is that vector's failure.
 *
 * `conflated` lists the paths whose store cannot tell absent from null (SPEC.md §2.1, §4.2). A
 * vector that uses `$exists` on one of them also passes when the filter is rejected with
 * `unsupported-operator` at one of those `$exists` clauses. Any other rejection still fails.
 */
export async function runConformance(evaluate, suite, { conflated = [] } = {}) {
  const declared = new Set(conflated);
  const results = [];
  const once = async (vector, label = vector.id) => {
    const result = { id: label, title: vector.title, sections: vector.sections ?? [], expected: [...vector.expect].sort() };
    const excusable = existsClauses(vector.filter).filter((c) => declared.has(c.path));
    try {
      // A fresh copy each time, so an implementation that mutates its input cannot leak state
      // from one vector into the next.
      result.actual = idsOf(await evaluate(structuredClone(suite.records), structuredClone(vector.filter))).sort();
      result.pass = sameSet(result.actual, result.expected);
    } catch (error) {
      result.pass = false;
      result.error = messageOf(error);
      const rejection = excusable.length ? rejectionOf(error) : null;
      if (rejection) {
        const at = excusable.find((c) => rejection.pointer === c.pointer || rejection.pointer === `/filter${c.pointer}`);
        if (at && rejection.condition === "unsupported-operator") {
          result.pass = true;
          result.rejected = { condition: rejection.condition, pointer: rejection.pointer, path: at.path };
          delete result.error;
        } else {
          const want = excusable.map((c) => `/filter${c.pointer}`).join(" or ");
          result.error += ` (on the conflated path "${excusable[0].path}" this vector may be rejected only with unsupported-operator at ${want}; this was ${rejection.condition} at ${rejection.pointer ?? "no pointer"})`;
        }
      }
    }
    return result;
  };
  for (const vector of suite.vectors) results.push(await once(vector));
  const recheck = await once(suite.vectors[0], `${suite.vectors[0].id} (again, after every other vector)`);
  results.push(recheck);
  return {
    profile: suite.profile,
    grammar: suite.grammar,
    conflated: [...declared],
    passed: results.filter((r) => r.pass).length,
    rejected: results.filter((r) => r.rejected).length,
    failed: results.filter((r) => !r.pass).length,
    results,
  };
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
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${text.slice(0, 200)}`);
      try {
        error.problem = JSON.parse(text);
      } catch {
        // Not JSON, so it carries no condition the runner can read.
      }
      throw error;
    }
    return JSON.parse(text);
  };
}

export async function moduleEvaluator(path) {
  const mod = await import(pathToFileURL(resolve(path)).href);
  const evaluate = mod.evaluate ?? mod.default;
  if (typeof evaluate !== "function") throw new Error(`${path} exports neither evaluate nor a default function`);
  return evaluate;
}

function report({ profile, grammar, conflated, passed, rejected, failed, results }) {
  const lines = [`OpenPredicate conformance: profile ${profile}, grammar ${grammar}`];
  if (conflated.length) lines.push(`Paths declared to conflate absent and null: ${conflated.join(", ")}`);
  lines.push("");
  for (const r of results) {
    if (r.pass) {
      lines.push(`ok    ${r.id}  ${r.title}${r.rejected ? `  (rejected: ${r.rejected.condition} at ${r.rejected.pointer})` : ""}`);
      continue;
    }
    lines.push(`FAIL  ${r.id}  ${r.title}${r.sections.length ? `  (SPEC.md ${r.sections.join(", ")})` : ""}`);
    if (r.error) lines.push(`        error:    ${r.error}`);
    else {
      lines.push(`        expected: ${JSON.stringify(r.expected)}`);
      lines.push(`        actual:   ${JSON.stringify(r.actual)}`);
    }
  }
  lines.push("", `${passed} passed${rejected ? ` (${rejected} by rejecting $exists on a conflated path)` : ""}, ${failed} failed`);
  return `${lines.join("\n")}\n`;
}

/** The CLI. Returns the exit code rather than exiting, so it can be tested in-process. */
export async function conformanceMain(argv, { stdout = process.stdout, stderr = process.stderr } = {}) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { module: { type: "string" }, url: { type: "string" }, vectors: { type: "string" }, profile: { type: "string" }, conflated: { type: "string", multiple: true }, json: { type: "boolean" }, help: { type: "boolean", short: "h" } },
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
  const outcome = await runConformance(evaluate, suite, { conflated: values.conflated ?? [] });
  stdout.write(values.json ? `${JSON.stringify(outcome)}\n` : report(outcome));
  return outcome.failed === 0 ? 0 : 1;
}
