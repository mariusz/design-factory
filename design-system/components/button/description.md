# Button

Action control with four visual weights: primary (`.ds-btn--primary`), default secondary (`.ds-btn`), low-emphasis ghost (`.ds-btn--ghost`), and destructive (`.ds-btn--danger`).

- Keep **one** primary filled button per screen so the main action is unmistakable.
- Name the concrete action in two to three words (`Export CSV`, `Save settings`).
- For toggle filters, keep the default `.ds-btn` class and reflect state with `aria-pressed="true"`.
- Always preserve the `2px solid var(--accent)` `:focus-visible` outline for keyboard users.
