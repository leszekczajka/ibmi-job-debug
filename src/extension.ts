import * as vscode from "vscode";
import { registerJobBrowser } from "./browser";
import { registerJobLog } from "./joblogView";
import { parseJobId } from "./jobs";
import { C4iConnection, getConnection, onConnectionChange } from "./c4i";
import { JobDebugger } from "./debugger";
import { PasswordStore } from "./password";
import { pickJob } from "./picker";
import { DebugSessions } from "./sessions";

export function activate(context: vscode.ExtensionContext) {
  const passwords = new PasswordStore(context);
  const sessions = new DebugSessions();
  context.subscriptions.push(sessions);
  const jobDebugger = new JobDebugger(context, passwords, sessions);
  const showJobLog = registerJobLog(context);
  const browser = registerJobBrowser(context, jobDebugger, showJobLog);
  void onConnectionChange(context, () => browser.refresh());

  context.subscriptions.push(
    vscode.commands.registerCommand("jobDebug.attach", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      const picked = await pickJob(connection, jobDebugger.getRecent(connection), sessions);
      if (!picked) return;
      await jobDebugger.attach(connection, "job" in picked ? picked.job : picked.jobId);
    }),

    vscode.commands.registerCommand("jobDebug.showJobLog", async () => {
      if (!(await requireConnection())) return;
      const typed = await vscode.window.showInputBox({
        title: "Show Job Log",
        prompt: "Job ID (number/user/name)",
        placeHolder: "e.g. 282168/BATCHUSR/MYJOB",
        validateInput: v => (parseJobId(v) ? undefined : "Type the job ID as number/user/name"),
      });
      const jobId = typed && parseJobId(typed);
      if (jobId) await showJobLog(jobId);
    }),

    vscode.commands.registerCommand("jobDebug.forgetPassword", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      await passwords.forget(connection.currentHost, connection.currentUser);
      vscode.window.showInformationMessage(`Job Debug: password of ${connection.currentUser.toUpperCase()} on ${connection.currentHost} forgotten.`);
    }),

    vscode.commands.registerCommand("jobDebug.clearRecent", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      await jobDebugger.clearRecent(connection);
      vscode.window.showInformationMessage(`Job Debug: recently debugged jobs on ${connection.currentHost} cleared.`);
    }),
  );
}

export function deactivate() {}

async function requireConnection(): Promise<C4iConnection | undefined> {
  const connection = await getConnection();
  if (!connection) {
    vscode.window.showErrorMessage("Job Debug: connect to an IBM i with Code for IBM i first.");
  }
  return connection;
}
