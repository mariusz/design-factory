---
name: unslop-ui
description: Find the habits that make an interface look generated. Use when drawing, reviewing, or cleaning up a frame or a built page.
---

# Unslop UI

A short anti-slop list for this factory. The frame lint reads the Quick searches table. Check each hit on the screen; a match is a finding, not a taste verdict.

If something on the screen is not useful, remove it. What a person chose wins over this list.

## Decoration

- Drop colored side stripes on rows or cards unless the color is a real key.
- Use one flat color. Skip gradients, glows, and colored shadows unless they are a scroll mask.
- Do not use emoji as icons.
- Do not number items `01`, `02`, `03` unless they are real steps.
- Do not start from Inter and Lucide unchanged.
- Normalize corner radii across sibling surfaces and keep nested corners concentric.
- Add a little personality that fits the product: a real mark, purposeful color cues, or a bespoke visual detail instead of a default template.

## Words

- Delete helper lines that repeat the label.
- Do not use hype words such as supercharge, elevate, or seamless.
- Do not put a small pill or tracked capitals above the heading.
- Name the action on the button: Send invite, not Submit.
- Fix awkward line breaks: keep short metadata, counts, and timestamps on one line, and avoid single-word orphans.

## Hierarchy

- One filled button for the main action.
- Three or four type sizes. Use weight and color for the rest.

## Alignment

- One left edge and one right edge per column.
- Align icons on one shared vertical edge across logos, cards, and navigation.
- Standardize spacing on a clear scale: same relationship, same gap; wider gaps between groups than within them.

## Quick searches

Starting points, not proof. Check each hit on the screen.

| Looking for | Search for |
| --- | --- |
| Stripes | `border-left:`, `border-inline-start`, `border-l-` |
| Gradients and glows | `linear-gradient`, `radial-gradient`, `bg-gradient`, `background-clip: text`, `blur-3xl` |
| Beige and default looks | `#F4F1EA`, `#FAF7F2`, `#D97757`, a serif on headings only, `Inter`, `lucide` |
| Capitals | `text-transform: uppercase`, `letter-spacing: .1em`, `tracking-wide` |
| False steps | `01`, `02` |
| Vague buttons | `>Submit<`, `>OK<`, `>Confirm<` |
| Hype | `Supercharge`, `seamless` |
