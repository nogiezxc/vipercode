# @opencode/skills

The embedded skill catalog, plus the deterministic detector that decides which
skills apply to a prompt and a project.

Skills come from [iging/sauron](https://github.com/iging/sauron/tree/main/skills).
388 skills across 9 departments are compiled into `src/catalog.generated.json`
and registered with the engine at startup as `skill://<id>` sources — no
filesystem, no network, no cache directory.

## Why detection is a pure function

The failure this exists to prevent is a model naming a skill that does not exist,
or inventing a workflow that was never written down. So detection never asks a
model. It scores catalog entries against the prompt and a fingerprint of the
project, and returns only entries that are in the catalog.

```
score = 200 × trigger command named in the prompt
      +  40 × skill name appears as a phrase
      +   8 × each distinctive name term (max 3)
      +   1 × each description term (max 10)
      +   3 × department named in the prompt
      +   project evidence (dependencies, languages)
```

A skill needs a strong signal — a trigger, its name, a name term, or its
department named in the prompt — before description overlap or project evidence
counts. Project evidence alone never qualifies a skill, otherwise every frontend
skill would rank on every prompt in a React repo.

Ties break on id. The same input always produces the same ranking.

## Syncing the catalog

```bash
git clone --depth 1 https://github.com/iging/sauron ../sauron
bun run script/sync.ts ../sauron/skills
```

The script walks `**/SKILL.md`, parses the frontmatter, and writes a sorted
catalog. It aborts on a duplicate id rather than shadowing a skill. Nested
reference skills inherit their department from the first path segment.

Output is deterministic: the same tree produces a byte-identical file, so the
catalog diffs cleanly when sauron moves.

## Shape

| File | Role |
|---|---|
| `src/catalog.generated.json` | 388 entries: id, name, department, description, owner, trigger, anti-patterns, body |
| `src/catalog.ts` | Load, index, lookup by id and by name |
| `src/detect.ts` | `detect()` and `search()` — pure, deterministic |
| `src/fingerprint.ts` | Bounded project scan: manifests, dependencies, languages, frameworks |
| `src/hints.ts` | Department ↔ project-evidence table, prompt token → department |
| `src/schema.ts` | Wire schemas for `POST /api/skill/detect` |

## Wiring

- `packages/core/src/plugin/skills.ts` registers every entry into `Skill.Service`
  with a `skill://` path. `Skill.prepare` renders the virtual body and lists no
  files. User skills loaded later overwrite an embedded skill on id collision.
- `POST /api/skill/detect` returns the ranked list with a reason per entry.
- The composer calls it as the draft changes (debounced, abortable) and puts the
  ranked skills at the top of the `@` picker, tagged with why they matched.

## Adding a skill

Add it to sauron, re-run sync, commit the regenerated catalog. To pin a local
override, put a `SKILL.md` with the same name in `.opencode/skill/` — the config
loader registers after the embedded catalog and wins.
