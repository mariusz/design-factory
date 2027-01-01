# Open design factory

A working skeleton of a hands-off design and build factory. An agent draws rounds on a canvas, a lint filters slop, a person picks a frame, and delivery builds that pick with one writer and one repair.

This repository uses the [Open Factory Spec](https://github.com/warpdotdev/open-factory-spec) for the factory blueprint and [Spectacular](https://spectacular.systems) (`@directededges/specs-schema` / `@directededges/specs-schema-core`) for platform-neutral component contracts and usage guidelines. It is not affiliated with Warp or Directed Edges.

## Flow

```mermaid
flowchart LR
  round[Design round] --> lint[Frame lint]
  lint --> gate[Human pick]
  gate -->|revise| round
  gate -->|pick| implement[Implement]
  implement --> review[Review]
  review -->|changes, repair left| repair[Repair]
  review -->|ready| verify[Verify]
  verify -->|defect, repair left| repair
  repair --> review
  verify -->|pass| ship[Ship]
  review -->|second failure| stop[Stop]
  verify -->|stale, empty, infra, second failure| stop
  review -->|frame edited after approval| gate
  verify -->|frame edited after approval| gate
```

1. The designer draws three or four structural variants on a canvas.
2. The frame lint reads each frame's HTML and inspect JSON and reports slop. It does not judge composition.
3. A person critiques the round and picks a frame, or sends it back.
4. The pick record stores the canvas id, frame id, version, tokens, spec, and the person's words.
5. The writer builds that pick. The reviewer stays read-only. The verifier runs checks and does not edit. The shipper alone commits, pushes, and opens the pull request.
6. Review and verification share one repair. A second failure stops the run.

## Quickstart

```sh
npm ci
npm run verify
```

Lint a fixture frame:

```sh
node --experimental-strip-types tools/canvas/frame-lint.ts \
  --html tools/canvas/fixtures/frame-lint/clean.html \
  --inspect tools/canvas/fixtures/frame-lint/clean.inspect.json
```

Validate the example pick:

```sh
node --experimental-strip-types tools/canvas/design-pick.ts specs/design-picks/example.yaml
```

Validate the factory files against the vendored Open Factory schemas:

```sh
npm run validate-factory
```

Run the proof-of-concept eval suite (exercises the data dashboard screen, design system tokens, slop filter, pick record contract, and delivery guardrails end to end):

```sh
npm run eval
```

Preview the example screens locally (binds to `127.0.0.1:4173` and serves `/example/dashboard.html`, `/example/`, and `/design-system/` including `tokens.css` and `design-system.css`):

```sh
node --experimental-strip-types tools/serve-example.ts
```

`npm run verify` runs lint, typecheck, and tests (including the eval suite).

To scan for private identifiers on your machine, copy [`.private-patterns.example`](.private-patterns.example) to `.private-patterns` and list one literal per line. That file stays untracked. You can also set `PRIVATE_PATTERNS` to a comma-separated list. The committed lint never stores those strings.

## Plug in a canvas

The designer and verifier declare Doop as an MCP server:

```yaml
mcpServers:
  doop:
    url: https://doop.design/mcp
```

Load the canvas guide, draw the round, then save each frame's HTML and inspect output to files for the lint. The lint and the pick validator do not call the canvas.

To use another canvas, point those workers at that canvas's MCP server, or save HTML and inspect-shaped JSON by hand. Keep the pick record fields the same.

## Adapt or onboard an existing design system

Use the automated onboarding skill ([`skills/setup-design-system/SKILL.md`](skills/setup-design-system/SKILL.md)) and CLI (`npm run setup-design-system`) to import tokens and components from Figma, Storybook, or an installed/local component library (defaults to `--dry-run`; pass `--apply` to stage, validate, and write):

```sh
# Figma (W3C DTCG JSON, Figma Variables JSON, canonical IR from Figma MCP, or live --file-key with FIGMA_TOKEN)
npm run setup-design-system -- --source figma --input <tokens.json> [--apply]

# Storybook (index.json / stories.json from a local dir or live URL + CSS/JSON tokens)
npm run setup-design-system -- --source storybook --storybook-dir <storybook-static> --tokens <tokens.css> [--apply]

# Connected component library (npm package in node_modules or repo-relative local path — no source copied)
npm run setup-design-system -- --source library --package <pkg-name> [--apply]
```

Onboarding writes non-secret provenance and library bindings to `design-system/source.yaml`, updates managed sections in `design-system/tokens.css` and `DESIGN.md`, and scaffolds valid Spectacular contracts in `design-system/components/`.

Or replace the example files manually:

- [`design-system/tokens.css`](design-system/tokens.css) — the token source of truth
- [`design-system/design-system.css`](design-system/design-system.css) & [`design-system/`](design-system/README.md) — base components and layout templates the design agent composes from
- [`DESIGN.md`](DESIGN.md) — allowed type families, guardrails, rejected looks
- [`skills/unslop-ui/SKILL.md`](skills/unslop-ui/SKILL.md) — Quick searches the lint reads

Keep the lint reading those files at runtime. Update the clean and slop fixtures so the tests still fail when a rule is broken.

## Layout

| Path | Role |
| --- | --- |
| `factory.yaml` | Blueprint: design round → frame lint → human pick → implement → review → verify → repair → ship |
| `workers/` | Foreman, designer, writer, reviewer, verifier, shipper |
| `runners/linux-gui.yaml` | Sandbox with GUI tooling for canvas work and browser verification |
| `stages/` | Stage prompts |
| `skills/` | Canvas round, unslop UI, UI verification |
| `tools/canvas/` | Frame lint and pick-record CLIs |
| `specs/design-picks/` | Pick records |

## License

MIT. Copyright Mariusz Cieśla. Open Factory Spec schemas in `vendor/open-factory-spec/` remain under their own MIT license. Component contract and guidelines schemas from [Spectacular](https://github.com/DirectedEdges/spectacular) (`@directededges/specs-schema` and `@directededges/specs-schema-core`, copyright Directed Edges) are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
