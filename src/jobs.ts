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

const SELECT_JOBS = [
  `SELECT JOB_NAME, JOB_NAME_SHORT, JOB_USER, JOB_NUMBER, JOB_STATUS, JOB_TYPE,`,
  `       SUBSYSTEM, FUNCTION_TYPE, FUNCTION, AUTHORIZATION_NAME`,
  `  FROM TABLE(QSYS2.ACTIVE_JOB_INFO(DETAILED_INFO => 'NONE')) X`,
].join("\n");

/** Conditions every job list shares: job types, excluded names, and never the SQL job running the query. */
function baseConditions(jobTypes: string[], excludeNames: string[]): { where: string[]; bindings: string[] } {
  const bindings: string[] = [];
  // The SQL job that runs this query is a QZDASOINIT of Code for IBM i running as me: never list it.
  const where: string[] = [`JOB_NAME <> QSYS2.JOB_NAME`];

  const types = jobTypes.map(t => t.trim().toUpperCase()).filter(Boolean);
  if (types.length) {
    where.push(`JOB_TYPE IN (${marks(types.length)})`);
    bindings.push(...types);
  }

  const exclude = excludeNames.map(n => n.trim().toUpperCase()).filter(Boolean);
  if (exclude.length) {
    where.push(`JOB_NAME_SHORT NOT IN (${marks(exclude.length)})`);
    bindings.push(...exclude);
  }
  return { where, bindings };
}

function finishQuery(where: string[], bindings: string[], orderBy: string): Query {
  const sql = [
    SELECT_JOBS,
    where.length ? ` WHERE ${where.join("\n   AND ")}` : ``,
    ` ORDER BY ${orderBy}`,
  ].filter(Boolean).join("\n");
  return { sql, bindings };
}

export function buildJobQuery(options: JobQueryOptions): Query {
  const { where, bindings } = baseConditions(options.jobTypes, options.excludeNames);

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

  return finishQuery(where, bindings, `JOB_NAME_SHORT, JOB_USER, JOB_NUMBER`);
}

/** A Job Browser filter. Each criterion is a comma-separated list; * is a wildcard; empty or *ALL means any. */
export interface JobFilter {
  name: string;
  subsystem?: string;
  /** User profile(s); *CURRENT means the connected user (as job user or as current user). */
  user?: string;
  job?: string;
  status?: string;
}

export const DEFAULT_FILTERS: JobFilter[] = [
  { name: "Waiting for a reply (MSGW)", status: "MSGW" },
  { name: "My jobs", user: "*CURRENT" },
];

/** Splits a criterion into upper-case values; undefined when it means "any". */
export function criterionValues(value: string | undefined): string[] | undefined {
  const values = (value ?? "").split(/[,\s]+/).map(v => v.trim().toUpperCase()).filter(Boolean);
  if (!values.length || values.includes("*ALL") || values.includes("*")) return undefined;
  return values;
}

/** column = ? for exact values, column LIKE ? ESCAPE for values with * (where _ and % are literal). */
function matchAny(column: string, values: string[], bindings: string[]): string {
  const parts = values.map(v => {
    if (v.includes("*")) {
      bindings.push(v.replace(/[\\%_]/g, c => "\\" + c).replace(/\*/g, "%"));
      return `${column} LIKE ? ESCAPE '\\'`;
    }
    bindings.push(v);
    return `${column} = ?`;
  });
  return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0];
}

export function buildFilterQuery(filter: JobFilter, options: { me: string; jobTypes: string[]; excludeNames: string[] }): Query {
  const { where, bindings } = baseConditions(options.jobTypes, options.excludeNames);

  const subsystems = criterionValues(filter.subsystem);
  if (subsystems) where.push(matchAny("SUBSYSTEM", subsystems, bindings));

  const users = criterionValues(filter.user);
  if (users) {
    const me = options.me.toUpperCase();
    const others = users.filter(u => u !== "*CURRENT");
    const parts: string[] = [];
    if (users.includes("*CURRENT")) {
      parts.push(`JOB_USER = ? OR AUTHORIZATION_NAME = ?`);
      bindings.push(me, me);
    }
    if (others.length) parts.push(matchAny("JOB_USER", others, bindings));
    where.push(parts.length > 1 || users.includes("*CURRENT") ? `(${parts.join(" OR ")})` : parts[0]);
  }

  const jobs = criterionValues(filter.job);
  if (jobs) where.push(matchAny("JOB_NAME_SHORT", jobs, bindings));

  const statuses = criterionValues(filter.status);
  if (statuses) where.push(matchAny("JOB_STATUS", statuses, bindings));

  return finishQuery(where, bindings, `SUBSYSTEM, JOB_NAME_SHORT, JOB_USER, JOB_NUMBER`);
}

/** Jobs grouped by subsystem (jobs outside a subsystem under ""), in the order they come. */
export function bySubsystem(jobs: ActiveJob[]): Map<string, ActiveJob[]> {
  const map = new Map<string, ActiveJob[]>();
  for (const job of jobs) {
    const list = map.get(job.subsystem);
    if (list) list.push(job); else map.set(job.subsystem, [job]);
  }
  return map;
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
      `SELECT 'QSYSOPR' AS SOURCE, MESSAGE_ID, MESSAGE_TEXT, MESSAGE_SECOND_LEVEL_TEXT, HEX(MESSAGE_KEY) AS MESSAGE_KEY`,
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
      `SELECT 'JOBLOG' AS SOURCE, MESSAGE_ID, MESSAGE_TEXT, MESSAGE_SECOND_LEVEL_TEXT, HEX(MESSAGE_KEY) AS MESSAGE_KEY`,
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

export interface Inquiry {
  /** QSYSOPR: the reply can be sent with SNDRPY; JOBLOG: shown only. */
  source: "QSYSOPR" | "JOBLOG";
  id: string;
  text: string;
  help: string;
  /** Message key in hex (8 characters). */
  key: string;
}

export function rowToInquiry(row: Record<string, unknown>): Inquiry {
  return {
    source: str(row.SOURCE) === "QSYSOPR" ? "QSYSOPR" : "JOBLOG",
    id: str(row.MESSAGE_ID),
    text: str(row.MESSAGE_TEXT),
    help: str(row.MESSAGE_SECOND_LEVEL_TEXT),
    key: str(row.MESSAGE_KEY).toUpperCase(),
  };
}

/** SNDRPY for an inquiry in QSYSOPR. The reply is quoted, with quotes doubled. */
export function buildReplyCommand(inquiry: Inquiry, reply: string): string {
  if (inquiry.source !== "QSYSOPR" || !/^[0-9A-F]{8}$/.test(inquiry.key)) {
    throw new Error("Only a message in QSYSOPR can be answered here.");
  }
  const rpy = reply.replace(/'/g, "''");
  return `SNDRPY MSGKEY(X'${inquiry.key}') MSGQ(QSYS/QSYSOPR) RPY('${rpy}') RMV(*NO)`;
}

/** Moves the item at index `from` so that it ends up at index `to` (clamped); returns a new array. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length) return [...list];
  const result = [...list];
  const [item] = result.splice(from, 1);
  result.splice(Math.max(0, Math.min(to, result.length)), 0, item);
  return result;
}

/**
 * Second-level message text with its IBM i format controls turned into line breaks:
 * &N starts a new paragraph, &P and &B start an indented line (as DSPMSGD shows them).
 */
export function formatMessageHelp(help: string): string {
  return help
    .replace(/\s*&N\s*/g, "\n\n")
    .replace(/\s*&P\s*/g, "\n    ")
    .replace(/\s*&B\s*/g, "\n    ")
    .trim();
}

/** The replies a message lists at the end of its text, as in "Pointer or parameter error (C G D F)." */
export function allowedReplies(text: string): string[] {
  const m = /\(([A-Z0-9*]{1,4}(?:\s+[A-Z0-9*]{1,4})+)\)\s*\.?\s*$/i.exec(text.trim());
  return m ? m[1].split(/\s+/) : [];
}

/**
 * The reply to send: a listed reply typed in another case ("c" for "C") becomes the listed one;
 * anything else is sent exactly as typed.
 */
export function normalizeReply(reply: string, allowed: string[]): string {
  const typed = reply.trim();
  return allowed.find(a => a.toUpperCase() === typed.toUpperCase()) ?? typed;
}

/** HLDJOB or RLSJOB for a job, given as number/user/name. */
export function buildJobControlCommand(command: "HLDJOB" | "RLSJOB", jobId: string): string {
  const id = parseJobId(jobId);
  if (!id) throw new Error(`Not a job ID: ${jobId}`);
  return `${command} JOB(${id})`;
}

/** ENDJOB for a job: *CNTRLD gives the job `delay` seconds to end on its own, *IMMED ends it now. */
export function buildEndJobCommand(jobId: string, option: "*CNTRLD" | "*IMMED", delay = 30): string {
  const id = parseJobId(jobId);
  if (!id) throw new Error(`Not a job ID: ${jobId}`);
  if (option === "*IMMED") return `ENDJOB JOB(${id}) OPTION(*IMMED)`;
  const seconds = Math.min(99999, Math.max(1, Math.floor(delay)));
  return `ENDJOB JOB(${id}) OPTION(*CNTRLD) DELAY(${seconds})`;
}
