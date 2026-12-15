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
import { readFileSync } from "node:fs";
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
  // `raw` sends a message whose text is built by hand, for what JSON.stringify cannot write.
  const raw = (text) =>
    new Promise((resolve) => {
      const id = next++;
      pending.set(id, resolve);
      server.stdin.write(`${text(id)}\n`);
    });
  const rpc = (method, params) => raw((id) => JSON.stringify({ jsonrpc: "2.0", id, method, params }));
  const search = async (filter) => (await rpc("tools/call", { name: "search_pets", arguments: { filter } })).result;
  return { raw, rpc, search, stop: () => server.kill() };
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

// SPEC.md §2.3 binds the component that parses the filter from its bytes. Over MCP that is the
// JSON-RPC layer, which keeps the last of a repeated name before the tool runs; the tool then
// validates and evaluates that one value. So the filter is evaluated as {"$gt": 1}, not rejected.
test("a repeated member name in a tool call is resolved by the transport, not rejected by the tool", { skip: unavailable }, async () => {
  const { raw, rpc, search, stop } = startServer();
  try {
    await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    const repeated = (await raw((id) =>
      `{"jsonrpc":"2.0","id":${id},"method":"tools/call","params":{"name":"search_pets","arguments":{"filter":{"weightKg":{"$gt":9,"$gt":1}}}}}`)).result;
    const last = await search({ weightKg: { $gt: 1 } });
    const first = await search({ weightKg: { $gt: 9 } });
    assert.equal(repeated.isError, false, "the tool rejected a value the transport had already parsed");
    assert.notEqual(last.structuredContent.total, first.structuredContent.total, "the data does not tell the two readings apart");
    assert.deepEqual(repeated.structuredContent, last.structuredContent);
  } finally {
    stop();
  }
});

// SPEC.md §2.2: a tool has no collection URL, so the capability document is a resource of the tool
// protocol, and the tool names it.
test("the tool names its capability document, and the server serves it as a resource", { skip: unavailable }, async () => {
  const { rpc, stop } = startServer();
  try {
    const init = (await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } })).result;
    assert.ok(init.capabilities.resources, "the server does not declare the resources capability");
    const [tool] = (await rpc("tools/list", {})).result.tools;
    const uri = tool._meta?.["tech.openpredicate/capabilities"];
    assert.ok(uri, "search_pets does not name its capability document in _meta");
    const listed = (await rpc("resources/list", {})).result.resources;
    assert.ok(listed.some((r) => r.uri === uri && r.mimeType === "application/json"));
    const [content] = (await rpc("resources/read", { uri })).result.contents;
    assert.equal(content.mimeType, "application/json");
    assert.deepEqual(JSON.parse(content.text), { ...JSON.parse(readFileSync(join(root, "examples", "pet.capabilities.json"), "utf8")), collation: "ascii-case-insensitive" });
    assert.equal((await rpc("resources/read", { uri: "openpredicate://nothing" })).error.code, -32002);
  } finally {
    stop();
  }
});
