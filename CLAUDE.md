# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A VS Code extension intended to provide a simple debug menu for a TypeScript/React project. It is currently a barebones starting point: one command, `debug-menu-extension.helloWorld`, opens a webview panel showing "Hello World!".

## Commands

Uses Yarn v1 (`yarn.lock`). Several scripts call `yarn run` internally, so they fail under `npm run` if Yarn isn't on PATH.

- `yarn compile`: type-check, lint, and bundle to `dist/`
- `yarn watch`: run esbuild and `tsc --noEmit` in watch mode
- `yarn package`: production bundle (minified, no sourcemaps); also runs as `vscode:prepublish`
- `yarn check-types` / `yarn lint`: run either check alone
- `yarn test`: run all tests in a downloaded VS Code instance; `pretest` compiles the tests, bundles, and lints first

To run a single test, compile and then filter by name or by compiled file:

```
yarn compile-tests && yarn compile
yarn vscode-test --grep "Hello World"
yarn vscode-test --run out/test/extension.test.js
```

To try the extension manually, press F5 in VS Code ("Run Extension"). This starts the watch task and opens an Extension Development Host.

## Architecture

There are two separate build outputs:

- **`dist/extension.js`** is the extension itself (`main` in `package.json`), bundled by esbuild from the single entry point `src/extension.ts`. esbuild does not type-check; `tsc --noEmit` does that separately. `vscode` is external because the host provides it at runtime.
- **`out/`** is plain `tsc` output, used only for tests. `.vscode-test.mjs` loads `out/test/**/*.test.js`, so edits to `src/test/` have no effect until `compile-tests` or `watch-tests` runs.

`.vscodeignore` excludes `node_modules` from the published package, so runtime dependencies must be bundled by esbuild. Any file loaded at runtime but not bundled (such as webview assets) needs its own esbuild entry point or copy step, and must not be left in the excluded `src/`.

Commands are declared in `package.json` under `contributes.commands` and registered in `activate()`; the IDs must match. `activationEvents` is empty because VS Code activates the extension automatically for contributed commands.

Tests use Mocha's TDD interface (`suite`/`test`), not `describe`/`it`.
