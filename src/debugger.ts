import * as vscode from "vscode";
import { C4iConnection, IBMI_DEBUG_ID, debugEngineStatus, debugSettings } from "./c4i";
import { ActiveJob, DEFAULT_RECENT_COUNT, RecentJob, addRecent, parseJobId } from "./jobs";
import { PasswordStore } from "./password";

const RECENT_KEY = "jobDebug.recent:";

/** Attaches the IBM i debugger to jobs and remembers the recently debugged ones. */
export class JobDebugger {
  constructor(private readonly context: vscode.ExtensionContext, private readonly passwords: PasswordStore) {}

  private recentKey(connection: C4iConnection) {
    return RECENT_KEY + connection.currentHost.toLowerCase();
  }

  recentCount(): number {
    const n = Math.floor(vscode.workspace.getConfiguration("jobDebug").get<number>("recentCount", DEFAULT_RECENT_COUNT));
    return Number.isFinite(n) ? Math.min(Math.max(n, 0), 50) : DEFAULT_RECENT_COUNT;
  }

  getRecent(connection: C4iConnection): RecentJob[] {
    return this.context.globalState.get<RecentJob[]>(this.recentKey(connection), []).slice(0, this.recentCount());
  }

  async clearRecent(connection: C4iConnection) {
    await this.context.globalState.update(this.recentKey(connection), undefined);
  }

  /** Attaches to a listed job or to a typed job ID. Returns whether the debug session started. */
  async attach(connection: C4iConnection, target: ActiveJob | string): Promise<boolean> {
    if (!(await requireDebugExtension())) return false;
    if (!(await checkDebugEngine(connection))) return false;

    const jobId = typeof target === "string" ? target : target.jobId;
    const title = typeof target === "string" ? jobId : `${target.name} (${target.user}) ${target.number}`;
    const ok = await this.startSession(connection, jobId, title);
    if (ok) {
      const recent = typeof target === "string" ? jobFromId(target) : target;
      if (recent) {
        await this.context.globalState.update(
          this.recentKey(connection), addRecent(this.getRecent(connection), recent, this.recentCount()));
      }
    }
    return ok;
  }

  private async startSession(connection: C4iConnection, jobId: string, title: string): Promise<boolean> {
    const host = connection.currentHost;
    const user = connection.currentUser.toUpperCase();
    const settings = debugSettings(connection);

    let password = await this.passwords.get(host, user) ?? await this.passwords.ask(host, user);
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
      await this.passwords.forget(host, user);
      password = await this.passwords.ask(host, user, true);
    }
    return false;
  }
}

function jobFromId(jobId: string): RecentJob | undefined {
  const id = parseJobId(jobId);
  if (!id) return undefined;
  const [, user, name] = id.split("/");
  return { name, user };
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
  const both = !status.server && !status.service;
  const missing = both ? "Debug Server and Debug Service" : !status.server ? "Debug Server" : "Debug Service";
  const choice = await vscode.window.showWarningMessage(
    `The IBM i ${missing} ${both ? "are" : "is"} not running on ${connection.currentHost}. ` +
    `Start ${both ? "them" : "it"} in the IBM i Debugger section of the Run and Debug view.`,
    "Attach Anyway");
  return choice === "Attach Anyway";
}
