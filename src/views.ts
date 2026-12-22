import { randomBytes } from 'crypto';
import * as vscode from 'vscode';
import { Controller } from './controller';
import { ToHost } from './shared';

type ViewName = 'sidebar' | 'panel';

function connect(webview: vscode.Webview, extensionUri: vscode.Uri, controller: Controller, view: ViewName, onTab?: (tab: string) => void): vscode.Disposable {
	const dist = vscode.Uri.joinPath(extensionUri, 'dist');
	webview.options = { enableScripts: true, localResourceRoots: [dist] };
	const subscription = vscode.Disposable.from(
		controller.onDidUpdate(change => void webview.postMessage(change)),
		webview.onDidReceiveMessage((message: ToHost) => {
			if (message.type === 'ready') {
				void webview.postMessage(controller.state);
			} else if (message.type === 'tab') {
				onTab?.(message.tab);
			} else {
				void controller.handle(message);
			}
		}),
	);
	const nonce = randomBytes(16).toString('base64');
	const uri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(dist, name));
	webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta name="viewport" content="width=device-width, initial-scale=1">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
	<link rel="stylesheet" href="${uri('style.css')}">
	<title>Debug Menu</title>
</head>
<body data-view="${view}">
	<script nonce="${nonce}" src="${uri('webview.js')}"></script>
</body>
</html>`;
	return subscription;
}

export class SidebarProvider implements vscode.WebviewViewProvider {
	constructor(private readonly extensionUri: vscode.Uri, private readonly controller: () => Controller) {}

	resolveWebviewView(view: vscode.WebviewView) {
		const controller = this.controller();
		let tab = '';
		const update = () => {
			controller.setServersVisible(view.visible && tab === 'servers');
			controller.browser.store.setVisible(view.visible && tab === 'browser');
		};
		const connection = connect(view.webview, this.extensionUri, controller, 'sidebar', next => {
			tab = next;
			update();
		});
		view.onDidChangeVisibility(update);
		view.onDidDispose(() => {
			connection.dispose();
			controller.setServersVisible(false);
			controller.browser.store.setVisible(false);
		});
	}
}

/** The full-size options window. Only one is open at a time. */
export class OptionsPanel {
	private panel?: vscode.WebviewPanel;

	constructor(private readonly extensionUri: vscode.Uri, private readonly controller: () => Controller) {}

	show() {
		if (this.panel) {
			this.panel.reveal();
			return;
		}
		const panel = vscode.window.createWebviewPanel('debugMenu.options', 'Debug Menu Options', vscode.ViewColumn.Active, { retainContextWhenHidden: true });
		panel.iconPath = new vscode.ThemeIcon('settings-gear');
		const connection = connect(panel.webview, this.extensionUri, this.controller(), 'panel');
		panel.onDidDispose(() => {
			connection.dispose();
			this.panel = undefined;
		});
		this.panel = panel;
	}
}
