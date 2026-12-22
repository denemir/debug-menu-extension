# Debug Menu

A VS Code sidebar for everyday debugging in TypeScript/React and C# projects. Run scripts and aliases, check your servers, see which Kubernetes pods are down and redeploy them, and let the browser repeat your test steps.

## Install

1. Download the `.vsix` file from the [latest release](https://github.com/denemir/debug-menu-extension/releases/latest).
2. In VS Code, open **Extensions**, choose **… > Install from VSIX**, and pick the file.
3. Run **Developer: Reload Window**, then open **Debug Menu** in the activity bar.

Needs VS Code 1.150 or newer. To build it yourself, see [Install from source](#install-from-source).

## Debug tab

<img src="docs/screenshots/debug-tab.png" alt="The Debug tab, with the current branch and a searchable list of aliases and scripts" width="320">

- **Branch and file details:** the current branch, uncommitted changes, and the open file's problems, project and last change. Click it for more.
- **Quick actions:** type-check, lint or test the current file, debug in the browser, `dotnet` build, test and watch, insert a log line, and find leftover debug statements. Only the ones that fit your project are shown.
- **Alias editing:** press **+** next to an alias file to add an alias, or open an alias and choose **Edit**. You see the old and new line before a change is saved, unless you turn off **Confirm alias changes**. Functions and multi-line aliases can be edited in the file itself.
- **Scripts and aliases:** everything you can run, grouped by the file or folder it comes from. Press the play button to run an item, or click its name to add arguments, pin it, or open its source. You can also use **Debug Menu: Run Script or Alias…** in the Command Palette.

| Badge | Color | What it is |
|---|---|---|
| A | Purple | Alias or function from an alias file |
| S | Blue | Script file |
| P | Green | `package.json` script |
| C | Orange | Your own shortcut |

When a workspace has both frontend and backend projects, a filter lets you show one or the other.

## Servers tab

<img src="docs/screenshots/servers-tab.png" alt="The Servers tab, with a dev server that is not running and the button to connect to pods" width="320">

Shows whether your servers are up. Dev servers are detected from `launchSettings.json`, Vite config and `package.json`. Add others by URL, by port, or as `tcp://host:port` for databases.

### Pods

The Servers tab also shows the services running in Kubernetes, including clusters managed by Rancher. `kubectl` isn't needed.

1. Download the kubeconfig file from your cluster's page in Rancher.
2. In the Servers tab, choose **Connect to pods** and pick the file. Servers in `~/.kube/config` are offered too.
3. Choose the namespace your services run in, and a name to show. Use **+** to add more.

- Services with problems come first. Click one to see why it is down, its recent warnings, and its logs, including the logs from before a crash.
- **Redeploy** replaces a service's pods with new ones, like Redeploy in Rancher. It downloads the image again only if the service is set to always pull it. It doesn't build your code.
- **Stop** shuts down all of a service's pods after you confirm. **Start** brings back the same number.

#### Logins

- The kubeconfig file is used where it is. Its login isn't copied into the settings, so keep the file, and keep it private: it gives the same access as your account.
- Your Rancher or Kubernetes account decides what you can see and do. If it may only look, the buttons are hidden.
- You normally don't need to go through SSO again, because the file contains a token. When the token expires, choose **Import new kubeconfig…** and pick a fresh download.
- Some kubeconfigs contain no token and start a program such as `rancher` or `kubelogin` instead. That program must be installed.
- If SSO also guards the address in the kubeconfig, a token can't get through, and the extension says so.
- For a proxy, use VS Code's `http.proxy` setting. The `proxy-url` field in a kubeconfig is ignored.

## Browser tab (experimental)

<img src="docs/screenshots/browser-tab.png" alt="The Browser tab, with two shortcuts that finished and the Redux store, where two added orders are marked in green" width="320">

Lets the browser do the steps you repeat after every change, such as logging in and filling in a form, and shows your app's Redux store. Needs Chrome, Chromium or Edge.

### Record a shortcut

1. Start your app.
2. In the Browser tab, choose **+ > Record a shortcut**. Pick your app or enter its address, and name the shortcut.
3. A browser window opens. Do the steps you want to repeat. They appear in the Browser tab as you go.
4. Choose **Save** in the Browser tab. Closing the window saves too, and **Cancel** throws the recording away.

Passwords aren't recorded. You are asked for them when the shortcut runs.

Two changes are worth making to a new recording. Click it, then choose **Edit**:

- Add a last step that shows it worked, such as `{ "waitFor": "text*=Order created" }`. Otherwise it only checks that every click was possible.
- Remove `"show": true` to run it in the background.

### Run a shortcut

- Press the play button. A terminal shows each step, and asks for anything that is missing. Press the stop button, or Ctrl+C in that terminal, to stop.
- To choose the values first, click the shortcut's name and fill in its fields.
- Or use **Debug Menu: Run Browser Shortcut…** in the Command Palette.
- To use a key, add this to `keybindings.json`:

```json
{ "key": "ctrl+alt+o", "command": "debugMenu.runBrowserShortcut", "args": { "name": "New order", "args": { "user": "admin" } } }
```

If a step fails, you see which one, the console errors and a screenshot. **Open dev tools** shows the page as it was, even when it was hidden. Set `"devTools": true` to open them by themselves.

### Choose where it runs

| Setting | Where it runs |
|---|---|
| Neither | Hidden. Only what your app saved to its server is left afterwards |
| `"show": true` | In a window that stays open, so you can continue from there |
| `"connect": 9222` | In the tab that is open in your own browser |

To use your own browser, start it with two extra options, then use the same number in `connect`:

```
chromium-browser --remote-debugging-port=9222 --user-data-dir="$HOME/.dev-browser" http://localhost:3000
```

Leave out `url` to continue on the page that is open. With a `url`, the page is loaded again first. The port gives every program on your computer control over that browser, so only use it with a profile for development.

Otherwise shortcuts use their own browser profile, so your usual logins and extensions aren't there. Add options for it, such as `--disable-web-security`, in `debugMenu.browserArguments`.

### Write a shortcut

**+ > Write a shortcut** adds an example to `debugMenu.browserShortcuts` in your settings. VS Code suggests the fields as you type. A presets file can hold them too, in `browserShortcuts`.

```json
{
	"name": "New order",
	"url": "${server}/orders",
	"args": [
		{ "name": "server", "options": ["http://localhost:3000", "https://staging.example.com"], "default": "http://localhost:3000" },
		{ "name": "user", "options": ["admin", "tester"] },
		{ "name": "password", "secret": true }
	],
	"commands": [{ "command": "yarn start", "waitFor": "http://localhost:3000" }],
	"steps": [
		{ "ifShown": "text=Log in", "steps": [
			{ "fill": "label=User name", "with": "${user}" },
			{ "fill": "label=Password", "with": "${password}" },
			{ "press": "Enter" }
		] },
		{ "click": "text=New order" },
		{ "select": "label=Size", "option": "Large" },
		{ "click": "text=Save" },
		{ "waitFor": "text*=Order created" }
	]
}
```

- **Arguments** (`args`) are used as `${name}`. One without a value or `default` is asked for in the terminal, with its `options` as a list. Secret ones can be remembered in your system's password store.
- **Commands** run first. One with `waitFor` keeps running, and is skipped when that address is already up.

| Step | What it does |
|---|---|
| `click`, `hover` | Clicks or points at an element |
| `fill` + `with` | Replaces the text in a field |
| `select` + `option` | Picks from a dropdown |
| `press` | Presses a key, such as `Enter` |
| `waitFor`, `waitUntilGone` | Waits until an element is shown or gone |
| `ifShown` + `steps` | Does the inner steps only if an element is shown |
| `goto`, `wait` | Loads another address, or waits a number of seconds |
| `loadState`, `setState`, `saveState`, `dispatch` | Works with the Redux store, see below |

Elements are found in these ways:

| Written as | Finds |
|---|---|
| `text=Save` | The element with exactly this text |
| `text*=created` | The element with this in its text |
| `label=Email` | The field with this label |
| `placeholder=Search` | The field with this placeholder |
| `testid=save` | `data-testid` and similar attributes |
| `#list .title` | Any CSS selector |
| `#list >> text=Edit` | The second part inside the first |

Every step waits up to 10 seconds for its element, or as many as `timeout` says. Dialogs from the page are answered with OK during a run. Elements inside frames can't be reached.

### Change the store

Putting data straight into the Redux store is much faster than repeating the steps that create it.

- **One part:** `setState` changes only the paths you name. The rest stays as it is, and children that don't exist yet are added.

```json
{ "setState": { "newChild": { "ready": true }, "orders.filter": "open", "orders.list[0].title": "Lamp" } }
```

- **A saved state:** set up your app the way you want it, choose **+ > Save store state**, and use `{ "loadState": "name" }`. This also accepts the path of a JSON file. Top-level children that aren't in the file stay as they are.
- **An action:** `{ "dispatch": "orders/added", "payload": { "title": "Lamp" } }`

Good to know:

- This works with Redux Toolkit, and with plain Redux that is set up for Redux DevTools.
- A top-level child without a reducer stays until the page reloads, but your app's actions can't change it.
- Your server doesn't know about data that is only in the store. A saved state can stop working when the store's structure changes.
- States can contain login tokens. They are saved outside your project, readable only by you. Remove what you don't need before sharing one.

### Watch the store

Choose **Watch the store** at the bottom of the Browser tab. It uses a page that is already open in the shortcuts' window or in your own browser (`debugMenu.browserPort`), and otherwise offers to open one.

- Expand the tree to look around. Hover over a line and press the pin to track it. Tracked parts are listed first and are remembered for the workspace. **+** tracks a path you type, even one that doesn't exist yet.
- Changes are marked like in Git: green **+** for added, red **−** for removed, and yellow **~** with counts for something that changed inside. A changed value shows the old line and the new one.
- **Only changes** hides the rest. The check marks button marks everything as seen, so that only later changes show up. Loading the page again also starts over.

List items with an `id` are compared by it, so adding one at the top doesn't mark the whole list. The tree is read-only and updates twice a second while it is visible.

## Options tab

<img src="docs/screenshots/options-tab.png" alt="The Options tab, with the environment, presets, alias files, script folders and behavior" width="320">

Choose your environment, add alias files and script folders, choose a presets file, or open the full options window.

<img src="docs/screenshots/options-window.png" alt="The full options window next to the sidebar" width="800">

## Presets

A presets file holds options that a team or another machine can reuse. A `.debugmenu.json` file in the workspace folder is used automatically. Create one from your current options with **Debug Menu: Create Presets File**.

```json
{
	"name": "My project",
	"aliasFiles": ["scripts/aliases.sh", "~/.bash_aliases"],
	"scriptLocations": ["scripts", "~/.../tools/deploy"],
	"shortcuts": [{ "name": "Start database", "command": "docker compose up -d db", "area": "backend" }],
	"servers": [{ "name": "API", "url": "http://localhost:5000/health", "area": "backend" }],
	"clusters": [{ "name": "Dev", "context": "dev", "namespace": "shop", "kubeconfig": "~/.kube/dev.yaml" }],
	"serverCheckInterval": 30
}
```

`clusters` holds only the path to a kubeconfig, so everyone keeps their own file there. Never commit a kubeconfig to a repository.

Paths can be written so they work wherever the repository is:

| Path | Meaning |
|---|---|
| `scripts` | Relative to the workspace folder |
| `~/bin` | In your home folder |
| `~/.../tools/deploy.sh` | Wherever `tools/deploy.sh` is in or around the workspace |
| `${env:TOOLS}/run.ps1` | Uses an environment variable |

A full path from another machine also works when it points into a repository with the same layout.

## Environment

**Environment** in the options is set to **Auto-detect**, with the system it found in parentheses, such as "RHEL 9.4". You can also pick Windows, Red Hat, other Linux or macOS yourself. It decides which script types are listed and which alias files are suggested. It applies to one machine and is not stored in presets.

## Good to know

- The extension runs scripts from your workspace, so it only works in trusted workspaces.
- On Linux and macOS, scripts run with the program on their `#!` line and don't need to be executable. Scripts without a file extension are listed when they have one. PowerShell scripts need `pwsh`.
- On Linux, debugging in the browser needs Chrome, Chromium or Edge. Without one, the page opens in your default browser.
- With Remote - SSH, install the extension on the remote machine. Scripts, Git, server checks and pods then run from there, so the kubeconfig file has to be there too.
- Shell scripts and Bash aliases need Git Bash on Windows. Set `debugMenu.bashPath` if it isn't found.
- Aliases run in the terminal you last used, so they act on the folder it is in. If it is busy, you are asked first. Change this with **Run aliases in** in the options. An alias that changes folder only moves the terminal when both use the same kind of shell.
- With no folder open, VS Code can only run scripts in your home folder.
- PowerShell scripts run with the `Bypass` execution policy.

## Install from source

```
yarn install
yarn install-local
```

This builds `debug-menu.vsix` and installs it in VS Code. Run `yarn install-local` again after making changes, then run **Developer: Reload Window**. Your settings and pins are kept.
