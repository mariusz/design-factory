# Form control

Vertical field stack (`.ds-form` > `.ds-field`) with explicit `<label>` above `.ds-input`, `.ds-select`, or `.ds-textarea`, muted `.ds-hint` text, semantic `.ds-error` feedback, and a hairline-separated `.ds-form-footer`.

- Always bind `<label for="...">` to the control's `id` and reference hints/errors with `aria-describedby`.
- Omit `.ds-hint` if the label already says everything needed.
