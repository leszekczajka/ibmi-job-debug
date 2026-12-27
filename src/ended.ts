/**
 * Recently ended jobs for the Job Browser (no VS Code dependency; unit tested in test/jobs.test.ts).
 *
 * A job that has ended and left something behind (spooled files, or a job log not yet written) has the
 * status *OUTQ and is listed by QSYS2.JOB_INFO; a job that left nothing is gone without a trace.
 */

export interface EndedJob {
  jobId: string;
  name: string;
  user: string;
  number: string;
  type: string;
  subsystem: string;
  entered: string;
  started: string;
  ended: string;
  /** NORMAL or ABNORMAL, as COMPLETION_STATUS gives it ("" when unknown). */
  completion: string;
  severity: string;
  reason: string;
}

export interface EndedQueryOptions {
  /** Whose jobs: a user profile, or "*ALL". */
  user: string;
  hours: number;
  limit: number;
}

export function buildEndedQuery(o: EndedQueryOptions): { sql: string; bindings: (string | number)[] } {
  return {
    sql: [
      "SELECT * FROM TABLE(QSYS2.JOB_INFO(JOB_STATUS_FILTER => '*OUTQ', JOB_USER_FILTER => ?)) X",
      " WHERE JOB_END_TIME >= CURRENT TIMESTAMP - ? HOURS",
      " ORDER BY JOB_END_TIME DESC",
      " FETCH FIRST ? ROWS ONLY",
    ].join(""),
    bindings: [o.user, o.hours, o.limit],
  };
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const pick = (row: Record<string, unknown>, ...names: string[]) => {
  for (const n of names) if (row[n] !== undefined && row[n] !== null) return text(row[n]);
  return "";
};

export function rowToEndedJob(row: Record<string, unknown>): EndedJob {
  const jobId = pick(row, "JOB_NAME");
  const [number = "", user = "", name = ""] = jobId.split("/");
  return {
    jobId, number, user, name,
    type: pick(row, "JOB_TYPE"),
    subsystem: pick(row, "JOB_SUBSYSTEM"),
    entered: pick(row, "JOB_ENTERED_SYSTEM_TIME"),
    started: pick(row, "JOB_ACTIVE_TIME"),
    ended: pick(row, "JOB_END_TIME"),
    completion: pick(row, "COMPLETION_STATUS").toUpperCase(),
    severity: pick(row, "JOB_END_SEVERITY"),
    reason: pick(row, "JOB_END_REASON"),
  };
}

/** Whether the job ended in error: COMPLETION_STATUS ABNORMAL, or an end severity of 30 or more. */
export function endedInError(job: EndedJob): boolean {
  if (job.completion) return job.completion !== "NORMAL";
  const sev = Number(job.severity);
  return Number.isFinite(sev) && sev >= 30;
}

/** "2026-12-27 12:04:01.123456" → "2026-12-27 12:04:01"; the date is left out when it is today's. */
export function shortTime(ts: string, today?: string): string {
  const t = ts.replace("T", " ").replace(/\.\d+$/, "").replace(/(\d\d)\.(\d\d)\.(\d\d)$/, "$1:$2:$3");
  return today && t.startsWith(today + " ") ? t.slice(today.length + 1) : t;
}

/**
 * Applies the same settings as the job lists: only the job types in jobDebug.jobTypes,
 * none of the names in jobDebug.excludeJobNames.
 */
export function applyJobSettings(jobs: EndedJob[], jobTypes: string[], excludeNames: string[]): EndedJob[] {
  const types = new Set(jobTypes.map(t => t.trim().toUpperCase()).filter(Boolean));
  const excluded = new Set(excludeNames.map(n => n.trim().toUpperCase()).filter(Boolean));
  return jobs.filter(j => j.jobId && (!types.size || types.has(j.type.toUpperCase())) && !excluded.has(j.name.toUpperCase()));
}
