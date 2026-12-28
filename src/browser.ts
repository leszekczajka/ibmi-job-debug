import * as vscode from "vscode";
import { C4iConnection, getConnection, runCL } from "./c4i";
import { JobDebugger } from "./debugger";
import { fetchInquiry, inquirySummary } from "./inquiry";
import { DebugSessions } from "./sessions";
import { JobTextViews } from "./joblogView";
import { EndedJob, buildEndedQuery, endState, rowToEndedJob, shortTime, applyJobSettings } from "./ended";
import { buildStackQuery, currentPlace, describePlace, rowToStackEntry } from "./stack";
import {
  ActiveJob, DEFAULT_FILTERS, Inquiry, JobFilter,
  allowedReplies, buildEndJobCommand, buildFilterQuery, buildJobControlCommand, normalizeReply, buildReplyCommand, bySubsystem, criterionValues, formatMessageHelp, moveItem, rowToJob,
} from "./jobs";

export const VIEW_ID = "jobDebug.jobBrowser";
const FILTERS_KEY = "jobDebug.filters:";
const FILTER_MIME = "application/vnd.code.tree.jobdebug.jobbrowser.filter";
const MAX_INQUIRIES = 25;
const MAX_ENDED = 50;

interface FilterNode { kind: "filter"; index: number; filter: JobFilter }
interface SubsystemNode { kind: "subsystem"; filterIndex: number; name: string; jobs: ActiveJob[] }
interface JobNode { kind: "job"; filterIndex: number; job: ActiveJob }
interface MessageNode { kind: "message"; text: string; icon: string }
interface EndedGroupNode { kind: "endedGroup"; hours: number; user: string }
interface EndedJobNode { kind: "endedJob"; job: EndedJob }
type Node = FilterNode | SubsystemNode | JobNode | MessageNode | EndedGroupNode | EndedJobNode;
/** The nodes whose commands need only the job ID (job log, spooled files, copy). */
type AnyJobNode = JobNode | EndedJobNode;

interface FilterResult {
  jobs: ActiveJob[];
  inquiries: Map<string, Inquiry>;
  error?: string;
}

/** Job Browser: user-defined filters, the subsystems their jobs run in, and the jobs. */
export class JobBrowser implements vscode.TreeDataProvider<Node> {
  private readonly changed = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  /** Jobs per filter index, loaded when the filter is expanded; cleared on refresh. */
  private readonly results = new Map<number, Promise<FilterResult>>();
  /** Recently ended jobs, loaded when the group is expanded; cleared on refresh. */
  private ended?: Promise<EndedJob[] | string>;
  private endedGroup?: EndedGroupNode;

  constructor(private readonly context: vscode.ExtensionContext, private readonly sessions: DebugSessions) {}

  refresh() {
    this.results.clear();
    this.ended = undefined;
    this.changed.fire(undefined);
  }

  /** Redraws the tree from the loaded jobs, without querying the system again. */
  redraw() {
    this.changed.fire(undefined);
  }

  // ----- Filters -----

  private filtersKey(connection: C4iConnection) {
    return FILTERS_KEY + connection.currentHost.toLowerCase();
  }

  getFilters(connection: C4iConnection): JobFilter[] {
    return this.context.globalState.get<JobFilter[]>(this.filtersKey(connection)) ?? DEFAULT_FILTERS;
  }

  async setFilters(connection: C4iConnection, filters: JobFilter[]) {
    await this.context.globalState.update(this.filtersKey(connection), filters);
    this.refresh();
  }

  // ----- Tree -----

  async getChildren(node?: Node): Promise<Node[]> {
    const connection = await getConnection();
    if (!connection) return [];

    if (!node) {
      const nodes: Node[] = this.getFilters(connection).map((filter, index) => ({ kind: "filter", index, filter }));
      const hours = endedJobsHours();
      if (hours > 0) {
        this.endedGroup = { kind: "endedGroup", hours, user: endedJobsUser(connection) };
        nodes.push(this.endedGroup);
      }
      return nodes;
    }

    if (node.kind === "endedGroup") {
      if (!this.ended) {
        this.ended = this.queryEnded(connection, node.hours, node.user);
        // The group's description shows the number of jobs once they are loaded.
        void this.ended.then(() => this.changed.fire(this.endedGroup));
      }
      const jobs = await this.ended;
      if (typeof jobs === "string") return [{ kind: "message", text: jobs, icon: "error" }];
      if (!jobs.length) {
        const whose = node.user === "*ALL" ? "No jobs" : `None of your jobs (user ${node.user})`;
        return [{ kind: "message", text: `${whose} ended in the last ${node.hours} h`, icon: "info" }];
      }
      return jobs.map(job => ({ kind: "endedJob", job }));
    }

    if (node.kind === "filter") {
      const result = await this.load(connection, node);
      if (result.error) return [{ kind: "message", text: result.error, icon: "error" }];
      if (!result.jobs.length) return [{ kind: "message", text: "No jobs", icon: "info" }];
      return [...bySubsystem(result.jobs)].map(([name, jobs]) => ({ kind: "subsystem", filterIndex: node.index, name, jobs }));
    }

    if (node.kind === "subsystem") {
      return node.jobs.map(job => ({ kind: "job", filterIndex: node.filterIndex, job }));
    }
    return [];
  }

  private load(connection: C4iConnection, node: FilterNode): Promise<FilterResult> {
    let result = this.results.get(node.index);
    if (!result) {
      result = this.query(connection, node.filter);
      this.results.set(node.index, result);
    }
    return result;
  }

  private async query(connection: C4iConnection, filter: JobFilter): Promise<FilterResult> {
    const settings = vscode.workspace.getConfiguration("jobDebug");
    try {
      const q = buildFilterQuery(filter, {
        me: connection.currentUser,
        jobTypes: settings.get<string[]>("jobTypes", ["BCH", "BCI", "INT", "PJ"]),
        excludeNames: settings.get<string[]>("excludeJobNames", []),
      });
      const jobs = (await connection.runSQL(q.sql, { bindings: q.bindings })).map(rowToJob);
      const inquiries = new Map<string, Inquiry>();
      for (const job of jobs.filter(j => j.status === "MSGW").slice(0, MAX_INQUIRIES)) {
        const inquiry = await fetchInquiry(connection, job.jobId);
        if (inquiry) inquiries.set(job.jobId, inquiry);
      }
      return { jobs, inquiries };
    } catch (e) {
      return { jobs: [], inquiries: new Map(), error: e instanceof Error ? e.message : String(e) };
    }
  }

  private async queryEnded(connection: C4iConnection, hours: number, user: string): Promise<EndedJob[] | string> {
    const settings = vscode.workspace.getConfiguration("jobDebug");
    try {
      const q = buildEndedQuery({ user, hours, limit: MAX_ENDED });
      const jobs = (await connection.runSQL(q.sql, { bindings: q.bindings })).map(rowToEndedJob);
      return applyJobSettings(jobs,
        settings.get<string[]>("jobTypes", ["BCH", "BCI", "INT", "PJ"]),
        settings.get<string[]>("excludeJobNames", []));
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }

  /** The message a listed job waits on, if it was read when the filter was loaded. */
  async cachedInquiry(node: JobNode): Promise<Inquiry | undefined> {
    return (await this.results.get(node.filterIndex))?.inquiries.get(node.job.jobId);
  }

  /** Where each job's programs are now, read when its tooltip is first shown; kept for a short while. */
  private readonly places = new Map<string, { at: number; text: string }>();

  async resolveTreeItem(item: vscode.TreeItem, node: Node, token: vscode.CancellationToken): Promise<vscode.TreeItem> {
    // VS Code only lets resolveTreeItem fill a tooltip that getTreeItem left undefined, so the whole tooltip is built here.
    if (node.kind !== "job" || item.tooltip !== undefined) return item;
    item.tooltip = jobTooltip(node.job, await this.cachedInquiry(node));
    const cached = this.places.get(node.job.jobId);
    let text = cached && Date.now() - cached.at < 15_000 ? cached.text : undefined;
    if (text === undefined) {
      const connection = await getConnection();
      if (!connection || token.isCancellationRequested) return item;
      try {
        const q = buildStackQuery(node.job.jobId, false);
        const place = currentPlace((await connection.runSQL(q.sql, { bindings: q.bindings })).map(rowToStackEntry));
        text = place ? describePlace(place) : "";
      } catch {
        text = ""; // No authority to the job, or it has ended.
      }
      this.places.set(node.job.jobId, { at: Date.now(), text });
    }
    if (text && item.tooltip instanceof vscode.MarkdownString) {
      item.tooltip.appendMarkdown(`\n\n---\n\nNow in: `);
      item.tooltip.appendText(text);
    }
    return item;
  }

  async getTreeItem(node: Node): Promise<vscode.TreeItem> {
    switch (node.kind) {
      case "filter": {
        const item = new vscode.TreeItem(node.filter.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `filter:${node.index}:${node.filter.name}`;
        item.iconPath = new vscode.ThemeIcon(criterionValues(node.filter.status)?.includes("MSGW") ? "bell" : "filter");
        item.description = describeFilter(node.filter);
        item.contextValue = "filter";
        return item;
      }
      case "subsystem": {
        const waiting = node.jobs.filter(j => j.status === "MSGW").length;
        const item = new vscode.TreeItem(node.name || "(no subsystem)",
          waiting ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `sbs:${node.filterIndex}:${node.name}`;
        item.iconPath = new vscode.ThemeIcon("server-environment");
        item.description = `${node.jobs.length} ${node.jobs.length === 1 ? "job" : "jobs"}` + (waiting ? ` · ${waiting} MSGW` : "");
        item.contextValue = "subsystem";
        return item;
      }
      case "job": {
        const job = node.job;
        const inquiry = await this.cachedInquiry(node);
        const item = new vscode.TreeItem(job.name, vscode.TreeItemCollapsibleState.None);
        item.id = `job:${node.filterIndex}:${job.jobId}`;
        const debugging = !!this.sessions.get(job.jobId);
        item.description = `${job.user}  ${job.number}  ${job.status}` + (inquiry ? `  ${inquiry.id}` : "") + (debugging ? "  · debugging" : "");
        item.iconPath = debugging ? new vscode.ThemeIcon("debug", new vscode.ThemeColor("debugIcon.startForeground"))
          : job.status === "MSGW"
          ? new vscode.ThemeIcon("warning", new vscode.ThemeColor("list.warningForeground"))
          : job.status === "HLD" ? new vscode.ThemeIcon("debug-pause")
          : new vscode.ThemeIcon(job.type === "INT" ? "terminal" : "server-process");
        item.contextValue = (job.status === "MSGW" ? (inquiry?.source === "QSYSOPR" ? "job_msgw_reply" : "job_msgw")
          : job.status === "HLD" ? "job_held" : "job") + (debugging ? "_debugging" : "");
        return item;
      }
      case "endedGroup": {
        const item = new vscode.TreeItem("Recently ended", vscode.TreeItemCollapsibleState.Collapsed);
        item.id = "ended";
        item.iconPath = new vscode.ThemeIcon("history");
        const jobs = this.ended && await this.ended;
        const whose = node.user === "*ALL" ? "all users" : node.user;
        item.description = `${whose} · last ${node.hours} h` + (Array.isArray(jobs) ? ` · ${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}` : "");
        item.tooltip = new vscode.MarkdownString(
          (node.user === "*ALL" ? "Jobs of **all users**" : `Your jobs: job user **${node.user}**`) +
          ` that ended in the last ${node.hours} hours and left spooled files or a job log behind.\n\n` +
          "Settings: `jobDebug.showAllUsers` (all users' jobs), `jobDebug.endedJobsHours`, `jobDebug.jobTypes`, `jobDebug.excludeJobNames`.");
        item.contextValue = "endedGroup";
        return item;
      }
      case "endedJob": {
        const job = node.job;
        const state = endState(job);
        const item = new vscode.TreeItem(job.name, vscode.TreeItemCollapsibleState.None);
        item.id = `ended:${job.jobId}`;
        item.description = `${job.user}  ${job.number}  ${shortTime(job.ended, todayString())}` + (state === "error" ? "  ended in error" : "");
        item.iconPath = state === "error" ? new vscode.ThemeIcon("error", new vscode.ThemeColor("errorForeground"))
          : state === "normal" ? new vscode.ThemeIcon("pass", new vscode.ThemeColor("testing.iconPassed"))
          : new vscode.ThemeIcon("circle-outline");
        item.tooltip = endedTooltip(job);
        item.contextValue = "ended_job";
        return item;
      }
      case "message": {
        const item = new vscode.TreeItem(node.text, vscode.TreeItemCollapsibleState.None);
        item.iconPath = new vscode.ThemeIcon(node.icon);
        item.tooltip = node.text;
        return item;
      }
    }
  }
}

/** The filter a node belongs to (a filter, or the filter above a subsystem or job). */
function targetIndex(node: Node): number | undefined {
  switch (node.kind) {
    case "filter": return node.index;
    case "subsystem":
    case "job": return node.filterIndex;
    default: return undefined;
  }
}

function describeFilter(filter: JobFilter): string {
  const parts: string[] = [];
  if (criterionValues(filter.subsystem)) parts.push(`sbs ${filter.subsystem}`);
  if (criterionValues(filter.user)) parts.push(`user ${filter.user}`);
  if (criterionValues(filter.job)) parts.push(`job ${filter.job}`);
  if (criterionValues(filter.status)) parts.push(`status ${filter.status}`);
  return parts.join(" · ") || "all jobs";
}

function todayString(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Whose ended jobs are listed: the connected user's, or "*ALL" with jobDebug.showAllUsers. */
function endedJobsUser(connection: C4iConnection): string {
  return vscode.workspace.getConfiguration("jobDebug").get<boolean>("showAllUsers", false) ? "*ALL" : connection.currentUser.toUpperCase();
}

function endedJobsHours(): number {
  const hours = vscode.workspace.getConfiguration("jobDebug").get<number>("endedJobsHours", 24);
  return Math.max(0, Math.min(720, Math.floor(hours)));
}

function endedTooltip(job: EndedJob): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown(`**${job.jobId}**\n\n`);
  const state = endState(job);
  md.appendMarkdown(state === "error" ? "$(error) Ended in error" : state === "normal" ? "$(pass) Ended normally" : "$(circle-outline) Ended");
  md.appendMarkdown("\n\n");
  if (job.reason) { md.appendText(`End reason: ${job.reason}`); md.appendMarkdown("\n\n"); }
  md.appendText([`Type: ${job.type || "-"}`, job.subsystem && `Subsystem: ${job.subsystem}`].filter(Boolean).join(" · "));
  md.appendMarkdown("\n\n");
  if (job.entered) { md.appendText(`Entered: ${shortTime(job.entered)}`); md.appendMarkdown("\n\n"); }
  if (job.started) { md.appendText(`Started: ${shortTime(job.started)}`); md.appendMarkdown("\n\n"); }
  if (job.ended) md.appendText(`Ended: ${shortTime(job.ended)}`);
  return md;
}

function jobTooltip(job: ActiveJob, inquiry: Inquiry | undefined): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown(`**${job.jobId}**\n\n`);
  md.appendMarkdown(`Status: ${job.status} · Type: ${job.type} · Subsystem: ${job.subsystem || "-"}\n\n`);
  if (job.func) md.appendMarkdown(`Function: ${job.func}\n\n`);
  if (job.currentUser && job.currentUser !== job.user) md.appendMarkdown(`Current user: ${job.currentUser}\n\n`);
  if (inquiry) {
    md.appendMarkdown(`---\n\n$(warning) **${inquiry.id}** `);
    md.appendText(inquiry.text);
    if (inquiry.source === "JOBLOG") md.appendMarkdown(`\n\n_(from the job log)_`);
  }
  return md;
}

// ----- Commands -----

export function registerJobBrowser(
  context: vscode.ExtensionContext,
  jobDebugger: JobDebugger,
  views: JobTextViews,
) {
  const browser = new JobBrowser(context, jobDebugger.sessions);
  context.subscriptions.push(jobDebugger.sessions.onDidChange(() => browser.redraw()));
  context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
    if (["endedJobsHours", "showAllUsers", "jobTypes", "excludeJobNames"].some(k => e.affectsConfiguration(`jobDebug.${k}`))) browser.refresh();
  }));
  // Filters can be reordered by dragging one onto another (it goes before it) or onto empty space (it goes last).
  const dragAndDropController: vscode.TreeDragAndDropController<Node> = {
    dragMimeTypes: [FILTER_MIME],
    dropMimeTypes: [FILTER_MIME],
    handleDrag(source, data) {
      const filter = source.find((n): n is FilterNode => n.kind === "filter");
      if (filter) data.set(FILTER_MIME, new vscode.DataTransferItem(String(filter.index)));
    },
    async handleDrop(target, data) {
      const item = data.get(FILTER_MIME);
      if (!item) return;
      const from = Number(await item.asString());
      if (!Number.isInteger(from)) return;
      await withConnection(async connection => {
        const filters = browser.getFilters(connection);
        let to = target ? targetIndex(target) : filters.length - 1;
        if (to === undefined) return;
        if (target && from < to) to -= 1; // the dragged filter goes before the target
        if (to !== from) await browser.setFilters(connection, moveItem(filters, from, to));
      });
    },
  };
  const view = vscode.window.createTreeView(VIEW_ID, { treeDataProvider: browser, showCollapseAll: true, dragAndDropController });

  const move = (delta: number) => (node?: FilterNode) => withConnection(async connection => {
    if (node?.kind !== "filter") return;
    const filters = browser.getFilters(connection);
    const to = node.index + delta;
    if (to < 0 || to >= filters.length) return;
    await browser.setFilters(connection, moveItem(filters, node.index, to));
  });

  const withConnection = async (run: (connection: C4iConnection) => Promise<unknown>) => {
    const connection = await getConnection();
    if (!connection) {
      vscode.window.showErrorMessage("Job Debug: connect to an IBM i with Code for IBM i first.");
      return;
    }
    await run(connection);
  };

  context.subscriptions.push(
    view,
    vscode.commands.registerCommand("jobDebug.browser.refresh", () => browser.refresh()),

    vscode.commands.registerCommand("jobDebug.browser.addFilter", () => withConnection(async connection => {
      const filter = await editFilter();
      if (filter) await browser.setFilters(connection, [...browser.getFilters(connection), filter]);
    })),

    vscode.commands.registerCommand("jobDebug.browser.editFilter", (node?: FilterNode) => withConnection(async connection => {
      if (node?.kind !== "filter") return;
      const filter = await editFilter(node.filter);
      if (!filter) return;
      const filters = [...browser.getFilters(connection)];
      filters[node.index] = filter;
      await browser.setFilters(connection, filters);
    })),

    vscode.commands.registerCommand("jobDebug.browser.deleteFilter", (node?: FilterNode) => withConnection(async connection => {
      if (node?.kind !== "filter") return;
      const ok = await vscode.window.showWarningMessage(
        `Delete the filter "${node.filter.name}"?`, { modal: true }, "Delete");
      if (ok !== "Delete") return;
      await browser.setFilters(connection, browser.getFilters(connection).filter((_, i) => i !== node.index));
    })),

    vscode.commands.registerCommand("jobDebug.browser.moveFilterUp", move(-1)),
    vscode.commands.registerCommand("jobDebug.browser.moveFilterDown", move(1)),

    vscode.commands.registerCommand("jobDebug.browser.resetFilters", () => withConnection(async connection => {
      const ok = await vscode.window.showWarningMessage(
        "Replace all Job Browser filters with the default ones (MSGW, My jobs)?", { modal: true }, "Reset");
      if (ok === "Reset") await browser.setFilters(connection, DEFAULT_FILTERS);
    })),

    vscode.commands.registerCommand("jobDebug.browser.debug", (node?: JobNode) => withConnection(async connection => {
      if (node?.kind === "job") await jobDebugger.attach(connection, node.job);
    })),

    vscode.commands.registerCommand("jobDebug.browser.reply", (node?: JobNode) => withConnection(async connection => {
      if (node?.kind !== "job") return;
      if (await replyToJob(connection, node.job, views)) browser.refresh();
    })),

    vscode.commands.registerCommand("jobDebug.browser.stopDebugging", async (node?: JobNode) => {
      const session = node?.kind === "job" ? jobDebugger.sessions.get(node.job.jobId) : undefined;
      if (session) await vscode.debug.stopDebugging(session);
    }),

    vscode.commands.registerCommand("jobDebug.browser.showJobLog", async (node?: AnyJobNode) => {
      if (node?.kind === "job") await views.showJobLog(node.job.jobId);
      else if (node?.kind === "endedJob") await views.showEndedJobLog(node.job.jobId);
    }),

    vscode.commands.registerCommand("jobDebug.browser.showSpooledFiles", async (node?: AnyJobNode) => {
      if (node?.kind === "job" || node?.kind === "endedJob") await views.showSpooledFiles(node.job.jobId);
    }),

    vscode.commands.registerCommand("jobDebug.browser.showCallStack", async (node?: JobNode) => {
      if (node?.kind === "job") await views.showCallStack(node.job.jobId);
    }),

    vscode.commands.registerCommand("jobDebug.browser.hold", (node?: JobNode) => withConnection(async connection => {
      if (node?.kind === "job" && await controlJob(connection, node.job, "HLDJOB")) browser.refresh();
    })),

    vscode.commands.registerCommand("jobDebug.browser.release", (node?: JobNode) => withConnection(async connection => {
      if (node?.kind === "job" && await controlJob(connection, node.job, "RLSJOB")) browser.refresh();
    })),

    vscode.commands.registerCommand("jobDebug.browser.end", (node?: JobNode) => withConnection(async connection => {
      if (node?.kind === "job" && await endJob(connection, node.job, !!jobDebugger.sessions.get(node.job.jobId))) browser.refresh();
    })),

    vscode.commands.registerCommand("jobDebug.browser.copyJobId", async (node?: AnyJobNode) => {
      if (node?.kind === "job" || node?.kind === "endedJob") await vscode.env.clipboard.writeText(node.job.jobId);
    }),
  );

  return browser;
}

/** Asks for a filter's name and criteria, starting from an existing filter when editing one. */
async function editFilter(current?: JobFilter): Promise<JobFilter | undefined> {
  const title = current ? `Edit filter "${current.name}"` : "New Job Browser filter";
  const steps: { key: keyof JobFilter; prompt: string; placeholder: string }[] = [
    { key: "name", prompt: "Filter name", placeholder: "e.g. SFT batch jobs" },
    { key: "subsystem", prompt: "Subsystems (comma-separated, * as wildcard, empty = all)", placeholder: "e.g. SFTDEVM*, QBATCH" },
    { key: "user", prompt: "Job users (comma-separated, * as wildcard, *CURRENT = you, empty = all)", placeholder: "e.g. DV_*_SFT or *CURRENT" },
    { key: "job", prompt: "Job names (comma-separated, * as wildcard, empty = all)", placeholder: "e.g. OUT_*, PUB_STA" },
    { key: "status", prompt: "Job statuses (comma-separated, empty = all)", placeholder: "e.g. MSGW or MSGW, LCKW" },
  ];

  const filter: JobFilter = { name: "", ...current };
  for (const [i, step] of steps.entries()) {
    const value = await vscode.window.showInputBox({
      title: `${title} (${i + 1}/${steps.length})`,
      prompt: step.prompt,
      placeHolder: step.placeholder,
      value: filter[step.key] ?? "",
      ignoreFocusOut: true,
      validateInput: v => (step.key === "name" && !v.trim() ? "Give the filter a name" : undefined),
    });
    if (value === undefined) return undefined;
    const trimmed = value.trim();
    if (step.key === "name") filter.name = trimmed;
    else filter[step.key] = step.key === "user" ? trimmed : trimmed.toUpperCase();
  }
  return filter;
}

function replyPlaceholder(replies: string[]): string {
  if (!replies.length) return "Type the reply";
  if (replies.length === 1) return `Reply: ${replies[0]}`;
  return `Reply: ${replies.slice(0, -1).join(", ")} or ${replies[replies.length - 1]}`;
}

/** Shows the message a job waits on and sends the reply the user types. Returns whether a reply was sent. */
async function replyToJob(connection: C4iConnection, job: ActiveJob, views: JobTextViews): Promise<boolean> {
  // Read it again: the job may have been answered since the list was loaded.
  const inquiry = await fetchInquiry(connection, job.jobId);
  if (!inquiry) {
    vscode.window.showInformationMessage(`Job Debug: no message of ${job.jobId} could be found.`);
    return false;
  }
  if (inquiry.source !== "QSYSOPR") {
    vscode.window.showInformationMessage(
      `Job Debug: ${inquiry.id} of ${job.jobId} is not in QSYSOPR, so it cannot be answered from here. Answer it where it was sent.`,
      { modal: true, detail: inquiry.text });
    return false;
  }

  const open = await vscode.window.showWarningMessage(
    `${job.jobId} is waiting for a reply to ${inquirySummary(inquiry)}`,
    { modal: true, detail: inquiry.help ? formatMessageHelp(inquiry.help) : undefined },
    "Reply...");
  if (open !== "Reply...") return false;

  const allowed = allowedReplies(inquiry.text);
  const typed = await vscode.window.showInputBox({
    title: `Reply to ${inquiry.id} (${job.jobId})`,
    prompt: inquiry.text,
    placeHolder: replyPlaceholder(allowed),
    ignoreFocusOut: true,
    validateInput: v => (!v.trim() ? "Type a reply" : v.length > 132 ? "At most 132 characters" : undefined),
  });
  if (!typed?.trim()) return false;
  const reply = normalizeReply(typed, allowed);

  const confirm = await vscode.window.showWarningMessage(
    `Send the reply "${reply}" to ${inquiry.id} of job ${job.jobId}?`, { modal: true }, "Send Reply");
  if (confirm !== "Send Reply") return false;

  try {
    await runCL(connection, buildReplyCommand(inquiry, reply));
    if (/^[DF]$/i.test(reply)) {
      // A dump reply writes the dump to a spooled file, and the job usually ends: offer the way to it now.
      void vscode.window.showInformationMessage(
        `Job Debug: reply "${reply}" sent to ${inquiry.id} of ${job.jobId}. The dump goes to a spooled file of the job.`,
        "Show Spooled Files",
      ).then(choice => (choice ? views.showSpooledFiles(job.jobId) : undefined));
    } else {
      vscode.window.showInformationMessage(`Job Debug: reply "${reply}" sent to ${inquiry.id} of ${job.jobId}.`);
    }
    return true;
  } catch (e) {
    vscode.window.showErrorMessage(`Job Debug: the reply was not sent. ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** Holds or releases a job after a confirmation. Returns whether the command ran. */
async function controlJob(connection: C4iConnection, job: ActiveJob, command: "HLDJOB" | "RLSJOB"): Promise<boolean> {
  const hold = command === "HLDJOB";
  const action = hold ? "Hold" : "Release";
  const confirm = await vscode.window.showWarningMessage(
    `${action} job ${job.jobId}?`,
    { modal: true, detail: hold ? "The job stops running until it is released." : "The job continues running." },
    `${action} Job`);
  if (confirm !== `${action} Job`) return false;
  try {
    await runCL(connection, buildJobControlCommand(command, job.jobId));
    vscode.window.showInformationMessage(`Job Debug: job ${job.jobId} ${hold ? "held" : "released"}.`);
    return true;
  } catch (e) {
    vscode.window.showErrorMessage(`Job Debug: ${command} failed. ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

/** Ends a job: asks how (controlled or immediate), confirms, runs ENDJOB. Returns whether it ran. */
async function endJob(connection: C4iConnection, job: ActiveJob, debugging: boolean): Promise<boolean> {
  type Choice = vscode.QuickPickItem & { option: "*CNTRLD" | "*IMMED" };
  const choice = await vscode.window.showQuickPick<Choice>([
    { label: "Controlled", description: "OPTION(*CNTRLD) DELAY(30)", detail: "The job gets 30 seconds to end on its own, then it is ended.", option: "*CNTRLD" },
    { label: "Immediately", description: "OPTION(*IMMED)", detail: "The job is ended now, without cleanup by its programs.", option: "*IMMED" },
  ], { title: `End job ${job.jobId}`, placeHolder: "How should the job end?" });
  if (!choice) return false;

  const command = buildEndJobCommand(job.jobId, choice.option);
  const confirm = await vscode.window.showWarningMessage(
    `End job ${job.jobId} ${choice.option === "*IMMED" ? "immediately" : "controlled"}?`,
    {
      modal: true,
      detail: command + (debugging ? "\n\nThe job is being debugged in this window; the debug session ends with it." : ""),
    },
    "End Job");
  if (confirm !== "End Job") return false;
  try {
    await runCL(connection, command);
    vscode.window.showInformationMessage(`Job Debug: ending job ${job.jobId}.`);
    return true;
  } catch (e) {
    vscode.window.showErrorMessage(`Job Debug: ENDJOB failed. ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}
