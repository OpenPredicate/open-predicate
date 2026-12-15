# 0008 — The members of an array's elements are exposed one by one

**Status:** withdrawn (proposed 2026-12-14; superseded before acceptance by [`0013`](./0013-an-array-exposes-its-elements.md), at the specification editor's request) · **Affects:** SPEC.md §2.2, §3.5, §8; `tools/generate-filter-schema.mjs` · **Grammar version:** unchanged

## Context

[#57](https://github.com/OpenPredicate/open-predicate/issues/57) asked how a path inside a quantifier
relates to the set of exposed paths. In `{"vaccinations": {"$some": {"vaccine": "rabies"}}}`,
`vaccine` resolves against each element (§3.4). §3.5 said that a named member beneath an indexed
path (`items[0].sku`) is a separate path and must be exposed on its own, but said nothing about a
member inside a quantifier. The capability document had no way to name one either. Its `fields` are
keyed by path, and the `[*]` path syntax that once reached into elements was removed in 0.4.0.
`examples/pet.capabilities.json` listed `vaccinations` and nothing beneath it, while the generated
`pet.filter.json` accepted `vaccine`, `administeredAt` and `boosterDue` inside `$some`.

The issue set out two readings:

1. **Exposing an array exposes its elements' members.** A filter can then reach every member of
   every element, including one the API would rather keep private, such as an `internalNotes` in
   each element.
2. **Element members are exposed on their own,** like `items[0].sku`. They then need a name in the
   exposed set and in the capability document. open-predicate-python had already chosen the
   record-rooted form `vaccinations.vaccine` for its allowlist, as a private convention.

A filter that tells them apart is `{"vaccinations": {"$some": {"internalNotes": {"$exists": true}}}}`
against an API that exposes `vaccinations` and keeps each element's `internalNotes` private.
Reading 1 evaluates it; reading 2 rejects it with `unknown-field`.

## Decision 1: reading 2, and the name

The spec editor chose reading 2. §3.5 gains a paragraph:

- Exposing an array exposes the array, to `$some` and `$every`, to `$size`, to presence, and to
  comparisons of the array as a whole. It doesn't expose the members of its elements.
- A member of an element is named by the array's path, a `.`, and the member's path within the
  element: `vaccinations.vaccine`. A quantifier inside an element extends the name the same way
  (`orders.lines.sku`).
- An implementation MUST reject an element member it doesn't expose with `unknown-field`, with
  the pointer at the member inside the quantifier.

The name reuses the path syntax rather than inventing a marker for "an element of". It is the name
open-predicate-python already used, and the one open-predicate-java's `vaccinations.*` subtree
binding implies. It can coincide with a record path, when `vaccinations` is an object in some
records and an array in others. The capability document's `within` (Decision 2) says which is
meant.

## Decision 2: the capability document lists element members, with `within`

§2.2's `fields` now holds one entry for each exposed member of an array's elements, under the name
§3.5 gives it. The new `within` member is the path of the array. A client writes the member inside
that array's `$some` or `$every`, by its path within the element (the key with `within` and the
`.` removed), never at the record's level. Without `within`, a client reading
`vaccinations.vaccine` would write `{"vaccinations.vaccine": "rabies"}`, which resolves to nothing,
because a key doesn't traverse an array (§3.4).

§8's `queryableFields` follows the same scoping. For an unknown path inside a quantifier, it lists
the element members exposed there, as they would be written inside it (`["vaccine", …]`). That is
what a client has to write to repair the clause.

## Decision 3: equality over a value with a private member

Reading 2 keeps a member private from paths, but an equality whose operand is an object or an array
of objects compares every member (§5.1). `{"vaccinations": {"$eq": [{"vaccine": "rabies",
"internalNotes": "…"}]}}` tests `internalNotes` without naming it. §3.5 now says that exposing a path
exposes its value as a whole. It also says that an implementation that keeps a member of that value
private SHOULD NOT accept `$eq`, `$ne`, `$in` or `$nin` with such an operand there, and rejects it with
`unsupported-operator`.

It is a SHOULD and not a MUST because "private" is the implementation's own notion. A MUST on "any
member it does not expose" would also forbid equality on a path whose members simply aren't
enumerated, such as a polymorphic `notes`. Core vector s05, `{"notes": {"$eq": {"k": 1}}}`, does
exactly that, and §2.1 requires `core` in full.

## The generator

`tools/generate-filter-schema.mjs` follows all three decisions:

- the capability document lists each element member after its array, with `within`;
- an array of objects is offered `$eq`, `$ne`, `$in` and `$nin` only when every member its
  elements can hold, as the resource schema declares them, is exposed through the quantifiers;
- an object field is offered no structural equality.

A member isn't exposed when it is marked `x-open-predicate: false`, excluded, has no discoverable
type, or lies past `--max-depth`. The same holds for every member when the quantifiers aren't
offered, as under `--profiles core`. This is narrower than the SHOULD requires. That is always
allowed, because a generated schema narrows the grammar. `examples/pet.filter.json` is unchanged:
every member of a vaccination is exposed. `examples/pet.capabilities.json` gains three entries.

## Migration

- **An implementation that accepted every element member because the array was exposed** must
  now expose each member, or keep accepting them through an explicit subtree or wildcard of its
  own (open-predicate-java's `vaccinations.*`, the reference compiler's `subtree: true`).
- **A capability document** gains an entry with `within` for each exposed element member. A client
  that iterates `fields` as record paths must skip the entries that have `within`.
- **`queryableFields`** for an unknown path inside a quantifier is now the element's members.

The grammar and its `$id` are unchanged.

## Costs and risks

- A capability document grows by one entry per element member. For the pet example that is three
  entries, about 1.5 kB of JSON.
- Generated schemas offer less. On an array of objects whose elements hold a private member,
  whole-array `$eq` goes, and so does `$eq` under a profile set without the quantifiers.
