# Debug Menu

A VS Code sidebar for everyday debugging in TypeScript/React and C# projects. Run scripts and aliases, check your servers, and see which Kubernetes pods are down and redeploy them.

## Install

1. Download the `.vsix` file from the [latest release](https://github.com/denemir/debug-menu-extension/releases/latest).
2. In VS Code, open **Extensions**, choose **… > Install from VSIX**, and pick the file.
3. Run **Developer: Reload Window**, then open **Debug Menu** in the activity bar.

Needs VS Code 1.150 or newer. To build it yourself, see [Install from source](#install-from-source).

## Debug tab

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

## Options tab

Choose your environment, add alias files and script folders, choose a presets file, or open the full options window.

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
