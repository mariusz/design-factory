# Agent instructions

This repository is a skeleton of a hands-off design factory. Any agent can follow it. Runtime-specific harness settings do not belong here.

Read `DESIGN.md` before drawing or building UI. Read `factory.yaml` for the stage order. Read the skill that matches the job.

## Flow

1. Designer draws a round on the canvas.
2. Frame lint filters slop before a person sees the round.
3. A person critiques and picks a frame at the human gate.
4. A pick record carries that pick, and their words, into the build.
5. Writer implements. Reviewer reads. Verifier checks and does not edit. Shipper alone touches Git and the pull request.
6. Review and verification share one repair. Stop on a second failure, stale or empty evidence, or infrastructure failure. A frame edited after approval goes back to the human gate.

## Commands

```sh
npm ci
npm run verify
# onboard an existing design system from Figma, Storybook, or a component library (defaults to --dry-run)
npm run setup-design-system -- --source <figma|storybook|library> [options]
# optional local private-content patterns: copy .private-patterns.example to .private-patterns
node --experimental-strip-types tools/canvas/frame-lint.ts --html <frame.html> --inspect <inspect.json>
node --experimental-strip-types tools/canvas/design-pick.ts specs/design-picks/<task>.yaml
```

## Ownership

- One writer per task.
- Reviewers inspect the diff read-only.
- The verifier runs checks against the reviewed snapshot and does not edit source.
- Only the shipper commits, pushes, or opens a pull request.

## Never

- Never claim a check you did not run.
- Never skip the lint or the human pick.
- Never paste canvas HTML into the product.
- Never spend a second repair on the same run.
