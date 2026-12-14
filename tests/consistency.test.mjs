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
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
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

test("GOVERNANCE.md points at decisions/ instead of counting the records", () => {
  // It said "exactly one record" for as long as it took a second to be merged (#16). A count
  // there goes stale with every record, so the document states none (decisions/0007).
  const governance = read("GOVERNANCE.md");
  const number = /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/.source;
  const counts = [...governance.matchAll(new RegExp(`${number}\\s+(?:\\*\\*)?(?:decision\\s+)?records?\\b`, "gi"))].map((m) => m[0]);
  assert.deepEqual(counts, [], "GOVERNANCE.md counts the decision records; point at decisions/ instead");
  const records = readdirSync(join(root, "decisions")).filter((f) => /^\d{4}-.+\.md$/.test(f));
  assert.ok(records.length > 0, "decisions/ has no records");
  for (const m of governance.matchAll(/decisions\/(\d{4}-[^)\s#]+\.md)/g)) {
    assert.ok(records.includes(m[1]), `GOVERNANCE.md links decisions/${m[1]}, which does not exist`);
  }
});

test("every operator in the grammar is in the README operator reference", () => {
  const readme = read("README.md");
  const missing = [...operators].filter((op) => !readme.includes(`\`${op}\``));
  assert.deepEqual(missing, [], `operators missing from README.md: ${missing.join(", ")}`);
});

test("the AGENTS.md block in the README says what SPEC.md and the generator say", () => {
  const block = read("README.md").match(/<!-- agents-md:start -->\n([\s\S]*?)<!-- agents-md:end -->/)?.[1];
  assert.ok(block, "README.md has no <!-- agents-md:start --> … <!-- agents-md:end --> block");

  // Every spec link lands on a heading, slugged the way GitHub and the site both slug it.
  const slug = (h) => h.toLowerCase().replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
  const anchors = new Set([...read("SPEC.md").matchAll(/^#{2,3} (.+)$/gm)].map((m) => slug(m[1])));
  const linked = [...block.matchAll(/openpredicate\.tech\/spec\/#([\w-]+)/g)].map((m) => m[1]);
  assert.ok(linked.length > 0, "the block links no section of the specification");
  for (const a of linked) assert.ok(anchors.has(a), `the block links #${a}, which SPEC.md has no heading for`);

  // The five rejection conditions are §8's, all of them and no others.
  const errors = read("SPEC.md").split(/^## 8\. /m)[1].split(/^## 9\. /m)[0];
  const conditions = [...errors.matchAll(/^\| `([a-z-]+)` \|/gm)].map((m) => m[1]);
  const named = conditions.filter((c) => block.includes(`\`${c}\``));
  assert.deepEqual(named, conditions, "the block does not name every condition in SPEC.md §8");

  // The command is the package's, and it runs as written.
  const pkg = JSON.parse(read("package.json"));
  const command = block.match(/`npx (\S+) <resource\.schema\.json> (.*?)`/);
  assert.ok(command, "the block has no generator command");
  assert.equal(command[1], pkg.name, "the block's npx command names the wrong package");
  const out = join(mkdtempSync(join(tmpdir(), "agents-md-")), "pet.filter.json");
  const bin = Object.values(pkg.bin)[0];
  execFileSync(process.execPath, [join(root, bin), join(root, "examples/pet.schema.json"),
    "--id", "https://api.example.com/schemas/pet.filter.json", "--out", out], { stdio: "pipe" });
  assert.ok(existsSync(out), "the generator command in the block wrote nothing");
  assert.deepEqual(command[2].match(/--[\w-]+/g), ["--id", "--out"], "update this test if the block's flags change");

  // So is the conformance command: the subcommand exists and takes the flag the block gives it.
  const check = block.match(/`npx (\S+) conformance (--[\w-]+) <evaluate\.mjs>`/);
  assert.ok(check, "the block has no conformance command");
  assert.equal(check[1], pkg.name, "the block's conformance command names the wrong package");
  const help = execFileSync(process.execPath, [join(root, bin), "conformance", "--help"], { encoding: "utf8" });
  assert.ok(help.includes(check[2]), `conformance --help does not mention ${check[2]}`);
});

test("the Agent Skill is well-formed, pinned to this grammar, and carries the README's AGENTS.md block", () => {
  const file = "skills/openpredicate/SKILL.md";
  const skill = read(file);
  const front = skill.match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  assert.ok(front, `${file} has no frontmatter`);
  const field = (name) => front.match(new RegExp(`^ *${name}: *"?([^"\\n]*)"?$`, "m"))?.[1];

  // The Agent Skills format: a lowercase-hyphenated name equal to its directory, and a
  // description short enough for an agent's skill index.
  assert.equal(field("name"), "openpredicate");
  assert.match(field("name"), /^[a-z0-9]+(-[a-z0-9]+)*$/);
  assert.ok(field("description")?.length > 0 && field("description").length <= 1024, "description must be 1 to 1024 characters");

  // A skill is copied into other repositories and outlives the version it was written for, so it
  // says which grammar it describes, and that has to be this one.
  assert.equal(field("schema"), schema.$id, "the skill's pinned schema is not this grammar's $id");
  assert.ok(schema.$id.includes(`/v${field("grammar")}/`), "the skill's grammar version is not the one in the $id");
  assert.ok(skill.replace(/\s+/g, " ").includes(`grammar ${field("grammar")}`), "the body does not name the pinned grammar");

  const block = (text) => text.match(/<!-- agents-md:start -->\n([\s\S]*?)<!-- agents-md:end -->/)?.[1];
  assert.ok(block(skill), `${file} has no agents-md block`);
  assert.equal(block(skill), block(read("README.md")), "the skill's AGENTS.md block differs from the README's");
});

test("the schema's root $comment names the grammar version in its $id", () => {
  const schema = JSON.parse(read("open-predicate-schema.json"));
  const version = schema.$id.match(/\/v(\d+\.\d+\.\d+)\//)?.[1];
  assert.ok(version, `no version in ${schema.$id}`);
  assert.match(schema.$comment, new RegExp(`^Version ${version.replaceAll(".", "\\.")}\\.`));
});
