/**
 * A job's spooled files: the list, and one file's text. No VS Code dependency (unit tested).
 */
import { Query } from "./jobs";

export interface SpooledFile {
  name: string;
  number: string;
  pages: number;
  created: string;
  outputQueue: string;
  userData: string;
  status: string;
  deviceType: string;
}

/**
 * The job's spooled files, newest first. QSYS2.SPOOLED_FILE_INFO reads one job's files directly;
 * QSYS2.OUTPUT_QUEUE_ENTRIES (all output queues, slower) is the fallback for releases without it.
 * All columns, as their names differ between the two.
 */
export function buildSpoolListQueries(jobId: string): Query[] {
  return [
    { sql: `SELECT * FROM TABLE(QSYS2.SPOOLED_FILE_INFO(JOB_NAME => ?)) X`, bindings: [jobId] },
    { sql: `SELECT * FROM QSYS2.OUTPUT_QUEUE_ENTRIES WHERE JOB_NAME = ?`, bindings: [jobId] },
  ];
}

const str = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());
const first = (row: Record<string, unknown>, ...keys: string[]) => {
  for (const k of keys) {
    const v = str(row[k]);
    if (v) return v;
  }
  return "";
};

export function rowToSpooledFile(row: Record<string, unknown>): SpooledFile {
  const outqLib = first(row, "OUTPUT_QUEUE_LIBRARY_NAME", "OUTPUT_QUEUE_LIBRARY");
  const outq = first(row, "OUTPUT_QUEUE_NAME", "OUTPUT_QUEUE");
  return {
    name: first(row, "SPOOLED_FILE_NAME", "FILE_NAME"),
    number: first(row, "SPOOLED_FILE_NUMBER", "FILE_NUMBER"),
    pages: Number(first(row, "TOTAL_PAGES", "PAGES")) || 0,
    created: first(row, "CREATION_TIMESTAMP", "CREATE_TIMESTAMP"),
    outputQueue: outq ? (outqLib ? `${outqLib}/${outq}` : outq) : "",
    userData: first(row, "USER_DATA"),
    status: first(row, "STATUS", "FILE_STATUS"),
    deviceType: first(row, "DEVICE_TYPE", "PRINTER_DEVICE_TYPE"),
  };
}

export function newestSpoolsFirst(files: SpooledFile[]): SpooledFile[] {
  return [...files].sort((a, b) => b.created.localeCompare(a.created) || Number(b.number) - Number(a.number));
}

/** The text of one spooled file, at most `limit` lines. */
export function buildSpoolDataQuery(jobId: string, name: string, number: string, limit: number): Query {
  return {
    sql: [
      `SELECT SPOOLED_DATA`,
      `  FROM TABLE(SYSTOOLS.SPOOLED_FILE_DATA(JOB_NAME => ?, SPOOLED_FILE_NAME => ?, SPOOLED_FILE_NUMBER => ?)) X`,
      ` ORDER BY ORDINAL_POSITION`,
      ` FETCH FIRST ${Math.max(1, Math.floor(limit))} ROWS ONLY`,
    ].join("\n"),
    bindings: [jobId, name, number],
  };
}

export function formatSpool(jobId: string, name: string, number: string, lines: string[], readAt: string, limited: boolean): string {
  const out: string[] = [];
  out.push(`Spooled file  ${name} #${number}  of job ${jobId}`);
  out.push(`Read ${readAt} · ${lines.length} line${lines.length === 1 ? "" : "s"}` +
    (limited ? ` (the first ${lines.length}; setting jobDebug.spoolLines)` : ""));
  out.push("=".repeat(78));
  out.push(...lines.map(l => l.replace(/\s+$/, "")));
  out.push("=".repeat(78));
  return out.join("\n") + "\n";
}

/** "QPPGMDMP · #2 · 3 pages" style summary for the picker. */
export function describeSpool(f: SpooledFile): { label: string; description: string; detail: string } {
  return {
    label: f.name,
    description: [`#${f.number}`, f.pages ? `${f.pages} page${f.pages === 1 ? "" : "s"}` : "", f.created.replace(/\.\d+$/, "")]
      .filter(Boolean).join(" · "),
    detail: [f.outputQueue, f.userData, f.status, f.deviceType].filter(Boolean).join(" · "),
  };
}
