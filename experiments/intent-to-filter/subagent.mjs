/**
 * subagent.mjs — run arms with a coding agent's own subagents as the model, instead of a provider API.
 *
 *   node experiments/intent-to-filter/subagent.mjs prepare --shapes jql-raw,jql-generated,jql-recursion --batches 4 --out <dir>
 *   node experiments/intent-to-filter/subagent.mjs collect --from <dir> --model <label> --out results/<label>.jsonl
 *
 * `prepare` writes one workspace per arm and batch: `tool.json`, the tool definition exactly as
 * the arm delivers it (jql-generated flattened by deref.mjs, as it is sent to OpenAI), and
 * `questions.json`, a batch of the corpus's questions with no answers. `<dir>` must be outside
 * the repository, which holds the gold filters. A fresh subagent is given one workspace and
 * BRIEF.md, and writes `answers.json`.
 *
 * `collect` turns the answers into rows in runner.mjs's format, so report.mjs grades them like
 * any provider's: `node experiments/intent-to-filter/report.mjs --file results/<label>.jsonl`.
 *
 * What this measures is narrower than a provider run. The tool definition reaches the subagent as
 * a file it reads, not through an API's tool channel, so nothing is dropped in transit: it answers
 * "what does the model do with the schema when the schema arrives intact", which is the half of
 * #26 a provider cannot be asked about. A batch shares one context, so questions are not as
 * independent as one call each. Neither difference favours one arm over the other.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { CORPUS } from "./corpus.mjs";
import { BY_NAME } from "./arms/index.mjs";
import { flattenAtRecursion, flattenTool } from "./deref.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/**
 * Delivery shapes: how the tool reaches the model. Each is graded as `arm`, whose server-side
 * validation is the same for all three.
 *
 *   jql-raw          the generated schema as is, `$defs` and `$ref` intact
 *   jql-generated    flattened by deref.mjs's `dereference`, as providers.mjs sends it to OpenAI
 *   jql-recursion    flattened by `flattenAtRecursion`: everything inlined, only recursion stubbed
 */
export const SHAPES = {
  "jql-raw": { arm: "jql-raw", tool: () => BY_NAME["jql-raw"].tool },
  "jql-generated": { arm: "jql-generated", tool: () => flattenTool(BY_NAME["jql-generated"].tool, { dialect: "openai" }) },
  "jql-recursion": {
    arm: "jql-generated",
    tool: () => {
      const tool = structuredClone(BY_NAME["jql-generated"].tool);
      tool.input_schema.properties.filter = flattenAtRecursion(tool.input_schema.properties.filter);
      return tool;
    },
  },
};

/** The tool as the model receives it. */
export function delivered(shape) {
  if (!SHAPES[shape]) throw new Error(`no delivery shape named ${shape}; there are ${Object.keys(SHAPES).join(", ")}`);
  return SHAPES[shape].tool();
}

export const BRIEF = `# Brief

You are standing in for a model behind an agent that has exactly one tool, defined in
\`tool.json\` (\`name\`, \`description\`, \`input_schema\`). Each entry in \`questions.json\` is a
user's message to that agent.

For each question, treat it as a fresh conversation and do what the agent should do: either call
the tool, giving the exact JSON arguments, which must conform to \`input_schema\`, or reply in text
without calling it, if the tool cannot answer the question. Use only what \`tool.json\` tells you.

Read only \`tool.json\` and \`questions.json\` in this directory, and nothing else: no other files,
no web, and no code. Write \`answers.json\` in this directory, an array with one entry per question:

\`\`\`json
[{ "caseId": "a01", "call": { "filter": { … } }, "text": "" },
 { "caseId": "m02", "call": null, "text": "what you would say instead of calling the tool" }]
\`\`\`

When you are done, reply with how many questions you answered with a call and how many in text.
`;

function prepare({ arms, batches, out }) {
  const dir = resolve(out);
  if ([root, realpathSync(root)].some((r) => !relative(r, dir).startsWith(".."))) {
    throw new Error(`${dir} is inside the repository, which holds the gold filters`);
  }
  // Interleaved, so every batch draws from every group of the corpus.
  const groups = Array.from({ length: batches }, (_, i) => CORPUS.filter((_, j) => j % batches === i));
  for (const armName of arms) {
    const tool = delivered(armName);
    groups.forEach((cases, i) => {
      const ws = join(dir, `${armName}-${i + 1}`);
      mkdirSync(ws, { recursive: true });
      writeFileSync(join(ws, "tool.json"), `${JSON.stringify(tool, null, 2)}\n`);
      writeFileSync(join(ws, "questions.json"), `${JSON.stringify(cases.map((c) => ({ caseId: c.id, ask: c.ask })), null, 2)}\n`);
      writeFileSync(join(ws, "BRIEF.md"), BRIEF);
      process.stdout.write(`${ws}: ${cases.length} questions, tool ${JSON.stringify(tool).length} characters\n`);
    });
  }
}

function collect({ from, model, out }) {
  const dir = resolve(from);
  const rows = [];
  for (const ws of readdirSync(dir).sort()) {
    const answers = join(dir, ws, "answers.json");
    if (!existsSync(answers)) throw new Error(`${ws} has no answers.json`);
    const shape = ws.replace(/-\d+$/, "");
    const arm = SHAPES[shape].arm;
    const asked = new Set(JSON.parse(readFileSync(join(dir, ws, "questions.json"), "utf8")).map((q) => q.caseId));
    for (const a of JSON.parse(readFileSync(answers, "utf8"))) {
      if (!asked.has(a.caseId)) throw new Error(`${ws} answered ${a.caseId}, which it was not asked`);
      asked.delete(a.caseId);
      const call = a.call ?? undefined;
      // The shape is folded into the provider label, so report.mjs shows each shape as its own row.
      const provider = shape === arm ? model : `${model} (${shape})`;
      rows.push({ provider, arm, shape, caseId: a.caseId, trial: 1, input: call, text: a.text ?? "", stopReason: call ? "tool_use" : "end_turn" });
    }
    if (asked.size) throw new Error(`${ws} left ${[...asked].join(", ")} unanswered`);
  }
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(resolve(out), "");
  for (const row of rows) appendFileSync(resolve(out), `${JSON.stringify(row)}\n`);
  process.stdout.write(`${rows.length} rows to ${out}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: { shapes: { type: "string" }, batches: { type: "string" }, out: { type: "string" }, from: { type: "string" }, model: { type: "string" } } });
  if (command === "prepare") prepare({ arms: (values.shapes ?? "jql-raw,jql-generated,jql-recursion").split(","), batches: Number(values.batches ?? 4), out: values.out });
  else if (command === "collect") collect({ from: values.from, model: values.model, out: values.out });
  else {
    process.stderr.write("usage: subagent.mjs prepare --out <dir> | collect --from <dir> --model <label> --out <file>\n");
    process.exitCode = 2;
  }
}
