import { C4iConnection } from "./c4i";
import { Inquiry, buildInquiryQueries, rowToInquiry } from "./jobs";

/**
 * The message a job in MSGW waits on: from QSYSOPR first (where batch jobs send their inquiries,
 * and where it can be answered), then from the job log. Undefined when none can be read.
 */
export async function fetchInquiry(connection: C4iConnection, jobId: string): Promise<Inquiry | undefined> {
  for (const q of buildInquiryQueries(jobId)) {
    try {
      const [row] = await connection.runSQL(q.sql, { bindings: q.bindings });
      if (row) return rowToInquiry(row);
    } catch {
      // No authority to the queue or job log, or an older system: try the next place.
    }
  }
  return undefined;
}

export const inquirySummary = (inquiry: Inquiry) => `${inquiry.id} ${inquiry.text}`.trim();
