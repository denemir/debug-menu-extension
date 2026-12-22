import * as vscode from 'vscode';
import { Controller } from './controller';
import { OptionsPanel, SidebarProvider } from './views';

/** Returns the controller so that tests can inspect the running extension. */
export function activate(context: vscode.ExtensionContext): Controller {
	const options = new OptionsPanel(context.extensionUri, () => controller);
	const controller = new Controller(context.workspaceState, () => options.show(), context.extensionPath);

	const command = (id: string, run: () => unknown) => vscode.commands.registerCommand(`debugMenu.${id}`, run);
	context.subscriptions.push(
		controller,
		vscode.window.registerWebviewViewProvider('debugMenu.sidebar', new SidebarProvider(context.extensionUri, () => controller)),
		command('refresh', () => controller.reload()),
		command('openOptions', () => options.show()),
		command('runScript', async () => {
			if (!controller.state.groups.length) {
				await controller.reload();
			}
			try {
				await controller.pickAndRun();
			} catch (e) {
				vscode.window.showErrorMessage(`Debug Menu: ${(e as Error).message}`);
			}
		}),
		command('addAliasFile', () => controller.browsePath('aliasFiles')),
		command('addScriptFolder', () => controller.browsePath('scriptLocations')),
		command('addCluster', () => controller.handle({ type: 'addCluster' })),
		command('selectPresets', () => controller.selectPresets()),
		command('createPresets', () => controller.createPresets()),
	);

	controller.reload().catch(e => console.error('Debug Menu:', e));
	return controller;
}
