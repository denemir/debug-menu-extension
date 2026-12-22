# Debug Menu

A VS Code sidebar for everyday debugging in TypeScript/React and C# projects.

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

The Servers tab also shows the services running in Kubernetes, including clusters managed by Rancher. Choose **Connect to pods**, then pick a kubectl context and a namespace. Add as many as you like.

- Services with problems come first. Click one to see why it is down, its recent warnings, and its logs, including the logs from before a crash.
- **Redeploy** replaces a service's pods with new ones, like Redeploy in Rancher. It downloads the image again only if the service is set to always pull it. It doesn't build your code.
- **Stop** shuts down all of a service's pods after you confirm. **Start** brings back the same number.

This needs `kubectl` (or OpenShift's `oc`) and uses the login you already have. For Rancher, download the kubeconfig file from the cluster's page and choose **Use another kubeconfig file…**. Your Rancher or Kubernetes account decides what you can see and do.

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
	"serverCheckInterval": 30
}
```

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
- With Remote - SSH, install the extension on the remote machine. Scripts, Git and server checks then run there.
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
