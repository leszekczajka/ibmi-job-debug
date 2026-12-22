/**
 * A job's log as readable text, in the spirit of DSPJOBLOG with F1 on the messages that matter.
 * No VS Code dependency (unit tested in test/jobs.test.ts).
 */
import { Query, formatMessageHelp } from "./jobs";

export interface JobLogMessage {
  timestamp: string;
  id: string;
  type: string;
  severity: number;
  text: string;
  help: string;
  from: string;
  to: string;
}

/** The newest `limit` messages, newest first (they are put back in order when formatted). */
export function buildJobLogQuery(jobId: string, limit: number): Query {
  return {
    sql: [
      `SELECT MESSAGE_TIMESTAMP, MESSAGE_ID, MESSAGE_TYPE, SEVERITY, MESSAGE_TEXT, MESSAGE_SECOND_LEVEL_TEXT,`,
      `       FROM_LIBRARY, FROM_PROGRAM, FROM_PROCEDURE, FROM_INSTRUCTION,`,
      `       TO_LIBRARY, TO_PROGRAM, TO_PROCEDURE, TO_INSTRUCTION`,
      `  FROM TABLE(QSYS2.JOBLOG_INFO(JOB_NAME => ?)) X`,
      ` ORDER BY ORDINAL_POSITION DESC`,
      ` FETCH FIRST ${Math.max(1, Math.floor(limit))} ROWS ONLY`,
    ].join("\n"),
    bindings: [jobId],
  };
}

const str = (value: unknown) => (value === null || value === undefined ? "" : String(value).trim());

/** "LIB/PGM proc stmt", leaving out what is empty, *N or repeats the program name. */
function location(lib: string, pgm: string, proc: string, instr: string): string {
  const parts: string[] = [];
  if (pgm) parts.push(lib && lib !== "*N" ? `${lib}/${pgm}` : pgm);
  if (proc && proc !== pgm && proc !== "*N") parts.push(proc);
  if (instr && instr !== "*N") parts.push(`(${instr})`);
  return parts.join(" ");
}

export function rowToJobLogMessage(row: Record<string, unknown>): JobLogMessage {
  return {
    timestamp: str(row.MESSAGE_TIMESTAMP),
    id: str(row.MESSAGE_ID),
    type: str(row.MESSAGE_TYPE),
    severity: Number(row.SEVERITY ?? 0) || 0,
    text: str(row.MESSAGE_TEXT),
    help: str(row.MESSAGE_SECOND_LEVEL_TEXT),
    from: location(str(row.FROM_LIBRARY), str(row.FROM_PROGRAM), str(row.FROM_PROCEDURE), str(row.FROM_INSTRUCTION)),
    to: location(str(row.TO_LIBRARY), str(row.TO_PROGRAM), str(row.TO_PROCEDURE), str(row.TO_INSTRUCTION)),
  };
}

/** Messages worth their help text in full: errors, and what the job asks or stops on. */
const DETAILED = new Set(["ESCAPE", "INQUIRY", "DIAGNOSTIC", "NOTIFY", "SENDER"]);

const TYPE_LABEL: Record<string, string> = {
  COMPLETION: "Completion",
  DIAGNOSTIC: "Diagnostic",
  ESCAPE: "Escape",
  INFORMATIONAL: "Information",
  INQUIRY: "Inquiry",
  NOTIFY: "Notify",
  REPLY: "Reply",
  REQUEST: "Request",
  SENDER: "Sender copy",
};

const WIDTH = 100;

/** Wraps a line at word boundaries to WIDTH, continuing under its own leading spaces. */
function wrap(line: string): string[] {
  if (line.length <= WIDTH) return [line];
  const lead = /^\s*/.exec(line)![0];
  const words = line.slice(lead.length).split(/\s+/);
  const lines: string[] = [];
  let current = lead;
  for (const word of words) {
    if (current.trim() && current.length + 1 + word.length > WIDTH) {
      lines.push(current);
      current = lead + word;
    } else {
      current = current.trim() ? `${current} ${word}` : lead + word;
    }
  }
  lines.push(current);
  return lines;
}

function indent(text: string, by: string): string {
  return text.split("\n").flatMap(line => (line.trim() ? wrap(by + line) : [""])).join("\n");
}

/** Help text that says nothing ("No additional online help information is available.") is left out. */
const NO_HELP = /no additional online help information is available/i;

/** Timestamp to "YYYY-MM-DD HH:MM:SS" (the date only when it changes is too easy to miss). */
function shortTime(ts: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})[ T-](\d{2})[:.](\d{2})[:.](\d{2})/.exec(ts);
  return m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]}` : ts;
}

/**
 * The log in reading order (oldest first, newest at the end, as DSPJOBLOG shows it).
 * Requests are shown as the commands they ran; errors, inquiries and diagnostics with their help text.
 */
export function formatJobLog(jobId: string, newestFirst: JobLogMessage[], readAt: string, limited: boolean): string {
  const messages = [...newestFirst].reverse();
  const out: string[] = [];
  out.push(`Job log  ${jobId}`);
  out.push(`Read ${readAt} · ${messages.length} message${messages.length === 1 ? "" : "s"}` +
    (limited ? ` (the newest ${messages.length}; older ones are not shown)` : ""));
  out.push("=".repeat(78));

  for (const m of messages) {
    out.push("");
    if (m.type === "REQUEST") {
      out.push(`${shortTime(m.timestamp)}  > ${m.text}`);
      continue;
    }
    const label = TYPE_LABEL[m.type] ?? m.type;
    const head = [shortTime(m.timestamp), m.id || "-------", label, m.severity ? `sev ${m.severity}` : ""].filter(Boolean);
    out.push(head.join("  "));
    out.push(indent(m.text, "    "));
    const route = [m.from && `from ${m.from}`, m.to && `to ${m.to}`].filter(Boolean).join(" · ");
    if (route) out.push(`    (${route})`);
    if (m.help && !NO_HELP.test(m.help) && (DETAILED.has(m.type) || m.severity >= 30)) {
      out.push("");
      out.push(indent(formatMessageHelp(m.help), "      "));
    }
  }
  out.push("");
  out.push("=".repeat(78));
  out.push("End of job log");
  return out.join("\n") + "\n";
}
