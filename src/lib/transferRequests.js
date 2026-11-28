export const TRANSFER_REQUEST_MODULE = "Transfer Request";
export const TRANSFER_DECISION_MODULE = "Transfer Decision";
export const TRANSFER_NOTIF_PREFIX = "Transfer request:";

// Ticket statuses that can be reassigned: open, in progress, transferred
export const TRANSFERABLE_STATUSES = ["pending", "in_progress", "transferred"];

export const buildRequestDescription = (office, reason) =>
  `To: ${office.office_name} [#${office.office_id}] | Reason: ${reason}`;

export const buildDecisionDescription = (requestLogId, approved) =>
  `Request #${requestLogId}: ${approved ? "approved" : "declined"}`;

/**
 * Turns raw logs (newest first) into transfer requests.
 * decision = null (pending) | "approved" | "declined"
 */
export function buildTransferRequests(logs = []) {
  const decisions = new Map();
  logs
    .filter((l) => l.module === TRANSFER_DECISION_MODULE)
    .forEach((l) => {
      const m = /Request #(\d+): (approved|declined)/.exec(l.description || "");
      if (m) decisions.set(Number(m[1]), m[2]);
    });

  const latestPerTicket = new Map();
  const requests = [];

  logs
    .filter((l) => l.module === TRANSFER_REQUEST_MODULE && l.ticket_id)
    .forEach((l) => {
      const m = /To: (.*) \[#(\d+)\] \| Reason: ([\s\S]*)/.exec(l.description || "");
      if (!m) return;
      const request = {
        log_id: l.log_id,
        ticket_id: l.ticket_id,
        office_id: l.office_id,
        user_id: l.user_id,
        requesterName: l.profiles?.name || "Staff",
        targetOfficeName: m[1],
        targetOfficeId: Number(m[2]),
        reason: m[3],
        created_at: l.created_at,
        decision: decisions.get(l.log_id) || null,
      };
      // logs are newest-first, so the first one seen per ticket is the latest
      if (!latestPerTicket.has(l.ticket_id)) latestPerTicket.set(l.ticket_id, l.log_id);
      requests.push(request);
    });

  // Drop older requests that were never decided but got replaced by a newer one
  return requests.filter(
    (r) => r.decision || latestPerTicket.get(r.ticket_id) === r.log_id
  );
}

/* ---- AI label -> office matching ---- */
const normalizeName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
const OFFICE_LABEL_ALIASES = {
  gs: ["graduatestudies"],
  guidanceoffice: ["guidance"],
  humanresource: ["hr", "humanresources"],
};

export function findOfficeByLabel(label, offices) {
  const key = normalizeName(label);
  if (!key) return null;
  const candidates = [key, ...(OFFICE_LABEL_ALIASES[key] || [])];
  return (
    offices.find((o) => candidates.includes(normalizeName(o.office_name))) ||
    offices.find((o) => {
      const n = normalizeName(o.office_name);
      return candidates.some((c) => c.length >= 4 && (n.includes(c) || c.includes(n)));
    }) ||
    null
  );
}