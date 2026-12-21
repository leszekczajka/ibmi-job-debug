import * as vscode from "vscode";

/**
 * The IBM i debug sessions attached to a job in this VS Code window, by job ID: the ones Job Debug starts
 * and any other "IBMiDebug" attach (for example from launch.json).
 */
export class DebugSessions implements vscode.Disposable {
  private readonly sessions = new Map<string, vscode.DebugSession>();
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.subscriptions = [
      vscode.debug.onDidStartDebugSession(session => {
        const jobId = jobIdOf(session);
        if (!jobId) return;
        this.sessions.set(jobId, session);
        this.changed.fire();
      }),
      vscode.debug.onDidTerminateDebugSession(session => {
        const jobId = jobIdOf(session);
        if (!jobId || this.sessions.get(jobId) !== session) return;
        this.sessions.delete(jobId);
        this.changed.fire();
      }),
    ];
  }

  get(jobId: string): vscode.DebugSession | undefined {
    return this.sessions.get(jobId.toUpperCase());
  }

  dispose() {
    this.subscriptions.forEach(s => s.dispose());
    this.changed.dispose();
  }
}

function jobIdOf(session: vscode.DebugSession): string | undefined {
  const config = session.configuration;
  if (session.type !== "IBMiDebug" || config.request !== "attach" || typeof config.jobId !== "string") return undefined;
  return config.jobId.toUpperCase();
}
