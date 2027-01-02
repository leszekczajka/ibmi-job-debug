import * as vscode from "vscode";
import { C4iConnection, IBMI_DEBUG_ID, debugEngineStatus, debugSettings, runCL } from "./c4i";
import { ActiveJob, DEFAULT_RECENT_COUNT, RecentJob, addRecent, buildJobControlCommand, parseJobId } from "./jobs";
import { PasswordStore } from "./password";
import { probeTunnel, tunnelPort } from "./tunnel";
import { DebugSessions } from "./sessions";

const RECENT_KEY = "jobDebug.recent:";

/** Attaches the IBM i debugger to jobs and remembers the recently debugged ones. */
export class JobDebugger {
  /** Jobs whose attach has been asked for and has not finished yet (a held job's waits for its release). */
  private readonly attaching = new Set<string>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly passwords: PasswordStore,
    readonly sessions: DebugSessions,
  ) {}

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
    const targetId = typeof target === "string" ? target : target.jobId;
    const held = typeof target !== "string" && target.status === "HLD";
    if (this.attaching.has(targetId.toUpperCase())) {
      // A second attach to the same job breaks the first session.
      vscode.window.showInformationMessage(`Job Debug: the debugger is still attaching to ${targetId}.`);
      return false;
    }
    if (this.sessions.get(targetId)) {
      // A second attach to the same job breaks the first session.
      vscode.window.showInformationMessage(`Job Debug: ${targetId} is already being debugged in this window.`);
      await vscode.commands.executeCommand("workbench.view.debug");
      return false;
    }
    if (!(await requireDebugExtension())) return false;
    const engine = await checkDebugEngine(connection);
    if (engine === "cancel") return false;
    const notRunning = engine === "running" ? undefined : engine.missing;

    const jobId = typeof target === "string" ? target : target.jobId;
    const title = typeof target === "string" ? jobId : `${target.name} (${target.user}) ${target.number}`;
    if (held) {
      // IBM i does not allow debugging a held job: the attach would wait without end.
      const go = await vscode.window.showWarningMessage(
        `Job ${jobId} is held.`,
        {
          modal: true,
          detail: "The debugger cannot attach to a held job. Release and Attach releases it and attaches right away: " +
            "attaching stops the job where it is. In the moment between the two, the job runs on.",
        },
        "Release and Attach");
      if (go !== "Release and Attach") return false;
      try {
        await runCL(connection, buildJobControlCommand("RLSJOB", jobId));
      } catch (e) {
        vscode.window.showErrorMessage(`Job Debug: RLSJOB failed, so the debugger was not attached. ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
      void vscode.commands.executeCommand("jobDebug.browser.refresh");
    }

    this.attaching.add(jobId.toUpperCase());
    let ok: boolean;
    try {
      ok = await this.startSession(connection, jobId, title, notRunning);
    } finally {
      this.attaching.delete(jobId.toUpperCase());
    }
    if (ok) {
      const recent = typeof target === "string" ? jobFromId(target) : target;
      if (recent) {
        await this.context.globalState.update(
          this.recentKey(connection), addRecent(this.getRecent(connection), recent, this.recentCount()));
      }
    }
    return ok;
  }

  /**
   * @param notRunning what was found not running ("Debug Service", ...) when the user chose to attach anyway:
   * a failure is then not offered as a password problem.
   */
  private async startSession(connection: C4iConnection, jobId: string, title: string, notRunning?: string): Promise<boolean> {
    const host = connection.currentHost;
    const user = connection.currentUser.toUpperCase();
    const settings = debugSettings(connection);

    // Through SSH: the session goes to a local port that the Code for IBM i SSH connection forwards to
    // the Debug Service. The certificate names the system, not 127.0.0.1, so it cannot be checked by name;
    // SSH has already checked the server by its host key.
    let target = { host, port: settings.port, ignoreCertificateErrors: settings.ignoreCertificateErrors };
    if (vscode.workspace.getConfiguration("jobDebug").get<boolean>("sshTunnel", false)) {
      try {
        await probeTunnel(connection);
        target = { host: "127.0.0.1", port: await tunnelPort(connection, settings.port), ignoreCertificateErrors: true };
      } catch (e) {
        vscode.window.showErrorMessage(`Job Debug: no SSH tunnel to the Debug Service (port ${settings.port}): ${e instanceof Error ? e.message : String(e)}`,
          { modal: true, detail: "Turn off the setting jobDebug.sshTunnel to connect to the port directly." });
        return false;
      }
    }

    // The Code for IBM i connection password first; our own stored copy only when that is not given.
    const connectionPassword = await this.passwords.fromConnection(host, user);
    let password = connectionPassword ?? await this.passwords.get(host, user) ?? await this.passwords.ask(host, user);
    for (let attempt = 0; password; attempt++) {
      const config: vscode.DebugConfiguration = {
        type: "IBMiDebug",
        request: "attach",
        name: `IBM i job ${title}`,
        user,
        password,
        host: target.host,
        port: target.port,
        secure: true,
        ignoreCertificateErrors: target.ignoreCertificateErrors,
        jobId,
        trace: settings.trace,
      };
      // Attaching builds nothing, so open editors are not saved first (VS Code's debug.saveBeforeStart would
      // otherwise ask where to save an untitled one).
      if (await vscode.debug.startDebugging(undefined, config, { suppressSaveBeforeStart: true })) return true;
      if (attempt > 0) return false;

      // The debugger shows its own error. When the debug engine is not running, the password is not the cause.
      if (notRunning) {
        vscode.window.showWarningMessage(
          `Job Debug: the debug session for ${jobId} did not start: the IBM i ${notRunning} ${notRunning.includes(" and ") ? "are" : "is"} not running on ${host}.`);
        return false;
      }
      // The connection password is the one Code for IBM i signs on with: not the cause.
      if (password === connectionPassword) return false;
      // Otherwise a wrong saved password is the case we can fix here.
      const choice = await vscode.window.showWarningMessage(
        `Job Debug: the debug session for ${jobId} did not start. If the debugger reported a sign-on error, enter the password again.`,
        "Enter Password Again");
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

/** "running" (or could not be checked), what is missing when the user attaches anyway, or "cancel". */
async function checkDebugEngine(connection: C4iConnection): Promise<"running" | "cancel" | { missing: string }> {
  const status = await debugEngineStatus(connection);
  if (!status || (status.server && status.service)) return "running";
  const both = !status.server && !status.service;
  const missing = both ? "Debug Server and Debug Service" : !status.server ? "Debug Server" : "Debug Service";
  const choice = await vscode.window.showWarningMessage(
    `The IBM i ${missing} ${both ? "are" : "is"} not running on ${connection.currentHost}. ` +
    `Start ${both ? "them" : "it"} in the IBM i Debugger section of the Run and Debug view. ` +
    `Attach anyway only if that section shows ${both ? "them" : "it"} as running.`,
    "Attach Anyway");
  return choice === "Attach Anyway" ? { missing } : "cancel";
}
