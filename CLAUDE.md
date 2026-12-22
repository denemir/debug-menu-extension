# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

A VS Code extension that adds a "Debug Menu" sidebar for TypeScript/React and C# work: run scripts and aliases, check servers, and see branch and file details. `README.md` describes the features and the presets file.

## Commands

Uses Yarn v1 (`yarn.lock`). Several scripts call `yarn run` internally, so they fail under `npm run` if Yarn isn't on PATH.

- `yarn compile`: type-check, lint, and bundle to `dist/`
- `yarn watch`: run esbuild and `tsc --noEmit` in watch mode
- `yarn package`: production bundle (minified, no sourcemaps); also runs as `vscode:prepublish`
- `yarn install-local`: build `debug-menu.vsix` and install it in the user's own VS Code (`yarn build-vsix` only builds it)
- `yarn check-types` / `yarn lint`: run either check alone
- `yarn test`: run all tests in a downloaded VS Code instance; `pretest` compiles the tests, bundles, and lints first

To run a single test, compile and then filter by name or by compiled file:

```
yarn compile-tests && yarn compile
yarn vscode-test --grep "Stops a running script"
yarn vscode-test --run out/test/extension.test.js
```

To try the extension manually, press F5 in VS Code ("Run Extension"). This starts the watch task and opens an Extension Development Host. Open `test-fixtures/workspace` in it for sample scripts, projects and presets; the integration tests use the same folder and assert its exact contents.

## Architecture

There are two separate build outputs:

- **`dist/extension.js`** is the extension itself (`main` in `package.json`), bundled by esbuild from `src/extension.ts`. The webview is a second, browser bundle: `src/webview/main.ts` and `style.css` become `dist/webview.js` and `dist/style.css`. esbuild does not type-check; `tsc --noEmit` does that separately. `vscode` is external because the host provides it at runtime.
- **`out/`** is plain `tsc` output, used only for tests. `.vscode-test.mjs` loads `out/test/**/*.test.js`, so edits to `src/test/` have no effect until `compile-tests` or `watch-tests` runs.

`.vscodeignore` excludes `node_modules` from the published package, so runtime dependencies must be bundled by esbuild. Any file loaded at runtime but not bundled (such as webview assets) needs its own esbuild entry point or copy step, and must not be left in the excluded `src/`.

### Data flow

- `Controller` (`src/controller.ts`) owns a single `State` object, defined in `src/shared.ts`. It fires partial updates, and `src/views.ts` forwards them to every open webview. The sidebar and the full options window are the same bundle, switched by `data-view` on `<body>`.
- Webviews only send `ToHost` messages. They refer to runnable items by ID and never send a command to run: the `execution` stays on the host, in `Item` (`src/sources.ts`).
- `region()` in `src/webview/dom.ts` redraws a part of the page only when its data changes. Anything a drawing function reads must be included in the data passed to it.
- Items run as VS Code tasks (`src/runner.ts`), which provides the terminal, exit code and stop button. Shell scripts and aliases need Git Bash on Windows; aliases run through an interactive shell that sources their file. By default (`aliasTerminal: current`) aliases skip tasks and are typed into the user's last-used terminal by `src/terminals.ts`, which must never type into a busy terminal. The extension activates on startup so that it can track which terminals are busy.

Red Hat Enterprise Linux is the main target, though development happens on Windows. `.github/workflows/test.yml` runs the tests on AlmaLinux 9 (a RHEL 9 rebuild).

`src/environment.ts` holds the per-system defaults. The user can override the detected system, so use `options.environment.active` for what to list or suggest, but `process.platform` for how to start a process.

### Pods

`src/kubeconfig.ts` reads kubeconfig files and gets the login, `src/kubeApi.ts` sends requests, `src/kube.ts` turns the answers into services and pods without side effects, and `src/clusters.ts` ties them together. kubectl is not used. Never log or show kubeconfig contents, and never follow redirects, since both could leak the token. `src/test/kube.test.ts` runs a small Rancher-like server; the `cluster` job in `.github/workflows/test.yml` runs `src/test/cluster` against a real kind cluster. To run those tests elsewhere, set `DEBUG_MENU_CLUSTER` to a context and `DEBUG_MENU_VIEWER` to a view-only kubeconfig, but only for a throwaway cluster: they stop and restart services in its `demo` namespace.

### Browser shortcuts

`src/browser/` drives Chrome, Chromium or Edge over the DevTools protocol, without a library. `definition.ts` checks shortcuts, `cdp.ts` starts or connects to a browser, `tab.ts` carries out steps, and `shortcuts.ts` ties them to VS Code. Functions in `page.ts` are sent to the page as text, so they may only use their parameters, `findAll` and `findStore`. `installStoreHook` poses as the Redux DevTools extension to reach the store. `storeWatch.ts` asks the page only for the parts of the store that are on screen (`readStore`), because stores can be very large. Values of secret arguments must never reach settings, commands, logs or messages.

To add a kind of step, update `BrowserStep` in `src/shared.ts`, `STEPS` and `describeStep` in `definition.ts`, `perform` in `tab.ts`, and the schemas in `package.json` and `media/presets.schema.json`.

`src/test/browser` has its own label, `browser`, and bundles `test-fixtures/browser-app`. It is skipped when no browser is installed. React and Redux are only there for that app.

### Settings and presets

`src/config.ts` joins list settings across user settings, workspace settings and the presets file. For single values, a setting the user has set wins over presets. To add a single-value setting, update `Scalars` and `SCALARS` in `src/shared.ts`, `SCALAR_CHECKS` in `src/presets.ts`, `contributes.configuration` in `package.json`, and `media/presets.schema.json`.

Configured paths always go through `resolvePath` in `src/paths.ts`, which handles `~`, `${workspaceFolder}`, `...` and paths from other machines.

Commands are declared in `package.json` under `contributes.commands` and registered in `src/extension.ts`; the IDs must match.

Tests use Mocha's TDD interface (`suite`/`test`), not `describe`/`it`.
