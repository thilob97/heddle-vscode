// Aktivierung: Ausgabekanal, Statusleiste, Binary-Suche, Zustand und Befehle.

import * as vscode from "vscode";

import { resolveBinary } from "./binary";
import { Heddle } from "./cli";
import { HeddleState } from "./state";

const INSTALL_URL = "https://github.com/thilob97/heddle#installation";

let state: HeddleState | undefined;
let status: vscode.StatusBarItem | undefined;
let warnedMissingBinary = false;

function updateStatus(): void {
  if (!status) return;
  if (!state || state.error) {
    status.text = "$(warning) Heddle";
    status.command = "heddle.showOutput";
    status.tooltip = state?.error ? `heddle: ${state.error}` : "heddle wurde nicht gefunden.";
    return;
  }
  const snapshot = state.snapshot;
  status.text = "$(checklist) Heddle";
  status.command = "heddle.openBoard";
  status.tooltip = snapshot ? `heddle ${snapshot.version} · ${snapshot.home}` : "Heddle";
}

async function selectBinary(): Promise<void> {
  const picked = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    openLabel: "heddle wählen",
  });
  if (!picked?.length) return;
  await vscode.workspace
    .getConfiguration("heddle")
    .update("binary", picked[0].fsPath, vscode.ConfigurationTarget.Global);
  const reload = await vscode.window.showInformationMessage(
    "Fenster neu laden, damit der neue Pfad gilt.",
    "Neu laden",
  );
  if (reload === "Neu laden") {
    await vscode.commands.executeCommand("workbench.action.reloadWindow");
  }
}

async function warnMissingBinary(): Promise<void> {
  if (warnedMissingBinary) return;
  warnedMissingBinary = true;
  const choice = await vscode.window.showWarningMessage(
    "heddle wurde nicht gefunden. Ohne die CLI kann die Erweiterung keine Tickets lesen.",
    "Pfad wählen",
    "Installation",
  );
  if (choice === "Pfad wählen") {
    await selectBinary();
  } else if (choice === "Installation") {
    await vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL));
  }
}

function registerBaseCommands(output: vscode.OutputChannel, context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand("heddle.showOutput", () => output.show(true)),
    vscode.commands.registerCommand("heddle.selectBinary", () => selectBinary()),
    vscode.commands.registerCommand("heddle.refresh", async () => {
      if (state) {
        await state.reloadHome();
        return;
      }
      await warnMissingBinary();
    }),
  );
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Heddle");
  context.subscriptions.push(output);

  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  status.text = "$(checklist) Heddle";
  status.tooltip = "Heddle";
  status.command = "heddle.openBoard";
  status.show();
  context.subscriptions.push(status);

  registerBaseCommands(output, context);

  const binary = resolveBinary(vscode.workspace.getConfiguration("heddle").get<string>("binary", ""));
  if (!binary) {
    updateStatus();
    void warnMissingBinary();
    return;
  }

  const cli = new Heddle(binary, output);
  state = new HeddleState(cli, context);
  context.subscriptions.push(state);
  state.onDidChange(updateStatus);
  updateStatus();

  void state.start().catch((error: unknown) => {
    output.appendLine(error instanceof Error ? error.message : String(error));
    updateStatus();
  });
}

export function deactivate(): void {
  state?.dispose();
  state = undefined;
  status = undefined;
}
