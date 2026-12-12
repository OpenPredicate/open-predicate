# Conformance vectors

`tests/fixtures/` tells you whether a filter is well-formed. These tell you whether your
**evaluator** gets the right answer.

Each file is one profile ([SPEC.md §2.1](https://github.com/OpenPredicate/open-predicate/blob/main/SPEC.md#21-profiles)).
It holds a set of records, and a list of vectors: a filter and the ids of exactly the records it
selects. The format is plain JSON, described by [`vectors.schema.json`](./vectors.schema.json), so
nothing here depends on JavaScript.

| File | Profile | Vectors |
| --- | --- | --- |
| [`core.json`](./core.json) | `core` | every `core` operator, three-valued logic (§4.1), missing versus null (§4.2), implicit AND (§4.4), hostile operands (§7) |

## Running them against an implementation

The package does it for you:

```bash
npx @open-predicate/open-predicate conformance --module ./evaluate.mjs
```

where `evaluate.mjs` exports `evaluate(records, filter)`, returning (or resolving to) the matching
records or their ids. `--url <endpoint>` instead POSTs `{ "filter": … }` to a running service,
which has to be serving exactly these records. `--help` has the rest. To do it yourself, in any
language:

1. Load `records` into whatever your evaluator searches: a table, a collection, an array. Each
   record has a string `id`; the rest is the document a client would see.
2. For each vector, evaluate `filter` and collect the ids of the records it selects.
3. Compare them with `expect` **as a set**. Order is not significant, and the answer has to be
   exact: an extra id is as wrong as a missing one.

`sections` names the parts of SPEC.md that decide an answer, and `note` says why, for the cases
where the answer is not obvious. Most of them are about nulls and absent fields.

A vector says nothing about how you store records. If your store cannot tell an absent field from
a null one, SPEC.md §4.2 requires you to document which state you report, and recommends rejecting
`$exists` rather than approximating it. The `$exists` vectors then fail by rejection, as they
should. List the vectors you fail in your implementation report.

## What is not here yet

- Profiles other than `core`.
- Rejections: the five conditions in SPEC.md §8, with the filters that must produce them.

Both are follow-ups.

## Where the answers come from

The vectors with ids from `a` to `f` were derived by hand from SPEC.md for
[`experiments/filter-to-sql`](https://github.com/OpenPredicate/open-predicate/tree/main/experiments/filter-to-sql),
before that compiler existed to check them. The `k` vectors were written for this file and derived
from the records by hand too. The `h` vectors carry hostile operands: a safe implementation matches
nothing on most of them, and on the rest gives the answer it would give without the hostile string.
The compiler passes all of them, under both of its storage bindings, in `npm run test:experiment`.
That is a check on the compiler, not the source of the answers.
