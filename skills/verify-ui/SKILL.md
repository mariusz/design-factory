---
name: verify-ui
description: Drive the built page in a real browser and save evidence. Use after a UI change, before claiming it works.
---

# Verify the UI

This skill proves one change on the real user path. `npm run verify` checks contracts. This skill leaves screenshots and an action log a reviewer can open.

The GUI runner (`runners/linux-gui.yaml`) is the sandbox for this work.

## Launch

Serve the page under test. For the example page:

```sh
node --experimental-strip-types tools/serve-example.ts
```

Open `http://127.0.0.1:4173/example/` in a browser at desktop width, then at a phone width. Prefer reduced motion as a second pass when the page moves.

## Drive

Walk the path a visitor uses: the control they click, the field they type in. Do not set state from the console.

Check:

- The page loads
- The heading and main action are present
- Layout holds at desktop and phone widths
- Tokens from `design-system/tokens.css` are in use, not one-off values the pick record did not name

## Evidence

Save files outside the tree under test if writing would reload a dev server. Keep:

- `actions.log`: each step and its result
- screenshots named `<subject>-<state>.png`
- a note of widths and states you could not reach

A screenshot of the first paint is not verification. Confirm the behavior the change claims.

## After approval

If the canvas frame version no longer matches the pick record, stop. That is not a repair. Return to the human pick gate.
