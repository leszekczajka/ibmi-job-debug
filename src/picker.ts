import * as vscode from "vscode";
import { C4iConnection } from "./c4i";
import {
  ActiveJob, JobScope, RecentJob,
  buildInquiryQueries, buildJobQuery, groupJobs, parseJobId, rowToJob,
} from "./jobs";

/** What the user picked: a listed job, or a job ID typed by hand. */
export type PickedJob = { job: ActiveJob } | { jobId: string };

interface Item extends vscode.QuickPickItem {
  pick?: PickedJob;
}

const MAX_INQUIRIES = 25;

class ToggleButton implements vscode.QuickInputButton {
  constructor(public iconPath: vscode.ThemeIcon, public tooltip: string, readonly id: string) {}
}

export async function pickJob(connection: C4iConnection, recent: RecentJob[]): Promise<PickedJob | undefined> {
  const settings = vscode.workspace.getConfiguration("jobDebug");
  const scope: JobScope = {
    allUsers: settings.get<boolean>("showAllUsers", false),
    onlyMsgw: false,
  };
  const me = connection.currentUser.toUpperCase();

  let jobs: ActiveJob[] = [];
  let inquiries = new Map<string, string>();
  let error: string | undefined;

  const qp = vscode.window.createQuickPick<Item>();
  qp.matchOnDescription = true;
  qp.matchOnDetail = true;
  qp.ignoreFocusOut = true;
  qp.placeholder = "Pick a job to debug, or type a job ID (number/user/name)";

  const updateButtons = () => {
    qp.buttons = [
      new ToggleButton(new vscode.ThemeIcon("refresh"), "Refresh", "refresh"),
      new ToggleButton(
        new vscode.ThemeIcon(scope.onlyMsgw ? "filter-filled" : "filter"),
        scope.onlyMsgw ? "Showing only jobs waiting for a reply (MSGW). Click to show all" : "Show only jobs waiting for a reply (MSGW)",
        "msgw"),
      new ToggleButton(
        new vscode.ThemeIcon(scope.allUsers ? "organization" : "person"),
        scope.allUsers ? "Showing jobs of all users. Click to show only yours (and MSGW)" : `Showing jobs of ${me} and jobs in MSGW. Click to show all users`,
        "users"),
    ];
    const what = scope.onlyMsgw ? "jobs in MSGW" : scope.allUsers ? "all users" : `${me} + MSGW`;
    qp.title = `Attach debugger to job on ${connection.currentHost} (${what})`;
  };

  const jobItem = (job: ActiveJob, icon: string): Item => {
    const inquiry = inquiries.get(job.jobId);
    const where = [job.subsystem, job.type, job.func].filter(Boolean).join(" · ");
    return {
      label: job.name,
      iconPath: new vscode.ThemeIcon(icon),
      description: `${job.user}  ${job.number}  ${job.status}`,
      detail: inquiry ? `${inquiry}   (${where})` : where,
      pick: { job },
    };
  };

  const render = () => {
    const items: Item[] = [];
    const typed = parseJobId(qp.value);
    if (typed) {
      items.push({ label: `Attach to ${typed}`, iconPath: new vscode.ThemeIcon("debug-alt"), alwaysShow: true, pick: { jobId: typed } });
    }
    if (error) {
      items.push({ label: "Could not list the jobs", detail: error, iconPath: new vscode.ThemeIcon("error"), alwaysShow: true });
    } else {
      const groups = groupJobs(jobs, recent, scope, me);
      const section = (label: string, list: ActiveJob[], icon: (j: ActiveJob) => string) => {
        if (!list.length) return;
        items.push({ label, kind: vscode.QuickPickItemKind.Separator });
        items.push(...list.map(j => jobItem(j, icon(j))));
      };
      section("Recently debugged", groups.recent, j => (j.status === "MSGW" ? "warning" : "history"));
      section("Waiting for a reply (MSGW)", groups.msgw, () => "warning");
      section(scope.onlyMsgw ? "Other" : "Jobs", groups.other, j => (j.type === "INT" ? "terminal" : "server-process"));
      const listed = groups.recent.length + groups.msgw.length + groups.other.length;
      if (!listed && !qp.busy) {
        items.push({
          label: scope.onlyMsgw ? "No jobs are waiting for a reply" : "No jobs found",
          iconPath: new vscode.ThemeIcon("info"),
          alwaysShow: true,
        });
      }
    }
    qp.items = items;
  };

  let loadId = 0;
  const load = async () => {
    const id = ++loadId;
    qp.busy = true;
    error = undefined;
    updateButtons();
    render();
    try {
      const query = buildJobQuery({
        me,
        scope,
        jobTypes: settings.get<string[]>("jobTypes", ["BCH", "BCI", "INT", "PJ"]),
        excludeNames: settings.get<string[]>("excludeJobNames", []),
        recent,
      });
      const rows = (await connection.runSQL(query.sql, { bindings: query.bindings })).map(rowToJob);
      if (id !== loadId) return; // A newer load (button clicked meanwhile) takes over.
      jobs = rows;

      // The message each MSGW job waits on, so the right job can be recognised at a glance.
      const waiting = jobs.filter(j => j.status === "MSGW" && !inquiries.has(j.jobId)).slice(0, MAX_INQUIRIES);
      const found = new Map(inquiries);
      for (const job of waiting) {
        for (const q of buildInquiryQueries(job.jobId)) {
          try {
            const [row] = await connection.runSQL(q.sql, { bindings: q.bindings });
            if (row) {
              found.set(job.jobId, `${String(row.MESSAGE_ID ?? "").trim()} ${String(row.MESSAGE_TEXT ?? "").trim()}`.trim());
              break;
            }
          } catch {
            // No authority to the queue or job log, or an older system: try the next place.
          }
        }
      }
      if (id !== loadId) return;
      inquiries = found;
    } catch (e) {
      if (id !== loadId) return;
      jobs = [];
      error = e instanceof Error ? e.message : String(e);
    } finally {
      if (id === loadId) {
        qp.busy = false;
        render();
      }
    }
  };

  return new Promise<PickedJob | undefined>(resolve => {
    let done = false;
    const finish = (value: PickedJob | undefined) => {
      if (done) return;
      done = true;
      resolve(value);
      qp.dispose();
    };

    qp.onDidChangeValue(() => render());
    qp.onDidTriggerButton(button => {
      const id = (button as ToggleButton).id;
      if (id === "msgw") scope.onlyMsgw = !scope.onlyMsgw;
      if (id === "users") scope.allUsers = !scope.allUsers;
      if (id === "refresh") inquiries = new Map();
      void load();
    });
    qp.onDidAccept(() => {
      const item = qp.selectedItems[0] ?? qp.activeItems[0];
      if (item?.pick) {
        finish(item.pick);
        return;
      }
      const typed = parseJobId(qp.value);
      if (typed) finish({ jobId: typed });
    });
    qp.onDidHide(() => finish(undefined));

    qp.show();
    void load();
  });
}
