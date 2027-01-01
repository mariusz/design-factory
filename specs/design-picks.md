# Design picks and frame lint

A canvas round ends in one of two artifacts: a lint report before a person sees the frames, and a pick record after they choose one to build. Both run from files. Neither talks to the canvas.

## Pick record

When a person picks a frame to build, the agent writes `specs/design-picks/<task>.yaml`. The writer and reviewers treat that file as the design target.

Required fields:

| Field | Meaning |
| --- | --- |
| `canvasId` | Canvas id |
| `frameId` | Frame id |
| `frameVersion` | The version the canvas returned for that frame |
| `approvalStatus` | `approved` or `done`. Draft and review are not a pick |
| `spec` | Repo path of the page or component spec the build touches |
| `tokens` | Token names the frame uses, each defined in `design-system/tokens.css` |
| `pickedWords` | The person's exact words when they picked it |

The file name is the task slug: lowercase letters, digits and hyphens, ending in `.yaml`.

`node --experimental-strip-types tools/canvas/design-pick.ts <file>` validates one record. `--all` validates every `specs/design-picks/*.yaml`. A missing field, a non-pick approval, a spec path that does not exist, a token that `design-system/tokens.css` does not define, or a file name that does not match the slug fails.

[`example.yaml`](design-picks/example.yaml) is the documented format sample. It is not a live canvas approval.

If the frame is edited after approval, the version no longer matches. That is not a repair. Work returns to the human pick gate.

## Frame lint

Before a round is shown, save each frame's HTML and inspect JSON, then run:

```sh
node --experimental-strip-types tools/canvas/frame-lint.ts --html <frame.html> --inspect <inspect.json>
```

The lint reads those two files, plus [`DESIGN.md`](../DESIGN.md), [`skills/unslop-ui/SKILL.md`](../skills/unslop-ui/SKILL.md) and [`design-system/tokens.css`](../design-system/tokens.css). It reports findings. It does not score composition, layout or taste.

It flags:

- Needles from the unslop-ui Quick searches table that can appear in frame HTML or inspect data
- Rejected looks in `DESIGN.md` that a machine can see: pure `#000000` or `#ffffff`, gradient text, thick side stripes, extra type families, uppercase eyebrows
- Hard-coded colors, font sizes, radii and families that already have a token in `design-system/tokens.css`

Inspect `problems` (overflow, overlap, clipped text) are layout candidates. The lint leaves them alone.

Exit `0` means no findings. Exit `1` means findings, printed one per line. Exit `2` means the inputs could not be read.

Fixtures live in `tools/canvas/fixtures/frame-lint/`.
