# 0015 — Declining the shorthand, rejecting a conflated `$exists`, and a `collation` member

**Status:** accepted (proposed 2026-12-15; accepted 2026-12-15 by the specification editor) · **Affects:** SPEC.md §2.1, §2.2, §4.2, §4.7, §5.5; `tools/conformance.mjs` · **Grammar version:** unchanged

## Context

The consistency review after 0.8.0 found three places where SPEC.md disagreed with itself or with
its own tools.

1. **§4.7 said "an implementation MUST accept both" forms of a constraint.** §2.1 lets a path decline
   `$eq`, which removes the shorthand too. The generator's `--no-shorthand` produces an endpoint that
   accepts `$eq` and declines the shorthand, and the README recommends it for a flat conjunctive
   index. Under the old text that endpoint did not conform, and §2.1's "MUST NOT accept part of an
   operator" agreed with §4.7.
2. **§2.1 and §4.2 disagreed about `$exists`.** §2.1 says "answering `$exists` from a column that
   cannot tell an absent field from a null one is not conforming". §4.2, kept at its 0.7.0 text by
   [`0011`](./0011-conformance-does-not-require-core.md)'s amendments, said such a store SHOULD
   reject `$exists`. That SHOULD left room for exactly the approximation §2.1 forbids.
3. **§5.5 told servers to state their collation in their capability document,** and §2.2 said a
   client learns the collation there, but the document had no member for it.

The specification editor took the recommendation on all three.

## Decision 1: a path may decline the shorthand while accepting `$eq`

§4.7 now says an implementation MUST accept both forms wherever it accepts `$eq`, and MAY decline the
shorthand on a path that accepts `$eq`. It then rejects a shorthand there with `unsupported-operator`,
pointing at it, and lists `$eq` in `acceptedOperators`, so a client rewrites the clause in the object
form. A per-resource filter schema for that path offers only the object form, which is what
`--no-shorthand` already generates. §2.1 names this as the one part of an operator an implementation
may decline.

The conformance runner gains `--canonical` (`runConformance(…, { canonical: true })`), which sends
every vector's filter in its canonical form. Such an endpoint passes the vectors with it, and the
answers are the same as without.

**Why not forbid `--no-shorthand`.** The shorthand is a convenience for people, and §4.7 already makes
the object form canonical for programs. A backend that takes one fixed shape loses nothing a client
needs by declining it, and the rejection tells the client how to recover.

## Decision 2: a store that conflates absent and null MUST reject `$exists`

§4.2 now says such an implementation MUST document which state it reports and MUST reject `$exists`
rather than approximate it. §2.1 and §4.2 now say the same thing. `$exists` keeps its meaning,
missing is not null, and the spec does not bend for the store: the store declines the operator.

This is the editor's rule from 0011 carried through. 0011's amendment kept §4.2's text so that the
spec would not change for specific stores. The SHOULD let a store answer `$exists` on its own terms,
which is the change the editor wanted to avoid.

## Decision 3: `collation` in the capability document

§2.2 gains a top-level member, `collation`: a string naming the collation of §5.5, such as a BCP 47
collation tag (`und-u-ks-level2`) or `unicode-simple-case-folding`. It is a SHOULD where `$ilike` or
`$nilike` is accepted, since that is where case folding changes an answer. §5.5 points at it. The
document stays optional (0014), so an implementation without one still states its collation
somewhere, as §5.5 already said.

The generator does not write `collation`, because it can't know the backend's folding. The example
servers add it to the document they serve: `unicode-simple-case-folding` in `examples/http-server`,
whose evaluator uses a RegExp's `iu` flags, and `ascii-case-insensitive` in `examples/mcp-server`,
whose compiler folds with SQLite's `lower()`.

## Migration

- **An endpoint that declines the shorthand while accepting `$eq`** now conforms. It should reject the
  shorthand with `unsupported-operator` and list `$eq` in `acceptedOperators`. It runs the vectors
  with `--canonical`.
- **A store that answered `$exists` from a column that conflates absent and null** must reject it
  instead, and leave `core` out of `profiles`. open-predicate-java did this by default and is being
  changed. open-predicate-python already rejects it.
- **A capability document** may add `collation`. Nothing else changes.

The grammar and its `$id` are unchanged.

## Costs and risks

- **One operator may now be declined in part.** That is a narrow exception to §2.1's rule, and it is
  stated where the rule is, so it can't spread by analogy.
- **`collation` is free text.** Two servers may name the same folding differently. A registry of names
  would fix that, and is not worth it until two implementations disagree.

## Results

SPEC.md §2.1, §2.2's member table, §4.2's last sentence, §4.7's acceptance sentence and §5.5's
collation sentence change. No section is renumbered. `tools/conformance.mjs` gains `--canonical`,
tested in `tests/conformance-runner.test.mjs`. Both OpenAPI examples' capability schemas gain
`collation`, and both example servers publish one.
