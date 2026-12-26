/**
 * A job's call stack as readable text (Show Call Stack) and the job's current place (tooltip).
 * No VS Code dependency (unit tested in test/jobs.test.ts).
 */
import { Query } from "./jobs";

export interface StackEntry {
  thread: string;
  position: number;
  type: string;
  program: string;
  module: string;
  procedure: string;
  statement: string;
}

/**
 * All columns, so the query works whatever QSYS2.STACK_INFO adds or leaves out on a release.
 * `allThreads` false: the job's initial thread only (enough for "where is it now").
 */
export function buildStackQuery(jobId: string, allThreads: boolean): Query {
  return {
    sql: allThreads
      ? `SELECT * FROM TABLE(QSYS2.STACK_INFO(?, 'ALL')) X`
      : `SELECT * FROM TABLE(QSYS2.STACK_INFO(?)) X`,
    bindings: [jobId],
  };
}

const str = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());

/** "0000000356" → "356"; several statement numbers (optimized code) stay a list. */
function statements(value: string): string {
  return value.split(/[\s,]+/).filter(Boolean).map(s => s.replace(/^0+(?=\d)/, "")).join(", ");
}

export function rowToStackEntry(row: Record<string, unknown>): StackEntry {
  const lib = str(row.PROGRAM_LIBRARY_NAME);
  const pgm = str(row.PROGRAM_NAME);
  const module = str(row.MODULE_NAME);
  return {
    thread: str(row.THREAD_ID),
    position: Number(row.ORDINAL_POSITION ?? 0) || 0,
    type: str(row.ENTRY_TYPE),
    program: pgm ? (lib ? `${lib}/${pgm}` : pgm) : "",
    module: module && module !== pgm ? module : "",
    procedure: str(row.PROCEDURE_NAME) || str(row.LIC_PROCEDURE_NAME),
    statement: statements(str(row.STATEMENT_IDENTIFIERS)),
  };
}

/** Program entry procedures the compilers add (_QRNP_PEP_ in RPG, _CL_PEP in CL, _C_pep in C). */
const PEP = /^(_QRNP_PEP_|_CL_PEP$|_C_pep$|_C_PEP$|_QRNI_)/;

/**
 * Entries of IBM i itself and of the compilers: licensed internal code, programs in QSYS
 * (QCMD, QLEAWI, QCLXERR…) and program entry procedures.
 */
export function isSystemEntry(e: StackEntry): boolean {
  return e.type === "LIC" || e.program.startsWith("QSYS/") || PEP.test(e.procedure) || (!e.program && !e.procedure);
}

/** Most recent call first: ORDINAL_POSITION counts from the oldest call. */
function newestFirst(entries: StackEntry[]): StackEntry[] {
  return [...entries].sort((a, b) => b.position - a.position);
}

/** The most recent call that is not IBM i's own: where the job's programs are now. */
export function currentPlace(entries: StackEntry[]): StackEntry | undefined {
  return newestFirst(entries).find(e => !isSystemEntry(e));
}

export function describePlace(e: StackEntry): string {
  return [e.program, e.module, e.procedure && e.procedure !== e.module ? e.procedure : "", e.statement ? `(${e.statement})` : ""]
    .filter(Boolean).join(" ");
}

export function formatStack(jobId: string, entries: StackEntry[], readAt: string, showSystem: boolean): string {
  const out: string[] = [];
  const threads = [...new Set(entries.map(e => e.thread))];
  const hidden = showSystem ? 0 : entries.filter(isSystemEntry).length;
  out.push(`Call stack  ${jobId}`);
  out.push(`Read ${readAt} · most recent call first` +
    (hidden ? ` · ${hidden} system entr${hidden === 1 ? "y" : "ies"} hidden (setting jobDebug.callStackSystemEntries)` : ""));
  out.push("=".repeat(78));

  for (const thread of threads) {
    const list = newestFirst(entries.filter(e => e.thread === thread && (showSystem || !isSystemEntry(e))));
    if (threads.length > 1) {
      out.push("");
      out.push(`Thread ${thread || "?"}`);
    }
    out.push("");
    if (!list.length) {
      out.push("  (only IBM i system entries)");
      continue;
    }
    const w = {
      program: Math.max(7, ...list.map(e => e.program.length)),
      module: Math.max(6, ...list.map(e => e.module.length)),
      procedure: Math.max(9, ...list.map(e => e.procedure.length)),
    };
    out.push(`  ${"Program".padEnd(w.program)}  ${"Module".padEnd(w.module)}  ${"Procedure".padEnd(w.procedure)}  Statement`);
    out.push(`  ${"-".repeat(w.program)}  ${"-".repeat(w.module)}  ${"-".repeat(w.procedure)}  ---------`);
    for (const e of list) {
      out.push(`  ${e.program.padEnd(w.program)}  ${e.module.padEnd(w.module)}  ${e.procedure.padEnd(w.procedure)}  ${e.statement}`.trimEnd());
    }
  }
  out.push("");
  out.push("=".repeat(78));
  return out.join("\n") + "\n";
}
