/**
 * prepare.mjs — the workspace a fresh agent implements from: SPEC.md and a brief, nothing else.
 *
 * Usage: node experiments/prose-only/prepare.mjs --sections 5.1,5.2,5.3,5.4 --out <dir>
 *
 * <dir> must be outside this repository, or the agent can find the reference compiler and the
 * answers. It gets SPEC.md, copied verbatim, and BRIEF.md, which names the sections under study and
 * the interface the evaluator must export. Hand the agent the directory and tell it to read nothing
 * else; the run is only as independent as that instruction is obeyed.
 *
 * The agent writes evaluate.mjs into the same directory. triage.mjs then runs it against the
 * conformance vectors.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function brief(sections) {
  const list = sections.map((s) => `§${s}`).join(", ");
  return `# Brief

Implement an in-memory evaluator for the OpenPredicate filter language from \`SPEC.md\` in this
directory. Read nothing else: not the web, not other files on this machine, not any OpenPredicate
package. The point of the exercise is to find out what the prose alone says, so where it is unclear,
do not look for another source. Choose a reading and record it.

**The sections under study are ${list}.** Implement them with particular care. Implement the rest of
the \`core\` profile (§2.1) too, along with whatever of §3 and §4 those operators depend on, because
a filter rarely uses one operator alone. Throw an \`Error\` for any operator outside \`core\` and the
sections under study.

Write \`evaluate.mjs\` in this directory, an ES module with no imports. It exports two things:

\`\`\`js
// records: an array of JSON objects, each with a string \`id\`. filter: a parsed filter document.
// Returns the ids of the records the filter matches, in any order.
export function evaluate(records, filter) { … }

// Every place where you had to interpret the prose: what it says, and what you decided.
export const READINGS = [
  { section: "4.1", quote: "<the words you relied on, verbatim>", reading: "<what you implemented>" },
  …
];
\`\`\`

Put a \`READINGS\` entry wherever the text is ambiguous, silent, or could be read two ways, and
wherever a decision is not obvious from the operator's name. A filter is assumed to be valid against
the grammar. You need not validate it, or produce the §8 error objects.

You will not be shown test cases, and must not write any against records you invent and then treat
them as the specification. When you are done, reply with the number of \`READINGS\` and the one you
are least sure of.
`;
}

function main(argv) {
  const { values } = parseArgs({ args: argv, options: { sections: { type: "string" }, out: { type: "string" } } });
  if (!values.sections || !values.out) {
    process.stderr.write("usage: prepare.mjs --sections 5.1,5.2 --out <dir outside the repository>\n");
    return 2;
  }
  const out = resolve(values.out);
  // Checked before anything is created, so a refused path leaves nothing behind.
  if ([root, realpathSync(root)].some((r) => !relative(r, out).startsWith(".."))) {
    process.stderr.write(`${out} is inside the repository; the agent would see the reference compiler\n`);
    return 2;
  }
  mkdirSync(out, { recursive: true });
  if (readdirSync(out).length && !existsSync(join(out, "BRIEF.md"))) {
    process.stderr.write(`${out} is not empty\n`);
    return 2;
  }
  copyFileSync(join(root, "SPEC.md"), join(out, "SPEC.md"));
  writeFileSync(join(out, "BRIEF.md"), brief(values.sections.split(",").map((s) => s.trim())));
  process.stdout.write(`${out}: SPEC.md, BRIEF.md\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
