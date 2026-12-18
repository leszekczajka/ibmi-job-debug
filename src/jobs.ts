/**
 * Job list logic without any VS Code dependency (unit tested in test/jobs.test.ts).
 */

export interface ActiveJob {
  /** Qualified job name as the debugger expects it: number/user/name. */
  jobId: string;
  name: string;
  user: string;
  number: string;
  status: string;
  type: string;
  subsystem: string;
  /** e.g. "PGM-MYPGM", "CMD-DLYJOB" (FUNCTION_TYPE-FUNCTION). */
  func: string;
  /** User profile the job currently runs under (AUTHORIZATION_NAME). */
  currentUser: string;
}

/** A job remembered by name and user only, because its number changes on every start. */
export interface RecentJob {
  name: string;
  user: string;
}

export interface JobScope {
  /** List the jobs of every user; otherwise only my own jobs plus all jobs in MSGW. */
  allUsers: boolean;
  /** List only jobs waiting for a reply to a message. */
  onlyMsgw: boolean;
}

export interface JobQueryOptions {
  me: string;
  scope: JobScope;
  jobTypes: string[];
  excludeNames: string[];
  recent: RecentJob[];
}

export interface Query {
  sql: string;
  bindings: string[];
}

/** Default number of recently debugged jobs remembered (setting jobDebug.recentCount). */
export const DEFAULT_RECENT_COUNT = 10;

const marks = (n: number) => Array(n).fill("?").join(", ");

export function buildJobQuery(options: JobQueryOptions): Query {
  const bindings: string[] = [];
  // Never list the SQL job that runs this query (a QZDASOINIT of Code for IBM i running as me).
  const where: string[] = [`JOB_NAME <> QSYS2.JOB_NAME`];

  const jobTypes = options.jobTypes.map(t => t.trim().toUpperCase()).filter(Boolean);
  if (jobTypes.length) {
    where.push(`JOB_TYPE IN (${marks(jobTypes.length)})`);
    bindings.push(...jobTypes);
  }

  const exclude = options.excludeNames.map(n => n.trim().toUpperCase()).filter(Boolean);
  if (exclude.length) {
    where.push(`JOB_NAME_SHORT NOT IN (${marks(exclude.length)})`);
    bindings.push(...exclude);
  }

  // Which jobs are in scope; recently debugged jobs are always included.
  let scope: string | undefined;
  if (options.scope.onlyMsgw) {
    scope = `JOB_STATUS = 'MSGW'`;
  } else if (!options.scope.allUsers) {
    scope = `(JOB_USER = ? OR AUTHORIZATION_NAME = ? OR JOB_STATUS = 'MSGW')`;
    const me = options.me.toUpperCase();
    bindings.push(me, me);
  }
  if (scope) {
    // With "only MSGW" the filter applies to recently debugged jobs too.
    const recent = options.scope.onlyMsgw ? [] : options.recent;
    const parts = [scope];
    for (const r of recent) {
      parts.push(`(JOB_NAME_SHORT = ? AND JOB_USER = ?)`);
      bindings.push(r.name.toUpperCase(), r.user.toUpperCase());
    }
    where.push(parts.length > 1 ? `(${parts.join(" OR ")})` : scope);
  }

  const sql = [
    `SELECT JOB_NAME, JOB_NAME_SHORT, JOB_USER, JOB_NUMBER, JOB_STATUS, JOB_TYPE,`,
    `       SUBSYSTEM, FUNCTION_TYPE, FUNCTION, AUTHORIZATION_NAME`,
    `  FROM TABLE(QSYS2.ACTIVE_JOB_INFO(DETAILED_INFO => 'NONE')) X`,
    where.length ? ` WHERE ${where.join("\n   AND ")}` : ``,
    ` ORDER BY JOB_NAME_SHORT, JOB_USER, JOB_NUMBER`,
  ].filter(Boolean).join("\n");

  return { sql, bindings };
}

/**
 * The message a job in MSGW waits on. A batch job sends its inquiries (SNDUSRMSG, unhandled
 * RPG/CL errors) to QSYSOPR, so that queue is looked at first and the job log second.
 */
export function buildInquiryQueries(jobId: string): Query[] {
  return [buildOperatorInquiryQuery(jobId), buildJobLogInquiryQuery(jobId)];
}

export function buildOperatorInquiryQuery(jobId: string): Query {
  return {
    sql: [
      `SELECT MESSAGE_ID, MESSAGE_TEXT`,
      `  FROM QSYS2.MESSAGE_QUEUE_INFO`,
      ` WHERE MESSAGE_QUEUE_LIBRARY = 'QSYS' AND MESSAGE_QUEUE_NAME = 'QSYSOPR'`,
      `   AND MESSAGE_TYPE = 'INQUIRY' AND FROM_JOB = ?`,
      ` ORDER BY MESSAGE_TIMESTAMP DESC`,
      ` FETCH FIRST 1 ROW ONLY`,
    ].join("\n"),
    bindings: [jobId],
  };
}

export function buildJobLogInquiryQuery(jobId: string): Query {
  return {
    sql: [
      `SELECT MESSAGE_ID, MESSAGE_TEXT`,
      `  FROM TABLE(QSYS2.JOBLOG_INFO(JOB_NAME => ?, IGNORE_ERRORS => 'YES')) X`,
      ` WHERE MESSAGE_TYPE = 'INQUIRY'`,
      ` ORDER BY ORDINAL_POSITION DESC`,
      ` FETCH FIRST 1 ROW ONLY`,
    ].join("\n"),
    bindings: [jobId],
  };
}

const str = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());

export function rowToJob(row: Record<string, unknown>): ActiveJob {
  const jobId = str(row.JOB_NAME);
  const [numberFromId = "", userFromId = "", nameFromId = ""] = jobId.split("/");
  const funcType = str(row.FUNCTION_TYPE);
  const func = str(row.FUNCTION);
  return {
    jobId,
    name: str(row.JOB_NAME_SHORT) || nameFromId,
    user: str(row.JOB_USER) || userFromId,
    number: str(row.JOB_NUMBER) || numberFromId,
    status: str(row.JOB_STATUS),
    type: str(row.JOB_TYPE),
    subsystem: str(row.SUBSYSTEM),
    func: funcType && func ? `${funcType}-${func}` : func,
    currentUser: str(row.AUTHORIZATION_NAME),
  };
}

const JOB_ID = /^\s*(\d{6})\/([A-Z0-9_$#@.]{1,10})\/([A-Z0-9_$#@.]{1,10})\s*$/i;

/** Normalizes a typed job ID ("282168/dv_pub_sft/pub_sta" → "282168/DV_PUB_SFT/PUB_STA"). */
export function parseJobId(text: string): string | undefined {
  const m = JOB_ID.exec(text);
  return m ? `${m[1]}/${m[2]}/${m[3]}`.toUpperCase() : undefined;
}

export const sameJob = (job: ActiveJob, recent: RecentJob) =>
  job.name.toUpperCase() === recent.name.toUpperCase() && job.user.toUpperCase() === recent.user.toUpperCase();

/** Puts a job at the top of the recent list (by name and user), keeping at most `max` jobs. */
export function addRecent(list: RecentJob[], job: RecentJob, max = DEFAULT_RECENT_COUNT): RecentJob[] {
  const entry = { name: job.name.toUpperCase(), user: job.user.toUpperCase() };
  return [entry, ...list.filter(r => !(r.name === entry.name && r.user === entry.user))].slice(0, Math.max(0, max));
}

export interface JobGroups {
  recent: ActiveJob[];
  msgw: ActiveJob[];
  other: ActiveJob[];
}

/**
 * Splits the jobs into the list's sections. A job shows up once, in the first section it fits:
 * recently debugged (in recent order), waiting for a reply (MSGW), the rest.
 * Jobs that are only in the result because they were debugged recently do not appear in the other sections.
 * With "only MSGW" recently debugged jobs are listed only when they are in MSGW too.
 */
export function groupJobs(jobs: ActiveJob[], recent: RecentJob[], scope: JobScope, me: string): JobGroups {
  const used = new Set<string>();
  const groups: JobGroups = { recent: [], msgw: [], other: [] };

  for (const r of recent) {
    for (const job of jobs) {
      if (scope.onlyMsgw && job.status !== "MSGW") continue;
      if (!used.has(job.jobId) && sameJob(job, r)) {
        groups.recent.push(job);
        used.add(job.jobId);
      }
    }
  }

  const meUpper = me.toUpperCase();
  const inScope = (job: ActiveJob) =>
    scope.onlyMsgw ? job.status === "MSGW"
      : scope.allUsers || job.status === "MSGW" || job.user.toUpperCase() === meUpper || job.currentUser.toUpperCase() === meUpper;

  for (const job of jobs) {
    if (used.has(job.jobId) || !inScope(job)) continue;
    (job.status === "MSGW" ? groups.msgw : groups.other).push(job);
  }
  return groups;
}
