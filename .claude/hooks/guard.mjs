#!/usr/bin/env node
// PreToolUse guard: blocks risky shell commands and edits to real secret files.
// Exit code 2 blocks the tool call and shows stderr to the agent.
import { existsSync, readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(0, "utf8") || "{}");
const tool = input.tool_name ?? "";
const args = input.tool_input ?? {};

function block(reason) {
  process.stderr.write(`Blocked by .claude/hooks/guard.mjs: ${reason}\n`);
  process.exit(2);
}

const isSecretFile = (p = "") => /(^|\/)\.env(\.[^/]*)?$/.test(p) && !p.endsWith(".env.example");

// Splits a shell command into simple commands, each a list of words with quotes removed.
// Quoted text never splits a command and here-document bodies are dropped, so a commit
// message or PR body that mentions `git push … main` is not read as a push.
function simpleCommands(cmd) {
  const commands = [];
  let words = [];
  let word = null;
  let heredocs = [];
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = () => {
    endWord();
    if (words.length) commands.push(words);
    words = [];
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === "'") {
      const end = cmd.indexOf("'", i + 1);
      const stop = end === -1 ? cmd.length : end;
      word = (word ?? "") + cmd.slice(i + 1, stop);
      i = stop;
    } else if (c === '"') {
      let j = i + 1;
      let text = "";
      while (j < cmd.length && cmd[j] !== '"') {
        if (cmd[j] === "\\" && j + 1 < cmd.length) j++;
        text += cmd[j++];
      }
      word = (word ?? "") + text;
      i = j;
    } else if (c === "\\") {
      if (cmd[i + 1] !== "\n") word = (word ?? "") + (cmd[i + 1] ?? "");
      i++;
    } else if (c === "\n") {
      endCommand();
      i = skipHeredocBodies(cmd, i + 1, heredocs) - 1;
      heredocs = [];
    } else if (c === " " || c === "\t") {
      endWord();
    } else if (";&|()`".includes(c) || (c === "$" && cmd[i + 1] === "(")) {
      endCommand();
      if (c === "$") i++;
    } else if (c === "<" && cmd[i + 1] === "<" && cmd[i + 2] !== "<") {
      endWord();
      let j = i + 2;
      const stripTabs = cmd[j] === "-";
      if (stripTabs) j++;
      while (cmd[j] === " " || cmd[j] === "\t") j++;
      let delimiter = "";
      while (j < cmd.length && !" \t\n;&|()<>".includes(cmd[j])) {
        if (cmd[j] !== "'" && cmd[j] !== '"' && cmd[j] !== "\\") delimiter += cmd[j];
        j++;
      }
      if (delimiter) heredocs.push({ delimiter, stripTabs });
      i = j - 1;
    } else {
      word = (word ?? "") + c;
    }
  }
  endCommand();
  return commands;
}

function skipHeredocBodies(cmd, pos, heredocs) {
  for (const { delimiter, stripTabs } of heredocs) {
    while (pos < cmd.length) {
      const newline = cmd.indexOf("\n", pos);
      const end = newline === -1 ? cmd.length : newline;
      const line = cmd.slice(pos, end);
      pos = end + 1;
      if ((stripTabs ? line.replace(/^\t+/, "") : line) === delimiter) break;
    }
  }
  return Math.min(pos, cmd.length);
}

const GIT_OPTIONS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const PUSH_OPTIONS_WITH_VALUE = new Set([
  "-o",
  "--push-option",
  "--repo",
  "--receive-pack",
  "--exec",
]);
const isAssignment = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);

// The arguments after `push` if the words are a `git push`, else null.
function gitPushArgs(words) {
  let i = 0;
  while (
    isAssignment(words[i] ?? "") ||
    ["command", "env", "exec", "nohup", "time"].includes(words[i])
  )
    i++;
  if (!/(^|\/)git$/.test(words[i] ?? "")) return null;
  for (i++; i < words.length && words[i].startsWith("-"); i++) {
    if (GIT_OPTIONS_WITH_VALUE.has(words[i])) i++;
  }
  return words[i] === "push" ? words.slice(i + 1) : null;
}

function checkPush(pushArgs) {
  const positional = [];
  for (let i = 0; i < pushArgs.length; i++) {
    const w = pushArgs[i];
    if (w === "--force" || w.startsWith("--force-with-lease") || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(w)) {
      block("force-push is not allowed");
    }
    if (w === "--all" || w === "--mirror") {
      block(`push ${w} pushes every branch, including main; push your branch and open a PR`);
    }
    if (PUSH_OPTIONS_WITH_VALUE.has(w)) i++;
    else if (!w.startsWith("-")) positional.push(w);
  }
  for (const w of positional) {
    if (w.startsWith("+")) block("force-push is not allowed");
    if (/^([^:]*:)?(refs\/heads\/)?(main|master)$/.test(w)) {
      block("push to a branch and open a PR instead of pushing to main");
    }
  }
}

if (tool === "Bash") {
  const cmd = String(args.command ?? "");
  for (const words of simpleCommands(cmd)) {
    const pushArgs = gitPushArgs(words);
    if (pushArgs) checkPush(pushArgs);
  }
  const rules = [
    [/--no-verify\b/, "skipping git hooks is not allowed"],
    [
      /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(\/|~|\$HOME|\.\.)(\s|$|\/)/,
      "recursive delete outside the project",
    ],
    [
      /\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d|\bgit\s+clean\s+-[a-zA-Z]*d[a-zA-Z]*f/,
      "git clean -fd deletes untracked work",
    ],
    [
      /(cat|less|more|head|tail|cp|mv|source|\.)\s+[^\n|;&]*\.env(\.local|\.production|\.development)?(\s|$)/,
      "reading real .env files is not allowed",
    ],
  ];
  for (const [pattern, reason] of rules) if (pattern.test(cmd)) block(reason);
}

if (["Edit", "Write", "MultiEdit", "NotebookEdit", "Read"].includes(tool)) {
  const p = String(args.file_path ?? args.notebook_path ?? "");
  if (isSecretFile(p)) block(`${p} holds real secrets; use .env.example for documentation`);
}

// GOVERNANCE.md: an accepted decision record is immutable in substance. It is superseded by a
// later record rather than edited, so the reasoning available at the time stays legible. A
// proposed record can still change while it is argued; a new record can always be written.
const isDecisionRecord = (p = "") => /(^|\/)decisions\/\d{4}-[^/]+\.md$/.test(p);
const isAccepted = (p) => {
  try {
    const head = readFileSync(p, "utf8").split("\n").slice(0, 20).join("\n");
    return /\bStatus\b[^\n]*\baccepted\b/i.test(head);
  } catch {
    return false;
  }
};

if (["Edit", "Write", "MultiEdit"].includes(tool)) {
  const p = String(args.file_path ?? "");
  if (isDecisionRecord(p) && existsSync(p) && isAccepted(p)) {
    block(
      `${p} is an accepted decision record; supersede it with a new record under decisions/ instead of editing it`,
    );
  }
}

process.exit(0);
