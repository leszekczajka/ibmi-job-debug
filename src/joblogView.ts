import * as vscode from "vscode";
import { getConnection } from "./c4i";
import { buildJobLogQuery, formatJobLog, rowToJobLogMessage } from "./joblog";
import { parseJobId } from "./jobs";
import { buildStackQuery, formatStack, rowToStackEntry } from "./stack";

export const JOBLOG_SCHEME = "jobdebug-joblog";

type Kind = "joblog" | "callstack";

/**
 * Read-only documents about a job: its log (.joblog) and its call stack (.callstack), one per job and kind;
 * refreshed with the editor's Refresh button.
 */
export class JobTextProvider implements vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  static uriFor(jobId: string, kind: Kind): vscode.Uri {
    // number-user-name.joblog: a readable tab title; the job ID itself travels in the query.
    const name = jobId.replace(/\//g, "-");
    return vscode.Uri.from({ scheme: JOBLOG_SCHEME, path: `/${name}.${kind}`, query: `job=${encodeURIComponent(jobId)}` });
  }

  refresh(uri: vscode.Uri) {
    this.changed.fire(uri);
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const jobId = parseJobId(new URLSearchParams(uri.query).get("job") ?? "");
    if (!jobId) return "Not a job ID.\n";
    const connection = await getConnection();
    if (!connection) return "Connect to an IBM i with Code for IBM i first.\n";
    const settings = vscode.workspace.getConfiguration("jobDebug");
    const readAt = new Date().toLocaleString();

    if (uri.path.endsWith(".callstack")) {
      const query = buildStackQuery(jobId, true);
      try {
        const entries = (await connection.runSQL(query.sql, { bindings: query.bindings })).map(rowToStackEntry);
        if (!entries.length) {
          return `Call stack  ${jobId}\n\nNo call stack could be read. The job may have ended, or you may not have authority to it (*JOBCTL, or the same user).\n`;
        }
        return formatStack(jobId, entries, readAt, settings.get<boolean>("callStackSystemEntries", false));
      } catch (e) {
        return `Call stack  ${jobId}\n\nThe call stack could not be read:\n${e instanceof Error ? e.message : String(e)}\n`;
      }
    }

    const limit = Math.max(1, Math.min(5000, settings.get<number>("jobLogMessages", 500)));
    const query = buildJobLogQuery(jobId, limit + 1);
    try {
      const rows = (await connection.runSQL(query.sql, { bindings: query.bindings })).map(rowToJobLogMessage);
      const limited = rows.length > limit;
      if (!rows.length) {
        return `Job log  ${jobId}\n\nNo messages could be read. The job may have ended, or you may not have authority to its log (*JOBCTL, or the same user).\n`;
      }
      return formatJobLog(jobId, limited ? rows.slice(0, limit) : rows, readAt, limited);
    } catch (e) {
      return `Job log  ${jobId}\n\nThe job log could not be read:\n${e instanceof Error ? e.message : String(e)}\n`;
    }
  }
}

export interface JobTextViews {
  showJobLog(jobId: string): Promise<void>;
  showCallStack(jobId: string): Promise<void>;
}

export function registerJobLog(context: vscode.ExtensionContext): JobTextViews {
  const provider = new JobTextProvider();

  const show = async (jobId: string, kind: Kind) => {
    const uri = JobTextProvider.uriFor(jobId, kind);
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (open) provider.refresh(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== "log") await vscode.languages.setTextDocumentLanguage(document, "log");
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    // The job log's newest messages are at its end, as in DSPJOBLOG; the call stack starts with the newest call.
    const at = kind === "joblog" ? new vscode.Position(document.lineCount - 1, 0) : new vscode.Position(0, 0);
    editor.selection = new vscode.Selection(at, at);
    editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  };

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(JOBLOG_SCHEME, provider),
    vscode.commands.registerCommand("jobDebug.refreshJobLog", (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (target?.scheme === JOBLOG_SCHEME) provider.refresh(target);
    }),
  );

  return {
    showJobLog: jobId => show(jobId, "joblog"),
    showCallStack: jobId => show(jobId, "callstack"),
  };
}
