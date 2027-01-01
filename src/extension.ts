import * as vscode from "vscode";
import { registerJobBrowser } from "./browser";
import { JOBLOG_SCHEME, registerJobLog } from "./joblogView";
import { parseJobId } from "./jobs";
import { C4iConnection, getConnection, onConnectionChange } from "./c4i";
import { closeTunnel } from "./tunnel";
import { JobDebugger } from "./debugger";
import { PasswordStore } from "./password";
import { pickJob } from "./picker";
import { DebugSessions } from "./sessions";

export function activate(context: vscode.ExtensionContext) {
  const passwords = new PasswordStore(context);
  const sessions = new DebugSessions();
  context.subscriptions.push(sessions);
  const jobDebugger = new JobDebugger(context, passwords, sessions);
  const views = registerJobLog(context);
  const browser = registerJobBrowser(context, jobDebugger, views);
  void onConnectionChange(context, () => {
    closeTunnel(); // A tunnel belongs to one SSH connection.
    browser.refresh();
  });
  context.subscriptions.push({ dispose: closeTunnel });

  context.subscriptions.push(
    vscode.commands.registerCommand("jobDebug.attach", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      const picked = await pickJob(connection, jobDebugger.getRecent(connection), sessions);
      if (!picked) return;
      await jobDebugger.attach(connection, "job" in picked ? picked.job : picked.jobId);
    }),

    // The bug button of a job log or call stack tab: attach to the job that tab shows.
    vscode.commands.registerCommand("jobDebug.debugShownJob", async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      const jobId = target?.scheme === JOBLOG_SCHEME ? parseJobId(new URLSearchParams(target.query).get("job") ?? "") : undefined;
      if (!jobId) return;
      const connection = await requireConnection();
      if (connection) await jobDebugger.attach(connection, jobId);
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
      if (jobId) await views.showJobLog(jobId);
    }),

    vscode.commands.registerCommand("jobDebug.showSpooledFiles", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      const typed = await vscode.window.showInputBox({
        title: "Show Spooled Files",
        prompt: "Job ID (number/user/name), also of a job that has ended",
        placeHolder: "e.g. 282168/BATCHUSR/MYJOB",
        validateInput: v => (parseJobId(v) ? undefined : "Type the job ID as number/user/name"),
      });
      const jobId = typed && parseJobId(typed);
      if (jobId) await views.showSpooledFiles(jobId);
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
