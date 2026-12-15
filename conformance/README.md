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
| [`ranges.json`](./ranges.json) | `ranges` | inclusive bounds, `$nbetween` over a missing field, an empty range (`lo > hi`), FALSE against present, missing, null and mistyped values alike (§5.3) |
| [`types.json`](./types.json) | `types` | `integer` versus `number`, `null` versus absent (§5.10) |
| [`collections.json`](./collections.json) | `collections` | the quantifier table, empty arrays (§5.8), quantifier scope (§5.9) |
| [`refs.json`](./refs.json) | `refs` | field references, one resolving to nothing, `$literal` (§5.11) |

`text` has no file. §5.12 leaves tokenisation, stemming and relevance to the server, so there is
no answer a vector could state.

## Running them against an implementation

The package does it for you:

```bash
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs                    # core
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs --profile ranges   # one profile
```

where `evaluate.mjs` exports `evaluate(records, filter)`, returning (or resolving to) the matching
records or their ids. `--url <endpoint>` instead POSTs `{ "filter": … }` to a running service,
which has to be serving exactly these records. Run the vectors of each profile whose operators you
accept: `core`'s by default, and `--profile <name>` for the others. §2.1 requires a profile you
advertise to be implemented in full. `--capabilities <file|url>` is for an implementation that
declines operators, [below](#operators-you-decline). `--canonical` sends every filter in its
canonical form, for one that declines the scalar shorthand while accepting `$eq` (§4.7). `--help`
has the rest. To do it yourself, in any language:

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

### Operators you decline

A vector says nothing about which operators you accept. SPEC.md §2.1 lets an implementation
decline any of them, `core`'s included, provided it rejects a declined operator with
`unsupported-operator`. A store that can't tell an absent field from a null one, such as a nullable
SQL column, is the common case. §4.2 requires it to reject `$exists` there rather than approximate
it. Tell the runner what you decline with a capability document (§2.2), as a file or a URL. The
document is optional in the spec, and this one needn't be published: it is a declaration for the
run, in the document's format.

```bash
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs --capabilities ./capabilities.json
npx @open-predicate/open-predicate conformance --url http://localhost:3000/pets/search --capabilities http://localhost:3000/pets/capabilities
```

The document has to describe the vectors' records, which is what your implementation serves while
it runs them. A vector then passes in either of two ways. The filter is answered with exactly
`expect`, or it is rejected with `unsupported-operator` and a pointer to a clause the document
declines: `/filter/microchip/$exists` where `microchip`'s `operators` leave out `$exists`,
`/filter/$or` where `logicalOperators` leaves out `$or`, or `/filter/status` for a scalar
shorthand where `status` leaves out `$eq`. A member of an array's elements is exposed with the
array and has no entry of its own (§3.5), so a rejection inside `$some` or `$every`, as of `b09`
or `b10`, can't be matched and fails. Any other rejection fails too: a
rejection with no document, a rejection of an operator the document lists, another condition, no
pointer, or a pointer to some other clause.

A profile you pass only by rejection is one you can't list in `profiles`, and the report says so.
You still conform.

The runner reads the rejection from what your module throws, or from the body of the error
response. That is an object with a `type`, which is a problem type URI or the bare condition, and
a `pointer`, either at the top level or under `problem`. `experiments/filter-to-sql/evaluate.mjs`
throws one. If you run the vectors yourself, apply the same rule, and list the vectors you passed
by rejection in your implementation report.

`c01` and `c07` tell the two states apart with `$isNull` on `microchip`, which is absent on `p03`
and null on `p02` and `p06`. A store that records the absent `microchip` as null answers them for
data that differs from the vectors' records. It may decline `$isNull` on that path instead.
Whether it may answer against records with the absences turned into nulls is an open question in
[`decisions/0011`](https://github.com/OpenPredicate/open-predicate/blob/main/decisions/0011-conformance-does-not-require-core.md).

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
