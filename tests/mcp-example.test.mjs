/**
 * mcp-example.test.mjs — the example MCP server answers each rejection with its §8 condition.
 *
 * The example is what adopters copy, so what it teaches about errors has to be what SPEC.md §8
 * says. The server is driven over stdio, as a client would, rather than imported. It needs
 * node:sqlite (Node 22.5+), so where that is missing the suite reports as skipped.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

let unavailable = false;
try {
  await import("node:sqlite");
} catch (error) {
  if (error?.code !== "ERR_UNKNOWN_BUILTIN_MODULE") throw error;
  unavailable = `node:sqlite is unavailable on ${process.version} (needs Node 22.5+)`;
}

/** Starts the server and returns a function that calls search_pets with a filter. */
function startServer() {
  const server = spawn(process.execPath, [join(root, "examples", "mcp-server", "server.mjs")], { stdio: ["pipe", "pipe", "inherit"] });
  const pending = new Map();
  createInterface({ input: server.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  let next = 1;
  const rpc = (method, params) =>
    new Promise((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const search = async (filter) => (await rpc("tools/call", { name: "search_pets", arguments: { filter } })).result;
  return { rpc, search, stop: () => server.kill() };
}

test("each rejection carries the §8 condition an agent needs to repair it", { skip: unavailable }, async () => {
  const { rpc, search, stop } = startServer();
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    const cases = [
      // An operator the language does not have: fix the spelling.
      [{ status: { $eqq: "available" } }, "malformed-query", "/filter/status/$eqq"],
      // A real operator this endpoint does not offer: choose another.
      [{ name: { $regex: "^B" } }, "unsupported-operator", "/filter/name/$regex"],
      // A path the resource does not expose.
      [{ internalNotes: { $contains: "bonded" } }, "unknown-field", "/filter/internalNotes"],
      // A value outside the field's closed domain.
      [{ status: "Available" }, "invalid-operand", "/filter/status"],
      // Not a filter at all.
      [{ status: { $eq: "available", $and: [] } }, "malformed-query", undefined],
    ];
    for (const [filter, type, pointer] of cases) {
      const result = await search(filter);
      const label = JSON.stringify(filter);
      assert.equal(result.isError, true, `${label} should be a tool error, not a protocol error`);
      assert.equal(result.structuredContent.problem.type, type, label);
      if (pointer) assert.equal(result.structuredContent.problem.pointer, pointer, label);
    }
    const ok = await search({ status: "available" });
    assert.equal(ok.isError, false);
    assert.ok(ok.structuredContent.total > 0);
  } finally {
    stop();
  }
});
