import * as vscode from "vscode";
import { C4iConnection, IBMI_DEBUG_ID, debugEngineStatus, debugSettings, getConnection } from "./c4i";
import { DEFAULT_RECENT_COUNT, RecentJob, addRecent, parseJobId } from "./jobs";
import { PasswordStore } from "./password";
import { PickedJob, pickJob } from "./picker";

const RECENT_KEY = "jobDebug.recent:";

export function activate(context: vscode.ExtensionContext) {
  const passwords = new PasswordStore(context);

  const recentKey = (connection: C4iConnection) => RECENT_KEY + connection.currentHost.toLowerCase();
  const recentCount = () => {
    const n = Math.floor(vscode.workspace.getConfiguration("jobDebug").get<number>("recentCount", DEFAULT_RECENT_COUNT));
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), 50) : DEFAULT_RECENT_COUNT;
  };
  const getRecent = (connection: C4iConnection) =>
    context.globalState.get<RecentJob[]>(recentKey(connection), []).slice(0, recentCount());

  context.subscriptions.push(
    vscode.commands.registerCommand("jobDebug.attach", async () => {
      const connection = await requireConnection();
      if (!connection) return;
      if (!(await requireDebugExtension())) return;

      const picked = await pickJob(connection, getRecent(connection));
      if (!picked) return;

      if (!(await checkDebugEngine(connection))) return;

      const ok = await attach(connection, picked, passwords);
      if (ok) {
        const job = "job" in picked ? picked.job : jobFromId(picked.jobId);
        if (job) await context.globalState.update(recentKey(connection), addRecent(getRecent(connection), job, recentCount()));
      }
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
      await context.globalState.update(recentKey(connection), undefined);
      vscode.window.showInformationMessage(`Job Debug: recently debugged jobs on ${connection.currentHost} cleared.`);
    }),
  );
}

export function deactivate() {}

function jobFromId(jobId: string): RecentJob | undefined {
  const id = parseJobId(jobId);
  if (!id) return undefined;
  const [, user, name] = id.split("/");
  return { name, user };
}

async function requireConnection(): Promise<C4iConnection | undefined> {
  const connection = await getConnection();
  if (!connection) {
    vscode.window.showErrorMessage("Job Debug: connect to an IBM i with Code for IBM i first.");
  }
  return connection;
}

async function requireDebugExtension(): Promise<boolean> {
  if (vscode.extensions.getExtension(IBMI_DEBUG_ID)) return true;
  const open = await vscode.window.showErrorMessage(
    "Job Debug needs the IBM i Debug extension (IBM.ibmidebug).", "Show Extension");
  if (open) await vscode.commands.executeCommand("extension.open", IBMI_DEBUG_ID);
  return false;
}

async function checkDebugEngine(connection: C4iConnection): Promise<boolean> {
  const status = await debugEngineStatus(connection);
  if (!status || (status.server && status.service)) return true;
  const missing = [!status.server && "Debug Server", !status.service && "Debug Service"].filter(Boolean).join(" and ");
  const choice = await vscode.window.showWarningMessage(
    `The IBM i ${missing} ${missing.includes(" and ") ? "are" : "is"} not running on ${connection.currentHost}. ` +
    `Start ${missing.includes(" and ") ? "them" : "it"} in the IBM i Debugger section of the Code for IBM i view.`,
    "Attach Anyway");
  return choice === "Attach Anyway";
}

async function attach(connection: C4iConnection, picked: PickedJob, passwords: PasswordStore): Promise<boolean> {
  const host = connection.currentHost;
  const user = connection.currentUser.toUpperCase();
  const jobId = "job" in picked ? picked.job.jobId : picked.jobId;
  const title = "job" in picked ? `${picked.job.name} (${picked.job.user}) ${picked.job.number}` : jobId;
  const settings = debugSettings(connection);

  let password = await passwords.get(host, user) ?? await passwords.ask(host, user);
  for (let attempt = 0; password; attempt++) {
    const config: vscode.DebugConfiguration = {
      type: "IBMiDebug",
      request: "attach",
      name: `IBM i job ${title}`,
      user,
      password,
      host,
      port: settings.port,
      secure: true,
      ignoreCertificateErrors: settings.ignoreCertificateErrors,
      jobId,
      trace: settings.trace,
    };
    if (await vscode.debug.startDebugging(undefined, config)) return true;
    if (attempt > 0) return false;

    // The debugger shows its own error; a wrong saved password is the case we can fix here.
    const choice = await vscode.window.showWarningMessage(
      `Job Debug: the debug session for ${jobId} did not start.`, "Enter Password Again");
    if (choice !== "Enter Password Again") return false;
    await passwords.forget(host, user);
    password = await passwords.ask(host, user, true);
  }
  return false;
}
