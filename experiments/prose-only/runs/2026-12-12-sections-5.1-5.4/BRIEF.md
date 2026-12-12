# Brief

Implement an in-memory evaluator for the OpenPredicate filter language from `SPEC.md` in this
directory. Read nothing else: not the web, not other files on this machine, not any OpenPredicate
package. The point of the exercise is to find out what the prose alone says, so where it is unclear,
do not look for another source. Choose a reading and record it.

**The sections under study are §5.1, §5.2, §5.3, §5.4.** Implement them with particular care. Implement the rest of
the `core` profile (§2.1) too, along with whatever of §3 and §4 those operators depend on, because
a filter rarely uses one operator alone. Throw an `Error` for any operator outside `core` and the
sections under study.

Write `evaluate.mjs` in this directory, an ES module with no imports. It exports two things:

```js
// records: an array of JSON objects, each with a string `id`. filter: a parsed filter document.
// Returns the ids of the records the filter matches, in any order.
export function evaluate(records, filter) { … }

// Every place where you had to interpret the prose: what it says, and what you decided.
export const READINGS = [
  { section: "4.1", quote: "<the words you relied on, verbatim>", reading: "<what you implemented>" },
  …
];
```

Put a `READINGS` entry wherever the text is ambiguous, silent, or could be read two ways, and
wherever a decision is not obvious from the operator's name. A filter is assumed to be valid against
the grammar. You need not validate it, or produce the §8 error objects.

You will not be shown test cases, and must not write any against records you invent and then treat
them as the specification. When you are done, reply with the number of `READINGS` and the one you
are least sure of.
