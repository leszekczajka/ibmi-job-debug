import { test } from "node:test";
import * as assert from "node:assert/strict";
import { ActiveJob, addRecent, buildInquiryQueries, buildJobQuery, groupJobs, parseJobId, rowToJob } from "../src/jobs";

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
