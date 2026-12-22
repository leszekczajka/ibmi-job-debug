import * as vscode from "vscode";
import { getConnection } from "./c4i";
import { buildJobLogQuery, formatJobLog, rowToJobLogMessage } from "./joblog";
import { parseJobId } from "./jobs";

export const JOBLOG_SCHEME = "jobdebug-joblog";

/** Read-only documents with a job's log, one per job; refreshed with the editor's Refresh button. */
export class JobLogProvider implements vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  static uriFor(jobId: string): vscode.Uri {
    // number-user-name.joblog: a readable tab title; the job ID itself travels in the query.
    const name = jobId.replace(/\//g, "-");
    return vscode.Uri.from({ scheme: JOBLOG_SCHEME, path: `/${name}.joblog`, query: `job=${encodeURIComponent(jobId)}` });
  }

  refresh(uri: vscode.Uri) {
    this.changed.fire(uri);
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const jobId = parseJobId(new URLSearchParams(uri.query).get("job") ?? "");
    if (!jobId) return "Not a job ID.\n";
    const connection = await getConnection();
    if (!connection) return "Connect to an IBM i with Code for IBM i first.\n";

    const limit = Math.max(1, Math.min(5000,
      vscode.workspace.getConfiguration("jobDebug").get<number>("jobLogMessages", 500)));
    const query = buildJobLogQuery(jobId, limit + 1);
    try {
      const rows = (await connection.runSQL(query.sql, { bindings: query.bindings })).map(rowToJobLogMessage);
      const limited = rows.length > limit;
      const readAt = new Date().toLocaleString();
      if (!rows.length) {
        return `Job log  ${jobId}\n\nNo messages could be read. The job may have ended, or you may not have authority to its log (*JOBCTL, or the same user).\n`;
      }
      return formatJobLog(jobId, limited ? rows.slice(0, limit) : rows, readAt, limited);
    } catch (e) {
      return `Job log  ${jobId}\n\nThe job log could not be read:\n${e instanceof Error ? e.message : String(e)}\n`;
    }
  }
}

export function registerJobLog(context: vscode.ExtensionContext) {
  const provider = new JobLogProvider();

  const show = async (jobId: string) => {
    const uri = JobLogProvider.uriFor(jobId);
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (open) provider.refresh(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.languageId !== "log") await vscode.languages.setTextDocumentLanguage(document, "log");
    const editor = await vscode.window.showTextDocument(document, { preview: false });
    // Newest messages are at the end, as in DSPJOBLOG.
    const end = new vscode.Position(document.lineCount - 1, 0);
    editor.selection = new vscode.Selection(end, end);
    editor.revealRange(new vscode.Range(end, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  };

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(JOBLOG_SCHEME, provider),
    vscode.commands.registerCommand("jobDebug.refreshJobLog", (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (target?.scheme === JOBLOG_SCHEME) provider.refresh(target);
    }),
  );

  return show;
}
