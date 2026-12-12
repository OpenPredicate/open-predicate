# Project guide for agents

OpenPredicate is a **specification**: a JSON Schema for SQL-flavoured predicates
(`open-predicate-schema.json`) and the normative prose that gives it meaning (`SPEC.md`). The
product is the agreement between independent implementations, so the prose, the schema, the
fixtures and the docs must say the same thing. Most of the checks here exist to keep them
saying it. Read [`GOVERNANCE.md`](./GOVERNANCE.md) before changing anything normative.

## Layout

| Path | What it is |
| --- | --- |
| `SPEC.md` | The normative specification. Section numbers are cited everywhere; renumbering is a breaking edit. |
| `open-predicate-schema.json` | The grammar. Its `$id` is published and immutable (SPEC.md §9). |
| `decisions/` | Decision records. Accepted ones are superseded, never edited. |
| `tests/` | Schema meta-validation, fixtures, generator, packaging, and consistency checks on the prose. |
| `tests/fixtures/` | Declarative valid and invalid filters. Every operator has at least one. |
| `tools/generate-filter-schema.mjs` | The per-resource schema generator, shipped as the package's bin. |
| `experiments/filter-to-sql/` | A reference compiler. An exercise, but its suite enforces the §7 injection rule. |
| `examples/` | OpenAPI documents, an MCP server, and the generator's committed output. |

The website, [openpredicate.tech](https://github.com/OpenPredicate/openpredicate.tech), lives in
its own repository and vendors `SPEC.md`, `CHANGELOG.md`, `COMPARISON.md`, the schema and the pet
examples. See "The site" below.

## Commands

| Task | Command |
| --- | --- |
| All checks (run before saying you are done) | `npm run check` |
| Schema, fixtures, generator, packaging, consistency, guard | `npm test` |
| The filter-to-SQL experiment suite | `npm run test:experiment` |
| Regenerate the generator's committed example | `npm run generate:example` |
| Lint the OpenAPI examples (CI does this) | `npx --yes @redocly/cli@2.53.3 lint examples/<file>.yaml` (the version CI pins) |
| Build the site against this checkout | in an openpredicate.tech checkout: `node sync.mjs --from ../open-predicate && npm test` |

Node is pinned for development in `.nvmrc`; the package supports `engines.node` and CI runs Node
20, 22 and 24. **There is no formatter or linter, on purpose:** `ajv` and `ajv-formats` are the
whole dev toolchain (CONTRIBUTING.md). Match the surrounding style by hand, and don't add tooling
without an issue that argues for it.

## How to work in this repo

1. **Classify the change first**, using the table in GOVERNANCE.md: *editorial*, *substantive
   and compatible*, or *normative*. If it is unclear, it is normative. The class decides what the
   PR must carry.
2. **Plan first** for anything that isn't editorial: which sections of SPEC.md, which schema
   `$defs`, which fixtures and tests, and whether the site is affected. Get the plan approved.
3. **One task, one branch, one PR.** Branch names: `spec/…` for normative or substantive
   changes, `fix/…`, `docs/…`, `chore/…`. Never commit straight to `main`. Work comes from GitHub
   issues: `task`, `design objection`, `spec ambiguity` or `implementation report`.
4. **Evidence over assertion.** A rule in SPEC.md that matters gets a fixture or a test that
   fails without it. A claim in the prose that can be counted gets checked by
   `tests/consistency.test.mjs`, or stated without the number.
5. **Keep changes small.** If a change grows past ~400 lines, stop and propose splitting it.

## Definition of done

- `npm run check` passes, and the PR's CI is green, including the `site` job
- Editorial: nothing else
- Substantive: an issue it references, and a `CHANGELOG.md` entry
- Normative, in addition: a decision record under `decisions/` (in this PR or already merged), a
  migration note in the changelog for anything breaking, a schema `$id` bump if the grammar moved,
  and SPEC.md, the schema's operator `description`s and the README operator table all agreeing
- The PR description uses the PR template, with the class of change ticked

## The site

A spec change is also a site change. CI's `site` job checks out openpredicate.tech, runs
`node sync.mjs --from` against this checkout, and runs the site's tests. They fail when a
hand-written site page cites a § that no longer exists, when the error conditions in SPEC.md §8
stop matching the site's problem pages, or when the operator reference can't be generated.

When it fails because the site has to change too, the fix belongs in the site repo: push a
branch there with **the same name** as this PR's branch. The `site` job uses it instead of the
site's `main`. Make the site work with both the released spec and this change, merge the site
PR first, then this one.

After a release, the site's `sync-spec.yml` opens a PR that vendors the new release. A release
isn't finished until a human merges it (RELEASING.md).

## Boundaries

- Never edit an accepted decision record. Supersede it with a new one (the guard hook blocks
  edits). A *proposed* record may still change.
- An agent may draft a decision record or reply to an objection, but never marks a record
  accepted or closes a design objection. Lazy consensus and the editor's call belong to people.
- Never change a published `$id`, or a published schema's contents at that `$id`. Moving the
  grammar means a new `$id`.
- Don't add runtime dependencies, or dev dependencies beyond `ajv` and `ajv-formats`.
- Don't rename `.github/workflows/release.yml`: npm trusted publishing is bound to that filename.
- Don't force-push, push to `main`, or skip hooks (`--no-verify`).
- Don't change CI, `.claude/` settings, GOVERNANCE.md or this file unless the task is about them.
  GOVERNANCE.md changes are themselves normative and need a decision record.
