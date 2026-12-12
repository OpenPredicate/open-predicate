// Tests for the PreToolUse guard: the factory's push and hook rules, plus the one this
// repository adds — an accepted decision record is superseded, never edited (GOVERNANCE.md).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const guard = fileURLToPath(new URL("./guard.mjs", import.meta.url));

function run(input) {
  const { status, stderr } = spawnSync(process.execPath, [guard], {
    input: JSON.stringify(input),
    encoding: "utf8",
  });
  return { status, stderr };
}

const bash = (command) => run({ tool_name: "Bash", tool_input: { command } });
const edit = (file_path, tool_name = "Edit") => run({ tool_name, tool_input: { file_path } });

describe("guard: pushes to main", () => {
  for (const command of [
    "git push origin main",
    "git push -u origin HEAD:main",
    "git push origin refs/heads/main",
    "git status && git push origin main",
    "FOO=1 git push origin main",
    "git push --all origin",
    "cat <<'EOF' > notes.txt\nhello\nEOF\ngit push origin main",
  ]) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      const { status, stderr } = bash(command);
      assert.equal(status, 2);
      assert.match(stderr, /main|every branch/);
    });
  }

  for (const command of [
    "git push -u origin spec/x",
    "git push -u origin spec/main-section",
    'git commit -m "Block git push origin main"',
  ]) {
    it(`allows ${JSON.stringify(command)}`, () => assert.equal(bash(command).status, 0));
  }
});

describe("guard: force-push and hooks", () => {
  for (const command of ["git push --force origin x", "git push -f origin x", "git push origin +x"]) {
    it(`blocks ${JSON.stringify(command)}`, () => {
      const { status, stderr } = bash(command);
      assert.equal(status, 2);
      assert.match(stderr, /force-push/);
    });
  }

  it("blocks skipping git hooks", () => {
    assert.equal(bash(["git commit", "--no-verify", "-m x"].join(" ")).status, 2);
  });
});

describe("guard: decision records", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "guard-")), "decisions");
  mkdirSync(dir);
  const accepted = join(dir, "0001-accepted.md");
  const acceptedInline = join(dir, "0002-accepted-inline.md");
  const proposed = join(dir, "0003-proposed.md");
  writeFileSync(accepted, "# 0001 — x\n\n| **Status** | **Accepted and implemented** in 0.4.0 |\n");
  writeFileSync(acceptedInline, "# 0002 — x\n\n**Status:** accepted · **Affects:** §7\n");
  writeFileSync(proposed, "# 0003 — x\n\n**Status:** proposed · **Affects:** SPEC.md §2.3\n");

  for (const p of [accepted, acceptedInline]) {
    it(`blocks editing an accepted record (${p.split("/").pop()})`, () => {
      for (const tool of ["Edit", "Write", "MultiEdit"]) {
        const { status, stderr } = edit(p, tool);
        assert.equal(status, 2);
        assert.match(stderr, /supersede/);
      }
    });
  }

  it("still allows reading an accepted record", () => {
    assert.equal(edit(accepted, "Read").status, 0);
  });

  it("allows editing a proposed record", () => assert.equal(edit(proposed).status, 0));

  it("allows writing a new record", () => {
    assert.equal(edit(join(dir, "0004-new.md"), "Write").status, 0);
  });

  it("protects the real accepted record in this repository", () => {
    const real = fileURLToPath(
      new URL("../../decisions/0001-array-quantifiers-and-unknown-handling.md", import.meta.url),
    );
    assert.equal(edit(real).status, 2);
  });
});
