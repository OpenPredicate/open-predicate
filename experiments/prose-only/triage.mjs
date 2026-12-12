/**
 * triage.mjs — run an evaluator written from the prose against the conformance vectors, and lay out
 * each disagreement as the material of a spec-ambiguity issue.
 *
 * Usage: node experiments/prose-only/triage.mjs <dir> [--sections 5.1,5.2] [--json]
 *
 * <dir> is a workspace from prepare.mjs, with the agent's evaluate.mjs in it. For each vector the
 * evaluator gets wrong, the report gives the filter, both answers, the sections the vector cites
 * and the sections its operators are defined in, and the READINGS the agent recorded for those
 * sections: what the prose said to it, beside what the vector says it means.
 *
 * Deciding which is wrong is not this script's job. A disagreement is an agent mistake, a vector
 * bug or a real ambiguity, and a person decides which (see README.md).
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { DEFAULT_VECTORS, runConformance } from "../../tools/conformance.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Operator → the SPEC.md section that defines it, read from the headings that name operators. */
export function operatorSections(spec = readFileSync(join(root, "SPEC.md"), "utf8")) {
  const map = new Map([["$and", ["4.1"]], ["$or", ["4.1"]], ["$nor", ["4.1"]]]);
  for (const [, section, title] of spec.matchAll(/^###\s+(\d+\.\d+)\s+(.*)$/gm)) {
    for (const [, op] of title.matchAll(/`(\$[A-Za-z]+)`/g)) map.set(op, [...(map.get(op) ?? []), section]);
  }
  return map;
}

/** The sections a filter's operators come from. A bare scalar is §5.1's shorthand for `$eq`. */
export function sectionsOf(filter, map) {
  const found = new Set();
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (key.startsWith("$")) (map.get(key) ?? []).forEach((s) => found.add(s));
      else if (value === null || typeof value !== "object") found.add("5.1");
      walk(value);
    }
  };
  walk(filter);
  return [...found].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

const strip = (s) => s.replace(/^§/, "");
const covers = (reading, sections) => sections.some((s) => s === reading || s.startsWith(`${reading}.`));

export async function triage(evaluate, readings, { suite, studied = [], map = operatorSections() } = {}) {
  const outcome = await runConformance(evaluate, suite);
  const byId = new Map(suite.vectors.map((v) => [v.id, v]));
  const touched = new Set();
  const disagreements = [];
  for (const vector of suite.vectors) sectionsOf(vector.filter, map).forEach((s) => touched.add(s));
  for (const result of outcome.results.filter((r) => !r.pass)) {
    const vector = byId.get(result.id.split(" ")[0]);
    const cited = (vector.sections ?? []).map(strip);
    const operators = sectionsOf(vector.filter, map);
    const relevant = [...new Set([...cited, ...operators])];
    disagreements.push({
      id: result.id,
      title: vector.title,
      filter: vector.filter,
      expected: result.expected,
      actual: result.actual ?? null,
      error: result.error ?? null,
      cited,
      operators,
      studied: relevant.some((s) => studied.includes(s)),
      readings: readings.filter((r) => covers(String(r.section).replace(/^§/, ""), relevant)),
    });
  }
  return {
    passed: outcome.passed,
    failed: outcome.failed,
    uncovered: studied.filter((s) => !touched.has(s)),
    readings: readings.length,
    disagreements,
  };
}

export function report({ passed, failed, uncovered, readings, disagreements }) {
  const lines = [`${passed} passed, ${failed} failed. The agent recorded ${readings} readings.`];
  if (uncovered.length) lines.push(`No vector uses an operator from ${uncovered.map((s) => `§${s}`).join(", ")}, so the run says nothing about it.`);
  for (const d of disagreements) {
    lines.push("", `## ${d.id}: ${d.title}${d.studied ? "" : " (outside the sections under study)"}`, "");
    lines.push(`- filter: \`${JSON.stringify(d.filter)}\``);
    lines.push(`- vector: \`${JSON.stringify(d.expected)}\``);
    lines.push(d.error ? `- evaluator threw: ${d.error}` : `- evaluator: \`${JSON.stringify(d.actual)}\``);
    lines.push(`- cited: ${d.cited.map((s) => `§${s}`).join(", ") || "none"}; operators from ${d.operators.map((s) => `§${s}`).join(", ") || "none"}`);
    if (!d.readings.length) lines.push("- the agent recorded no reading for these sections");
    for (const r of d.readings) lines.push(`- reading §${String(r.section).replace(/^§/, "")}: "${r.quote}" → ${r.reading}`);
  }
  return `${lines.join("\n")}\n`;
}

async function main(argv) {
  const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { sections: { type: "string" }, json: { type: "boolean" } } });
  if (positionals.length !== 1) {
    process.stderr.write("usage: triage.mjs <dir> [--sections 5.1,5.2] [--json]\n");
    return 2;
  }
  const mod = await import(pathToFileURL(resolve(positionals[0], "evaluate.mjs")).href);
  const suite = JSON.parse(readFileSync(DEFAULT_VECTORS, "utf8"));
  const studied = values.sections ? values.sections.split(",").map((s) => s.trim()) : [];
  const outcome = await triage(mod.evaluate, mod.READINGS ?? [], { suite, studied });
  process.stdout.write(values.json ? `${JSON.stringify(outcome, null, 2)}\n` : report(outcome));
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
