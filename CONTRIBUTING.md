# Contributing

Thanks for helping. CanvasFlow is one package, `canvasflow`, with subpath entries. The rules that keep it that way are in
[`AGENTS.md`](AGENTS.md): zero runtime dependencies, a platform-free core, immutable records, one outline per shape,
untrusted data stays data, tree-shakeable modules. Please read it before you start a change.

## Setup

You need Node 22 or newer and npm.

```sh
npm ci
npm run check            # typecheck, unit tests, build, tree-shaking budgets
npm run example          # the playground on http://localhost:5173
npx playwright install   # once, for the real-browser suite
npm run test:browsers    # Chromium, Firefox and WebKit against the playground
```

## Changes

- Start a bug fix with a test that fails without it.
- Test every public behavior. A new shape, tool, action, event, binding or transport follows the checklist in `AGENTS.md`.
- Add an entry under "Unreleased" in `CHANGELOG.md` for anything a user can notice. A change that breaks existing code
  (public API or behavior) needs a major version and a migration note.
- Run `npm run check` before you open a pull request; it has to pass.
