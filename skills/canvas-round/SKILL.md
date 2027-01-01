---
name: canvas-round
description: Run a design round on a canvas, lint the frames, log critique, and write a pick record. Use when designing a page, making layout variants, or when a person reacts to a design.
---

# Canvas round

`DESIGN.md` says what the example system is. This skill says how a round runs. The brief in front of you wins over recorded taste.

[references/feedback.md](references/feedback.md) stores a person's exact words, dated, with a link to what they were looking at.

## Run a round

1. Read `DESIGN.md`, `design-system/README.md`, and the feedback log, then look at the canvas. Trust the canvas over these files.
2. Stay on the canvas. Write no product code until a person picks a frame to build.
3. Never edit an earlier artboard. Each round gets a new page and new artboards. Shared tokens and components change the past if you edit them; add a new one instead.
4. Make three or four variants that differ in structure, starting from the base layouts in `design-system/layouts/` and base components in `design-system/components.html`. A new color or size on the same layout is not a variant.
5. Use real copy from the spec. Shorten if you must; do not invent claims.
6. Check a phone width as well as desktop.
7. Lint each frame before anyone sees it. Save frame HTML and inspect JSON, then run `node --experimental-strip-types tools/canvas/frame-lint.ts --html <frame.html> --inspect <inspect.json>`. Fix or drop frames with findings. See [specs/design-picks.md](../../specs/design-picks.md).
8. Report briefly. Link each artboard, give its idea in a line, and say which widths you did not check.

## When a person reacts

1. Add a row to the feedback log with the date, their exact words, and a link to the design.
2. If the same correction comes up twice, make it a step above. If a machine could catch it, write a check instead.

## When a person picks one to build

Write a pick record at `specs/design-picks/<task>.yaml` with the canvas id, frame id, frame version, approval status, the spec file, the tokens the frame uses, and their exact words. Validate it with `node --experimental-strip-types tools/canvas/design-pick.ts specs/design-picks/<task>.yaml`. The writer and reviewers use that record as the design target.

List where the design breaks a rule in `DESIGN.md` and get an answer on each before writing code. Rebuild the frame with the project's tokens. Do not paste canvas HTML. Then prove the built page with [verify-ui](../verify-ui/SKILL.md).
