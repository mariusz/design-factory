---
name: setup-design-system
description: Automatically onboard or refresh an existing design system from Figma, Storybook, or a component library into the factory's tokens, Spectacular component contracts, guidelines, and DESIGN.md rules.
---

# Setup design system

Use this skill when adopting `open-design-factory` with an existing design system in Figma, Storybook, or an installed/local component library, or when refreshing tokens and components from that upstream source (one-way import into this repository).

Never persist API keys, auth headers, or absolute host paths into `design-system/source.yaml` or any tracked file. Never auto-commit, push, or open a pull request; git delivery belongs to the shipper.

## 1. Identify what the user has

Determine which source(s) apply (split sources are supported, such as Figma tokens plus a connected component library):

- **Figma:** Check whether a Figma MCP server is attached in your environment.
  1. If Figma MCP is available, inspect variables and components via the MCP tools, serialize the result as canonical `DesignSystemIR` JSON (`schemaVersion: "1"`, `mode: "imported"`, `source`, `tokens`, optional `modes`, `typeFamilies`, `components`) to a temporary file, and pass `--source figma --input <temp.json>`.
  2. If Figma MCP is unavailable and the user has `FIGMA_TOKEN` set plus a Figma file key, run `--source figma --file-key <key>` (with optional `--figma-mode <mode>`). Note that Figma's Variables REST API requires a Figma Enterprise plan; if it returns `403`, fall back to step 1 or step 3.
  3. Otherwise, ask the user to export W3C DTCG JSON or Figma Variables JSON from Figma and pass `--source figma --input <file.json>`.
- **Storybook:** Check whether the user has a local built directory (`storybook-static/`), a local Storybook project, or a live Storybook URL.
  1. For a local Storybook project without `index.json`, run `npx storybook index` in that project to generate `index.json`, then pass `--source storybook --storybook-dir <dir>` plus `--tokens <css-or-json>` if tokens live outside that directory.
  2. For a live URL, pass `--source storybook --storybook-url <url>` (and `--tokens <css-or-json>` when available). If the URL is behind auth or unreachable, fall back to a local `storybook-static` directory.
- **Connected library (npm package or repo-relative path):**
  1. Verify the package is already installed in `node_modules` (do not run `npm install` automatically without user approval) or sits at a repo-relative path.
  2. Run `--source library --package <pkg>` or `--source library --library-path <repo-relative-dir>`.
  3. If `.d.ts` export discovery finds no components, pass `--components Button,Card,...`. If combining with Figma tokens, pass `--components-only` (or run the Figma import second; token-only refreshes preserve `mode: connected` and `library` bindings).

## 2. Preview with dry-run first

Always run the CLI in default `--dry-run` mode first with the exact same flags you plan to apply (including `--prune-orphans` if you intend to prune) so you can review the change plan and any `DESIGN.md` / `unslop-ui` guardrail conflicts before writing:

```sh
npm run setup-design-system -- --source <figma|storybook|library> <source-flags>
```

Pass `--json` when you want structured output. Review:
- Files to create, update, preserve, or remove
- Retained orphan components (the built-in skeleton components stay intact unless `--prune-orphans` is passed; `--prune-orphans` refuses to delete hand-authored or locally modified bundles)
- Any `DESIGN.md` guardrail adjustments (for example, palettes that legitimately use `#ffffff` or `#000000`)

## 3. Apply atomically

Once the dry-run plan looks right, re-run with the exact same flags plus `--apply` (never add `--prune-orphans` for the first time at apply time):

```sh
npm run setup-design-system -- --source <figma|storybook|library> <source-flags> --apply
```

The CLI stages all changes in a temporary directory and runs component and privacy/vendor lint validation before touching the workspace. If staged validation fails, zero files are modified; fix the reported issue and re-run.

## 4. Enrich high-judgment artifacts

Static extraction handles tokens, `design-system/source.yaml`, and schema-valid `spec.yaml` scaffolds. Follow up with human-grade authoring where needed:

1. **`DESIGN.md`**: Update the North Star, Decision order, and Rejected looks prose outside the `<!-- design-system:managed:start/end -->` markers so they reflect the team's actual aesthetic and guardrails.
2. **`design-system/components/<slug>/guidelines.yaml`**: Replace or expand the default `proposed` rule with concrete RFC 2119 usage rules (`must`, `should`, `must-not`) from the team's docs or Storybook stories. Re-imports preserve existing `guidelines.yaml` files.
3. **`design-system/components/<slug>/description.md`**: Add state, slot, and accessibility notes. Re-imports preserve existing `description.md` files.

## 5. Verify the workspace

Finish by running the repository verification gates:

```sh
npm run validate-components
npm run verify
```

Confirm zero validation, lint, typecheck, or test findings before handing off.
