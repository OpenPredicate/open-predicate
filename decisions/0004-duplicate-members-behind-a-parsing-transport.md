# 0004 — Duplicate member names behind a transport that parses, and rejections in tool calls

**Status:** accepted (proposed 2026-12-13; accepted 2026-12-14 by the specification editor) · **Affects:** SPEC.md §2.3, §8 · **Grammar version:** unchanged

## Context

[`decisions/0002`](./0002-compilation-safety-and-duplicate-members.md) made §2.3 require that an
object containing a duplicate member name be rejected with `malformed-query`. The reason was a
specific failure: a filter is validated by one component and evaluated by another. If their parsers
resolve `{"$gt": 18, "$gt": 65}` differently, the filter that was approved is not the one that ran.
§2.3 says the requirement "binds the parser, not the validator".

[#63](https://github.com/OpenPredicate/open-predicate/issues/63) asked what that means over MCP.
There the tool never sees the bytes. The transport parses the JSON-RPC message and hands the tool an
already-parsed value. The TypeScript SDK, FastMCP, and Spring AI 2.1 with the MCP Java SDK 2.2 all
work this way, and none of them reports a repeated name. So does this repository's own
`examples/mcp-server/server.mjs`, which calls `JSON.parse` on each line. By the time the handler
runs, `{"$gt": 9, "$gt": 1}` is `{"$gt": 1}`. The issue set out two readings:

1. **§2.3 binds the MCP server as a whole.** A server must parse JSON-RPC strictly, which in
   practice means replacing or wrapping the SDK's parser.
2. **§2.3 binds only what the implementation parses.** Over a transport that has already parsed the
   message, the rule can't be applied and doesn't need to be.

The Java implementation (open-predicate-java#5) also found a related problem. MCP SDKs validate a
tool's arguments against its `inputSchema` before the tool runs. Spring AI does it by default
(`validateToolInputs`). The SDK's rejection is its own text, with no §8 condition and no `pointer`,
and it replaces the problem the model would have used to repair its filter. The specification said
nothing about this, because §8 was written for HTTP.

### What this record does not do

It does not change the grammar, add a condition, or relax §2.3 for anything that reads a filter from
its bytes. An HTTP endpoint, or an MCP server that reads the raw message, still rejects duplicates.

## Decision 1 — §2.3 binds the component that parses the filter

Reading 2. §2.3 gains a paragraph. The requirement binds the component that parses the filter from
its bytes. When a transport has parsed the enclosing message before the implementation receives the
filter, the validator and the evaluator read the same parsed value. The divergence the rule exists to
prevent cannot arise between them, and the implementation conforms without detecting duplicates. It
MUST then validate and evaluate that one value, rather than read the filter again by another route.

That last sentence keeps the invariant `0002` actually cares about. The rule was never "detect
duplicates" for its own sake: it was "the approved filter is the filter that runs". Behind a parsing
transport, that holds if and only if the tool uses one value for both. A tool that validated the
parsed arguments but re-read the raw message to evaluate (or the other way round) would bring the
divergence back, so that is forbidden.

**Why not reading 1.** It would make every MCP server built on a mainstream SDK non-conforming,
including our own example, for a risk that does not exist inside one handler. The only way to
comply would be to replace the SDK's JSON-RPC parser, which no SDK supports as an extension point.
`0002` already noted that §2.3 imposes a real cost on parsers that cannot report duplicates. For an
SDK-owned transport, that cost would fall on an implementer who doesn't own the parser at all, and
it would buy nothing.

**What is given up.** A client that sends a duplicate over MCP gets the transport's choice, usually
the last occurrence, silently. The sender may have meant the first. That is a loss of loudness, not
of safety: what the tool evaluates is exactly what it validated, and what it reports back is what it
ran. The specification can't make a transport it doesn't own reject anything. Whether the MCP
specification should require strict JSON-RPC parsing is a question for that project.

## Decision 2 — a rejection in a tool call is the tool's result

§8 gains a paragraph for filters that arrive as tool arguments:

- A rejection SHOULD be the tool's result, marked as an error (`isError` in MCP), carrying the
  condition and the `pointer`. It should not be a protocol error, which a client need not show the
  model. The example, the README and the Agent Skill already said this. §8 now says it too.
- A server SHOULD turn off an SDK's argument validation against the input schema, or otherwise make
  sure that the rejection the client receives is §8's, and validate in the tool.

SHOULD rather than MUST, because §8 already makes the wire format the API's own. What is mandatory
is that the condition reaches the client, and §8's first paragraph already requires that.
Turning off the SDK's check is the common way to meet it, not the only one: an SDK could map its
validation errors to §8 problems through a hook.

## Migration

Nothing to migrate for a caller.

For an implementer:

- An HTTP endpoint, or anything that reads the filter's bytes itself: no change.
- An MCP tool behind an SDK that parses JSON-RPC: conforming now, provided it validates and
  evaluates the one parsed value. Before, it was non-conforming under reading 1 with no practical
  way to comply.
- An MCP tool that leaves the SDK's input validation on: §8 now recommends turning it off. The
  filter schema stays in `inputSchema`, because the model needs it there. Only the SDK's
  enforcement of it goes.

## Costs and risks

- **A duplicate sent over MCP is resolved silently.** Accepted, for the reasons in Decision 1.
- **"The component that parses the filter from its bytes" needs judgement at the edges.** One
  example is a gateway that parses, re-serializes and forwards a filter. The gateway then parses
  from bytes and is bound. The service behind it receives bytes that can no longer contain a
  duplicate. The paragraph is written so that this case reads correctly. More elaborate pipelines
  may need an issue of their own.
- **Neither decision is enforced in full by a test.** Decision 1 gets a test in
  `tests/mcp-example.test.mjs`. It sends a hand-built `tools/call` with `{"$gt": 9, "$gt": 1}` and
  checks that the result is that of `{"$gt": 1}`, not a rejection. No test can check that a tool
  uses one value for both stages, because that is about the tool's structure. Decision 2 is a
  SHOULD about SDK configuration, which no test here can observe.

## Follow-ups, explicitly out of scope

- Whether MCP's JSON-RPC layer should reject duplicate member names. That belongs to the MCP
  specification, not this one.
- A conformance-runner mode that drives an MCP tool rather than an evaluator module.

## Results

SPEC.md §2.3 gains one paragraph and §8 gains one. No section is renumbered. The schema is
byte-identical and the `$id` still names `v0.4.0`, because §9 ties the `$id` to the grammar.
`examples/mcp-server/server.mjs` says at its `JSON.parse` why that is conforming. The example's
README and the Agent Skill gain the guidance on SDK validation. The skill now tells an MCP tool that
its step 4 (a strict parser) does not apply.
