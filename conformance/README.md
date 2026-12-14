# Conformance vectors

`tests/fixtures/` tells you whether a filter is well-formed. These tell you whether your
**evaluator** gets the right answer.

Each file is one profile ([SPEC.md §2.1](https://github.com/OpenPredicate/open-predicate/blob/main/SPEC.md#21-profiles)).
It holds a set of records, the same ten in every file, and a list of vectors: a filter and the ids
of exactly the records it selects. A profile's filters use `core` operators as well as its own. The format is plain JSON, described by [`vectors.schema.json`](./vectors.schema.json), so
nothing here depends on JavaScript.

| File | Profile | Vectors |
| --- | --- | --- |
| [`core.json`](./core.json) | `core` | every `core` operator, three-valued logic (§4.1), missing versus null (§4.2), implicit AND (§4.4), structural equality with array and object operands (§5.1), hostile operands (§7) |
| [`strings.json`](./strings.json) | `strings` | whole-value patterns, `_` and an escaped `%` (§5.5), literal substrings (§5.6), non-string values |
| [`regex.json`](./regex.json) | `regex` | unanchored matching, `$flags` (§5.7), non-string values |
| [`ranges.json`](./ranges.json) | `ranges` | inclusive bounds, `$nbetween` over a missing field (§5.3) |
| [`types.json`](./types.json) | `types` | `integer` versus `number`, `null` versus absent (§5.10) |
| [`collections.json`](./collections.json) | `collections` | the quantifier table, empty arrays (§5.8), quantifier scope (§5.9) |
| [`refs.json`](./refs.json) | `refs` | field references, one resolving to nothing, `$literal` (§5.11) |

`text` has no file. §5.12 leaves tokenisation, stemming and relevance to the server, so there is
no answer a vector could state. Nor do the ranges vectors decide an empty range, `lo > hi`, against
a missing field, which is an open question
([#44](https://github.com/OpenPredicate/open-predicate/issues/44)).

## Running them against an implementation

The package does it for you:

```bash
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs                    # core
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs --profile ranges   # one profile
```

where `evaluate.mjs` exports `evaluate(records, filter)`, returning (or resolving to) the matching
records or their ids. `--url <endpoint>` instead POSTs `{ "filter": … }` to a running service,
which has to be serving exactly these records. Run `core` and each profile you advertise: §2.1
requires an advertised profile to be implemented in full. `--conflated <path>` is for a store
that can't tell absent from null, [below](#paths-that-cant-tell-absent-from-null). `--help` has the
rest. To do it yourself, in any language:

1. Load `records` into whatever your evaluator searches: a table, a collection, an array. Each
   record has a string `id`; the rest is the document a client would see.
2. For each vector, evaluate `filter` and collect the ids of the records it selects.
3. Compare them with `expect` **as a set**. Order is not significant, and the answer has to be
   exact: an extra id is as wrong as a missing one.

From JavaScript, a test suite can import the files by name, for example
`import core from "@open-predicate/open-predicate/conformance/core.json" with { type: "json" }`, and
run each vector as a test case.

`sections` names the parts of SPEC.md that decide an answer, and `note` says why, for the cases
where the answer is not obvious. Most of them are about nulls and absent fields.

### Paths that can't tell absent from null

A vector says nothing about how you store records. If your store cannot tell an absent field from
a null one on some path, a nullable SQL column for instance, SPEC.md §4.2 requires you to document
which state you report, and recommends rejecting `$exists` there rather than approximating it.
§2.1 says that rejection still implements `core`, provided your capability document leaves
`$exists` out of that path's `operators`. Tell the runner which paths those are:

```bash
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs --conflated microchip --conflated notes
```

A vector that uses `$exists` on a declared path then passes in either of two ways. The filter is
answered with exactly `expect`, or it is rejected with `unsupported-operator` and a pointer to that
`$exists`, such as `/filter/microchip/$exists`. Any other rejection still fails, and so does a
rejection of any other vector. The path is matched as the filter writes it. Inside `$some` or
`$every`, that is the element's member: `--conflated boosterDue` covers `b09` and `b10`.

The runner reads the rejection from what your module throws, or from the body of the error
response. That is an object with a `type`, which is a problem type URI or the bare condition, and
a `pointer`, either at the top level or under `problem`. `experiments/filter-to-sql/evaluate.mjs`
throws one. If you run the vectors yourself, apply the same rule, and list the vectors you passed
by rejection in your implementation report.

The declaration covers `$exists` and nothing else. `c01` and `c07` tell the two states apart with
`$isNull` on `microchip`, which is absent on `p03` and null on `p02` and `p06`. A store that
records the absent `microchip` as null answers them for data that differs from the vectors'
records. That is an open question in
[`decisions/0006`](https://github.com/OpenPredicate/open-predicate/blob/main/decisions/0006-exists-on-stores-that-conflate-absent-and-null.md).

## What is not here yet

Rejections: the five conditions in SPEC.md §8, with the filters that must produce them. That is a
follow-up.

## Where the answers come from

The vectors with ids from `a` to `f` were derived by hand from SPEC.md for
[`experiments/filter-to-sql`](https://github.com/OpenPredicate/open-predicate/tree/main/experiments/filter-to-sql),
before that compiler existed to check them, and checked against the prose again when they were
lifted here. The `k`, `n`, `r`, `q`, `s`, `t`, `w` and `x` vectors were written for these files and derived
from the records by hand too. The `h` vectors carry hostile operands: a safe implementation matches
nothing on most of them, and on the rest gives the answer it would give without the hostile string.
The compiler passes them under both of its storage bindings in `npm run test:experiment`, except
`s01` to `s05` and `x03` and `x04`, which it rejects as `unsupported-operator`. It doesn't compare
an array or object operand structurally, so it implements neither `core` nor `refs` in full.
[open-predicate-python](https://github.com/OpenPredicate/open-predicate-python) passes all of them. That is a check on the compiler,
not the source of the answers. `x02` found a bug in it when the refs vectors were written: a
`$ne` against a reference that resolved to nothing matched instead of being UNKNOWN.
