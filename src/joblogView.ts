import * as vscode from "vscode";
import { getConnection } from "./c4i";
import { buildJobLogQuery, formatJobLog, rowToJobLogMessage } from "./joblog";
import { parseJobId } from "./jobs";
import { buildStackQuery, formatStack, rowToStackEntry } from "./stack";
import {
  SpooledFile, buildSpoolDataQuery, buildSpoolListQueries, describeSpool, formatSpool, newestSpoolsFirst, rowToSpooledFile,
} from "./spool";

export const JOBLOG_SCHEME = "jobdebug-joblog";

const SPOOL_LANGUAGE = "ibmi-spool";

type Kind = "joblog" | "callstack" | "splf";

/**
 * Read-only documents about a job: its log (.joblog) and its call stack (.callstack), one per job and kind;
 * refreshed with the editor's Refresh button.
 */
export class JobTextProvider implements vscode.TextDocumentContentProvider {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  static uriFor(jobId: string, kind: Kind, spool?: { name: string; number: string }): vscode.Uri {
    // number-user-name.joblog: a readable tab title; the job ID itself travels in the query.
    const job = jobId.replace(/\//g, "-");
    const params = new URLSearchParams({ job: jobId });
    if (spool) {
      params.set("file", spool.name);
      params.set("number", spool.number);
    }
    const name = spool ? `${job}-${spool.name}-${spool.number}` : job;
    return vscode.Uri.from({ scheme: JOBLOG_SCHEME, path: `/${name}.${kind}`, query: params.toString() });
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

    if (uri.path.endsWith(".splf")) {
      const params = new URLSearchParams(uri.query);
      const file = params.get("file") ?? "";
      const number = params.get("number") ?? "";
      const limit = Math.max(1, Math.min(200000, settings.get<number>("spoolLines", 10000)));
      const query = buildSpoolDataQuery(jobId, file, number, limit + 1);
      try {
        const lines = (await connection.runSQL(query.sql, { bindings: query.bindings }))
          .map(r => (r.SPOOLED_DATA === null || r.SPOOLED_DATA === undefined ? "" : String(r.SPOOLED_DATA)));
        const limited = lines.length > limit;
        return formatSpool(limited ? lines.slice(0, limit) : lines, limited);
      } catch (e) {
        return `Spooled file  ${file} #${number}  of job ${jobId}\n\nThe spooled file could not be read (only text spooled files, such as *SCS, can be shown):\n${e instanceof Error ? e.message : String(e)}\n`;
      }
    }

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
  /** Lists the job's spooled files (also of a job that has ended) and opens the one picked. */
  showSpooledFiles(jobId: string): Promise<void>;
  /** The job log of a job that has ended: its QPJOBLOG spooled file, or the job log if it is still pending. */
  showEndedJobLog(jobId: string): Promise<void>;
}

async function listSpooledFiles(jobId: string): Promise<SpooledFile[] | string> {
  const connection = await getConnection();
  if (!connection) return "Connect to an IBM i with Code for IBM i first.";
  let error = "";
  for (const q of buildSpoolListQueries(jobId)) {
    try {
      return newestSpoolsFirst((await connection.runSQL(q.sql, { bindings: q.bindings })).map(rowToSpooledFile));
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }
  return error;
}

export function registerJobLog(context: vscode.ExtensionContext): JobTextViews {
  const provider = new JobTextProvider();

  const show = async (jobId: string, kind: Kind, spool?: { name: string; number: string }) => {
    const uri = JobTextProvider.uriFor(jobId, kind, spool);
    const open = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
    if (open) provider.refresh(uri);
    const document = await vscode.workspace.openTextDocument(uri);
    // Spooled files get their own language, whose defaults turn off the indent guides that the spool's blanks would draw.
    const language = kind === "splf" ? SPOOL_LANGUAGE : "log";
    if (document.languageId !== language) await vscode.languages.setTextDocumentLanguage(document, language);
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

  const showSpooledFiles = async (jobId: string) => {
    type Item = vscode.QuickPickItem & { file?: SpooledFile };
    const qp = vscode.window.createQuickPick<Item>();
    qp.title = `Spooled files of job ${jobId}`;
    qp.placeholder = "Pick a spooled file to open";
    qp.matchOnDescription = true;
    qp.matchOnDetail = true;
    qp.busy = true;
    const picked = new Promise<SpooledFile | undefined>(resolve => {
      qp.onDidAccept(() => resolve(qp.selectedItems[0]?.file));
      qp.onDidHide(() => resolve(undefined));
    });
    qp.show();
    const files = await listSpooledFiles(jobId);
    qp.busy = false;
    if (typeof files === "string") {
      qp.items = [{ label: "The spooled files could not be listed", detail: files, iconPath: new vscode.ThemeIcon("error") }];
    } else if (!files.length) {
      qp.items = [{ label: "The job has no spooled files", iconPath: new vscode.ThemeIcon("info") }];
    } else {
      qp.items = files.map(file => ({ ...describeSpool(file), iconPath: new vscode.ThemeIcon("file-text"), file }));
    }
    const file = await picked;
    qp.dispose();
    if (file) await show(jobId, "splf", { name: file.name, number: file.number });
  };

  const showEndedJobLog = async (jobId: string) => {
    const files = await listSpooledFiles(jobId);
    const log = Array.isArray(files) ? files.find(f => f.name.toUpperCase() === "QPJOBLOG") : undefined;
    if (log) await show(jobId, "splf", { name: log.name, number: log.number });
    else await show(jobId, "joblog"); // Not written yet (job log pending), so it is still readable as messages.
  };

  return {
    showEndedJobLog,
    showJobLog: jobId => show(jobId, "joblog"),
    showCallStack: jobId => show(jobId, "callstack"),
    showSpooledFiles,
  };
}
