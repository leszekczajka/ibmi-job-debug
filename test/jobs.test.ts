import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  ActiveJob, addRecent, allowedReplies, buildEndJobCommand, buildJobControlCommand, buildFilterQuery, buildInquiryQueries, buildJobQuery, buildReplyCommand, bySubsystem,
  criterionValues, formatMessageHelp, groupJobs, moveItem, normalizeReply, parseJobId, rowToInquiry, rowToJob,
} from "../src/jobs";
import { buildJobLogQuery, formatJobLog, rowToJobLogMessage } from "../src/joblog";
import { buildEndedQuery, endedInError, rowToEndedJob, shortTime, applyJobSettings } from "../src/ended";
import { buildSpoolDataQuery, buildSpoolListQueries, describeSpool, formatSpool, newestSpoolsFirst, rowToSpooledFile } from "../src/spool";
import { buildStackQuery, currentPlace, describePlace, formatStack, rowToStackEntry } from "../src/stack";

const job = (id: string, status = "DEQW", currentUser?: string): ActiveJob => {
  const [number, user, name] = id.split("/");
  return { jobId: id, number, user, name, status, type: "BCH", subsystem: "QBATCH", func: "PGM-X", currentUser: currentUser ?? user };
};

const count = (sql: string) => (sql.match(/\?/g) ?? []).length;

test("job query: my jobs and MSGW by default, recent jobs included", () => {
  const q = buildJobQuery({
    me: "pg_dp0326",
    scope: { allUsers: false, onlyMsgw: false },
    jobTypes: ["BCH", "int"],
    excludeNames: ["QZSHSH"],
    recent: [{ name: "PUB_STA", user: "DV_PUB_SFT" }],
  });
  assert.equal(count(q.sql), q.bindings.length);
  assert.deepEqual(q.bindings, ["BCH", "INT", "QZSHSH", "PG_DP0326", "PG_DP0326", "PUB_STA", "DV_PUB_SFT"]);
  assert.match(q.sql, /DETAILED_INFO => 'NONE'/);
  assert.match(q.sql, /JOB_USER = \? OR AUTHORIZATION_NAME = \? OR JOB_STATUS = 'MSGW'/);
  assert.match(q.sql, /\(JOB_NAME_SHORT = \? AND JOB_USER = \?\)/);
});

test("job query: all users has no scope condition, own SQL job excluded", () => {
  const q = buildJobQuery({ me: "ME", scope: { allUsers: true, onlyMsgw: false }, jobTypes: [], excludeNames: [], recent: [{ name: "A", user: "B" }] });
  assert.match(q.sql, /WHERE JOB_NAME <> QSYS2\.JOB_NAME\n/);
  assert.doesNotMatch(q.sql, /AND/);
  assert.deepEqual(q.bindings, []);
});

test("job query: only MSGW, recent jobs not added", () => {
  const q = buildJobQuery({ me: "ME", scope: { allUsers: false, onlyMsgw: true }, jobTypes: ["BCH"], excludeNames: [], recent: [{ name: "A", user: "B" }] });
  assert.doesNotMatch(q.sql, /JOB_NAME_SHORT = \?/);
  assert.match(q.sql, /JOB_STATUS = 'MSGW'/);
  assert.doesNotMatch(q.sql, /JOB_USER = \?/);
  assert.equal(count(q.sql), q.bindings.length);
});

test("inquiry queries: QSYSOPR first, then the job log; each binds the job", () => {
  const qs = buildInquiryQueries("282168/DV_PUB_SFT/PUB_STA");
  assert.match(qs[0].sql, /QSYSOPR/);
  assert.match(qs[1].sql, /JOBLOG_INFO/);
  for (const q of qs) {
    assert.equal(count(q.sql), 1);
    assert.deepEqual(q.bindings, ["282168/DV_PUB_SFT/PUB_STA"]);
  }
});

test("row to job", () => {
  const j = rowToJob({
    JOB_NAME: "282168/DV_PUB_SFT/PUB_STA", JOB_NAME_SHORT: "PUB_STA", JOB_USER: "DV_PUB_SFT", JOB_NUMBER: "282168",
    JOB_STATUS: "DEQW", JOB_TYPE: "BCH", SUBSYSTEM: "QBATCH", FUNCTION_TYPE: "PGM", FUNCTION: "jvmStartPa", AUTHORIZATION_NAME: "DV_PUB_SFT",
  });
  assert.equal(j.jobId, "282168/DV_PUB_SFT/PUB_STA");
  assert.equal(j.func, "PGM-jvmStartPa");
  const partial = rowToJob({ JOB_NAME: "000123/USR/NAME", FUNCTION: null });
  assert.equal(partial.name, "NAME");
  assert.equal(partial.user, "USR");
  assert.equal(partial.number, "000123");
  assert.equal(partial.func, "");
});

test("parse typed job ID", () => {
  assert.equal(parseJobId(" 282168/dv_pub_sft/pub_sta "), "282168/DV_PUB_SFT/PUB_STA");
  assert.equal(parseJobId("*/DV_PUB_SFT/PUB_STA"), undefined);
  assert.equal(parseJobId("PUB_STA"), undefined);
  assert.equal(parseJobId("12345/A/B"), undefined);
});

test("recent list: most recent first, no duplicates, limited", () => {
  let list = addRecent([], { name: "a", user: "u" });
  list = addRecent(list, { name: "B", user: "U" });
  list = addRecent(list, { name: "A", user: "U" });
  assert.deepEqual(list, [{ name: "A", user: "U" }, { name: "B", user: "U" }]);
  for (let i = 0; i < 20; i++) list = addRecent(list, { name: `J${i}`, user: "U" });
  assert.equal(list.length, 10);
  assert.equal(addRecent(list, { name: "X", user: "U" }, 3).length, 3);
  assert.deepEqual(addRecent(list, { name: "X", user: "U" }, 0), []);
});

test("grouping: recent first (all instances), then MSGW, then my jobs; others' jobs hidden", () => {
  const jobs = [
    job("000001/ME/MINE"),
    job("000002/OTHER/STUCK", "MSGW"),
    job("000003/OTHER/NOTMINE"),
    job("000004/DV/PUB_STA"),
    job("000005/DV/PUB_STA"),
    job("000006/QUSER/QZDASOINIT", "TIMW", "ME"),
  ];
  const g = groupJobs(jobs, [{ name: "PUB_STA", user: "DV" }], { allUsers: false, onlyMsgw: false }, "me");
  assert.deepEqual(g.recent.map(j => j.number), ["000004", "000005"]);
  assert.deepEqual(g.msgw.map(j => j.number), ["000002"]);
  assert.deepEqual(g.other.map(j => j.number), ["000001", "000006"]);

  const all = groupJobs(jobs, [], { allUsers: true, onlyMsgw: false }, "me");
  assert.equal(all.msgw.length + all.other.length, jobs.length);

  const msgw = groupJobs(jobs, [], { allUsers: true, onlyMsgw: true }, "me");
  assert.deepEqual(msgw.other, []);
  assert.deepEqual(msgw.msgw.map(j => j.number), ["000002"]);

  // "Only MSGW" hides recently debugged jobs that are not waiting for a reply.
  const recentMsgw = groupJobs(jobs, [{ name: "PUB_STA", user: "DV" }, { name: "STUCK", user: "OTHER" }], { allUsers: false, onlyMsgw: true }, "me");
  assert.deepEqual(recentMsgw.recent.map(j => j.number), ["000002"]);
  assert.deepEqual(recentMsgw.msgw, []);
  assert.deepEqual(recentMsgw.other, []);
});

const opts = { me: "pg_dp0326", jobTypes: ["BCH"], excludeNames: [] as string[] };

test("filter criteria: lists, *ALL and empty mean any", () => {
  assert.deepEqual(criterionValues(" sftdevm*, qbatch "), ["SFTDEVM*", "QBATCH"]);
  assert.equal(criterionValues(""), undefined);
  assert.equal(criterionValues("*ALL"), undefined);
  assert.equal(criterionValues("*"), undefined);
});

test("filter query: MSGW", () => {
  const q = buildFilterQuery({ name: "x", status: "MSGW" }, opts);
  assert.match(q.sql, /JOB_STATUS = \?/);
  assert.deepEqual(q.bindings, ["BCH", "MSGW"]);
  assert.equal(count(q.sql), q.bindings.length);
});

test("filter query: *CURRENT user, wildcards with literal underscore", () => {
  const q = buildFilterQuery({ name: "x", user: "*CURRENT, DV_*_SFT", subsystem: "SFTDEVM*", job: "PUB_STA" }, opts);
  assert.equal(count(q.sql), q.bindings.length);
  assert.match(q.sql, /\(JOB_USER = \? OR AUTHORIZATION_NAME = \? OR JOB_USER LIKE \? ESCAPE '\\'\)/);
  assert.match(q.sql, /SUBSYSTEM LIKE \? ESCAPE/);
  assert.match(q.sql, /JOB_NAME_SHORT = \?/);
  assert.deepEqual(q.bindings, ["BCH", "SFTDEVM%", "PG_DP0326", "PG_DP0326", "DV\\_%\\_SFT", "PUB_STA"]);
});

test("filter query: no criteria lists everything but the base conditions", () => {
  const q = buildFilterQuery({ name: "all" }, { ...opts, jobTypes: [] });
  assert.match(q.sql, /WHERE JOB_NAME <> QSYS2\.JOB_NAME\n ORDER BY SUBSYSTEM/);
  assert.deepEqual(q.bindings, []);
});

test("jobs grouped by subsystem in order", () => {
  const a = { ...job("000001/U/A"), subsystem: "QBATCH" };
  const b = { ...job("000002/U/B"), subsystem: "QINTER" };
  const c = { ...job("000003/U/C"), subsystem: "QBATCH" };
  const groups = bySubsystem([a, b, c]);
  assert.deepEqual([...groups.keys()], ["QBATCH", "QINTER"]);
  assert.deepEqual(groups.get("QBATCH")!.map(j => j.name), ["A", "C"]);
});

test("reply command: QSYSOPR only, quotes doubled", () => {
  const inquiry = rowToInquiry({ SOURCE: "QSYSOPR", MESSAGE_ID: "ERR0001", MESSAGE_TEXT: "t", MESSAGE_KEY: "0000a1b2" });
  assert.equal(buildReplyCommand(inquiry, "R"), "SNDRPY MSGKEY(X'0000A1B2') MSGQ(QSYS/QSYSOPR) RPY('R') RMV(*NO)");
  assert.equal(buildReplyCommand(inquiry, "it's"), "SNDRPY MSGKEY(X'0000A1B2') MSGQ(QSYS/QSYSOPR) RPY('it''s') RMV(*NO)");
  const fromLog = rowToInquiry({ SOURCE: "JOBLOG", MESSAGE_ID: "RNQ0102", MESSAGE_KEY: "0000A1B2" });
  assert.throws(() => buildReplyCommand(fromLog, "C"));
  const badKey = rowToInquiry({ SOURCE: "QSYSOPR", MESSAGE_KEY: "XYZ" });
  assert.throws(() => buildReplyCommand(badKey, "C"));
});

test("move item", () => {
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 3, 1), ["a", "d", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c", "d"], 0, 2), ["b", "c", "a", "d"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 1, 99), ["a", "c", "b"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 5, 0), ["a", "b", "c"]);
});

test("message help: format controls become line breaks", () => {
  const help = "&N Cause . . . . . :   RPG procedure X had an error. &P -- A basing pointer was not set. &N Recovery  . . . :   Check the job log. &N Possible choices for replying to message . . . : &B D -- Obtain RPG formatted dump. &B C -- Cancel.";
  assert.equal(formatMessageHelp(help),
    "Cause . . . . . :   RPG procedure X had an error.\n    -- A basing pointer was not set.\n\nRecovery  . . . :   Check the job log.\n\nPossible choices for replying to message . . . :\n    D -- Obtain RPG formatted dump.\n    C -- Cancel.");
});

test("allowed replies from the message text", () => {
  assert.deepEqual(allowedReplies("Pointer or parameter error (C G D F)."), ["C", "G", "D", "F"]);
  assert.deepEqual(allowedReplies("Error in program (R C)"), ["R", "C"]);
  assert.deepEqual(allowedReplies("Wystąpił błąd w programie OUTATH01PG. Wciśnij R aby powtórzyć"), []);
  assert.deepEqual(allowedReplies("Value (abc) is not valid."), []);
});

test("reply: a listed reply in another case becomes the listed one", () => {
  assert.equal(normalizeReply(" c ", ["C", "G", "D", "F"]), "C");
  assert.equal(normalizeReply("R", ["C", "G", "D", "F"]), "R");
  assert.equal(normalizeReply("Tak, kontynuuj", []), "Tak, kontynuuj");
});

test("hold and release commands", () => {
  assert.equal(buildJobControlCommand("HLDJOB", "282168/dv_pub_sft/pub_sta"), "HLDJOB JOB(282168/DV_PUB_SFT/PUB_STA)");
  assert.equal(buildJobControlCommand("RLSJOB", "282168/DV_PUB_SFT/PUB_STA"), "RLSJOB JOB(282168/DV_PUB_SFT/PUB_STA)");
  assert.throws(() => buildJobControlCommand("HLDJOB", "PUB_STA; DLTLIB X"));
});

test("job log query binds the job and limits the rows", () => {
  const q = buildJobLogQuery("244388/LB_ECA/ECA_APM_ND", 501);
  assert.equal(count(q.sql), 1);
  assert.match(q.sql, /FETCH FIRST 501 ROWS ONLY/);
});

test("job log text: oldest first, commands as requests, help for errors only", () => {
  const rows = [
    { MESSAGE_TIMESTAMP: "2026-12-22 15:17:24.700495", MESSAGE_ID: "CPA0702", MESSAGE_TYPE: "INQUIRY", SEVERITY: 99,
      MESSAGE_TEXT: "CEE9901 received by procedure SYSTSKNDPC. (C D I R)",
      MESSAGE_SECOND_LEVEL_TEXT: "&N Cause . . . :   An error. &N Possible choices: &B C -- Cancel.",
      FROM_PROGRAM: "QCLXERR", FROM_INSTRUCTION: "00DA", TO_LIBRARY: "MSYSLAB", TO_PROGRAM: "SYSTSKNDPC", TO_PROCEDURE: "SYSTSKNDPC", TO_INSTRUCTION: "5900" },
    { MESSAGE_TIMESTAMP: "2026-12-22 15:17:24.448300", MESSAGE_ID: null, MESSAGE_TYPE: "REQUEST", SEVERITY: 0,
      MESSAGE_TEXT: "226 - CLRPFM FILE(MYLIB/FSTDOUT0F)", MESSAGE_SECOND_LEVEL_TEXT: null },
    { MESSAGE_TIMESTAMP: "2026-12-22 15:17:24.455858", MESSAGE_ID: "CPC3101", MESSAGE_TYPE: "COMPLETION", SEVERITY: 0,
      MESSAGE_TEXT: "Member cleared.", MESSAGE_SECOND_LEVEL_TEXT: "&N Cause: not shown" },
  ].map(rowToJobLogMessage);
  const text = formatJobLog("244388/LB_ECA/ECA_APM_ND", rows, "now", false);
  const inquiry = text.indexOf("CPA0702"), request = text.indexOf("> 226 - CLRPFM");
  assert.ok(request > 0 && inquiry > request, "oldest first");
  assert.match(text, /2026-12-22 15:17:24  CPA0702  Inquiry  sev 99/);
  assert.match(text, /\(from QCLXERR \(00DA\) · to MSYSLAB\/SYSTSKNDPC \(5900\)\)/);
  assert.match(text, /\n      Cause \. \. \. :   An error\.\n/);
  assert.match(text, /\n          C -- Cancel\./);
  assert.doesNotMatch(text, /not shown/);
});

test("end job command", () => {
  assert.equal(buildEndJobCommand("282168/dv_pub_sft/pub_sta", "*CNTRLD"), "ENDJOB JOB(282168/DV_PUB_SFT/PUB_STA) OPTION(*CNTRLD) DELAY(30)");
  assert.equal(buildEndJobCommand("282168/DV_PUB_SFT/PUB_STA", "*IMMED"), "ENDJOB JOB(282168/DV_PUB_SFT/PUB_STA) OPTION(*IMMED)");
  assert.throws(() => buildEndJobCommand("PUB_STA) OPTION(*IMMED", "*CNTRLD"));
});

const stackRows = [
  { THREAD_ID: "1", ORDINAL_POSITION: 1, ENTRY_TYPE: "OPM", PROGRAM_LIBRARY_NAME: "QSYS", PROGRAM_NAME: "QCMD", STATEMENT_IDENTIFIERS: "0000000123" },
  { THREAD_ID: "1", ORDINAL_POSITION: 1, ENTRY_TYPE: "ILE", PROGRAM_LIBRARY_NAME: "MSYSLAB", PROGRAM_NAME: "SYSTSKNDPC", PROCEDURE_NAME: "_CL_PEP", STATEMENT_IDENTIFIERS: "" },
  { THREAD_ID: "1", ORDINAL_POSITION: 2, ENTRY_TYPE: "ILE", PROGRAM_LIBRARY_NAME: "MSYSLAB", PROGRAM_NAME: "SYSTSKNDPC", MODULE_NAME: "SYSTSKNDPC", PROCEDURE_NAME: "SYSTSKNDPC", STATEMENT_IDENTIFIERS: "0000005900" },
  { THREAD_ID: "1", ORDINAL_POSITION: 3, ENTRY_TYPE: "ILE", PROGRAM_LIBRARY_NAME: "MECALAB", PROGRAM_NAME: "ECANODE0S", MODULE_NAME: "ECANODE0MG", PROCEDURE_NAME: "S_ECANODE0_RUNDFTAPP", STATEMENT_IDENTIFIERS: "0000000356" },
  { THREAD_ID: "1", ORDINAL_POSITION: 4, ENTRY_TYPE: "ILE", PROGRAM_LIBRARY_NAME: "QSYS", PROGRAM_NAME: "QMHSNDPM", STATEMENT_IDENTIFIERS: "" },
  { THREAD_ID: "1", ORDINAL_POSITION: 5, ENTRY_TYPE: "LIC", LIC_PROCEDURE_NAME: "#cfochk", STATEMENT_IDENTIFIERS: "" },
];

test("stack query: one thread or all", () => {
  assert.match(buildStackQuery("1/A/B", true).sql, /STACK_INFO\(\?, 'ALL'\)/);
  assert.match(buildStackQuery("1/A/B", false).sql, /STACK_INFO\(\?\)/);
});

test("current place: the newest call that is not IBM i's own", () => {
  const place = currentPlace(stackRows.map(rowToStackEntry))!;
  assert.equal(describePlace(place), "MECALAB/ECANODE0S ECANODE0MG S_ECANODE0_RUNDFTAPP (356)");
});

test("call stack text: newest first, system entries hidden unless asked", () => {
  const entries = stackRows.map(rowToStackEntry);
  const text = formatStack("1/A/B", entries, "now", false);
  assert.ok(text.indexOf("ECANODE0S") < text.indexOf("SYSTSKNDPC"), "newest first");
  assert.doesNotMatch(text, /QCMD|QMHSNDPM|#cfochk|_CL_PEP/);
  assert.match(text, /4 system entries hidden/);
  assert.match(text, /MECALAB\/ECANODE0S\s+ECANODE0MG\s+S_ECANODE0_RUNDFTAPP\s+356/);
  const all = formatStack("1/A/B", entries, "now", true);
  assert.match(all, /QSYS\/QCMD/);
  assert.match(all, /#cfochk/);
});

test("spool list: one job first, all output queues as fallback; both column namings", () => {
  const qs = buildSpoolListQueries("244388/LB_ECA/ECA_APM_ND");
  assert.match(qs[0].sql, /SPOOLED_FILE_INFO\(JOB_NAME => \?\)/);
  assert.match(qs[1].sql, /OUTPUT_QUEUE_ENTRIES WHERE JOB_NAME = \?/);
  const a = rowToSpooledFile({ SPOOLED_FILE_NAME: "QPPGMDMP", SPOOLED_FILE_NUMBER: 2, TOTAL_PAGES: 3, CREATION_TIMESTAMP: "2026-12-27 12:04:01.123", OUTPUT_QUEUE_LIBRARY: "QUSRSYS", OUTPUT_QUEUE: "QEZDEBUG" });
  const b = rowToSpooledFile({ SPOOLED_FILE_NAME: "QPJOBLOG", FILE_NUMBER: 3, TOTAL_PAGES: 1, CREATE_TIMESTAMP: "2026-12-27 12:04:05.000", OUTPUT_QUEUE_LIBRARY_NAME: "QUSRSYS", OUTPUT_QUEUE_NAME: "QEZJOBLOG", USER_DATA: "ECA_APM_ND", STATUS: "READY" });
  assert.equal(a.number, "2");
  assert.equal(a.outputQueue, "QUSRSYS/QEZDEBUG");
  assert.deepEqual(newestSpoolsFirst([a, b]).map(f => f.name), ["QPJOBLOG", "QPPGMDMP"]);
  assert.deepEqual(describeSpool(a), { label: "QPPGMDMP", description: "#2 · 3 pages · 2026-12-27 12:04:01", detail: "QUSRSYS/QEZDEBUG" });
});

test("spool data query and text", () => {
  const q = buildSpoolDataQuery("1/A/B", "QPPGMDMP", "2", 10001);
  assert.equal(count(q.sql), q.bindings.length);
  assert.deepEqual(q.bindings, ["1/A/B", "QPPGMDMP", "2"]);
  assert.equal(formatSpool(["line 1   ", "line 2"], false), "line 1\nline 2\n");
  assert.match(formatSpool(["a"], true), /^a\n\n\[Job Debug: only the first 1 lines are shown; .*jobDebug\.spoolLines.*\]\n$/);
});

test("recently ended jobs: query, rows, error state, times", () => {
  const q = buildEndedQuery({ user: "PG_DP0326", hours: 24, limit: 50 });
  assert.equal(count(q.sql), q.bindings.length);
  assert.match(q.sql, /JOB_STATUS_FILTER => '\*OUTQ'/);
  assert.match(q.sql, /ORDER BY JOB_END_TIME DESC/);
  const j = rowToEndedJob({ JOB_NAME: "289470/PG_DP0326/SFTDFTJOBD", JOB_TYPE: "BCH", JOB_END_TIME: "2026-12-27 12:04:01.123456", COMPLETION_STATUS: "ABNORMAL", JOB_END_SEVERITY: 40 });
  assert.deepEqual([j.number, j.user, j.name, j.severity], ["289470", "PG_DP0326", "SFTDFTJOBD", "40"]);
  assert.equal(endedInError(j), true);
  assert.equal(endedInError({ ...j, completion: "NORMAL" }), false);
  assert.equal(endedInError({ ...j, completion: "", severity: "0" }), false);
  assert.equal(shortTime(j.ended, "2026-12-27"), "12:04:01");
  assert.equal(shortTime(j.ended, "2026-12-26"), "2026-12-27 12:04:01");
  assert.equal(applyJobSettings([j, { ...j, name: "QZSHSH" }], ["BCH"], ["qzshsh"]).length, 1);
  assert.deepEqual(applyJobSettings([j, { ...j, name: "QZDASOINIT", type: "PJ" }], ["BCH", "INT"], []).map(x => x.name), ["SFTDFTJOBD"]);
});
