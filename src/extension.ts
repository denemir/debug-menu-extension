import * as vscode from 'vscode';

export function activate(context: vscode.ExtensionContext) {
	// The command ID must match contributes.commands in package.json
	const disposable = vscode.commands.registerCommand('debug-menu-extension.helloWorld', () => {
		const panel = vscode.window.createWebviewPanel(
			'debugMenu',
			'Debug Menu',
			vscode.ViewColumn.One,
		);
		panel.webview.html = getHtml();
	});

	context.subscriptions.push(disposable);
}

function getHtml(): string {
	return `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none';">
	<title>Debug Menu</title>
</head>
<body>
	<h1>Hello World!</h1>
</body>
</html>`;
}

export function deactivate() {}
