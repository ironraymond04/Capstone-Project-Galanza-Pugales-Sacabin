import { useEffect, useRef, useState } from "react";
import Sidebar from "../components/Sidebar";
import useIsMobile from "../hooks/useIsMobile";
import { useAuth } from "../context/AuthContext";
import { supabase } from "../lib/supabaseClient";
import { applyStoredReadNotifications, clearStoredReadNotification, storeReadNotification } from "../lib/notificationReadState";
import "../styles/theme.css";
import TicketThread from "../components/TicketThread";
import TicketResponses from "../components/TicketResponses";
import { otherPredictedOffices } from "../lib/offices";
import { suggestTransferOffice } from "../lib/ai";
import {
  TRANSFER_REQUEST_MODULE,
  TRANSFER_NOTIF_PREFIX,
  TRANSFERABLE_STATUSES,
  buildRequestDescription,
  buildTransferRequests,
  findOfficeByLabel,
} from "../lib/transferRequests";

const NAV_ITEMS = [
  { id: "overview", label: "Dashboard", icon: "•" },
  { id: "reports", label: "View Submitted Tickets", icon: "•" },
  { id: "logs", label: "View Activity Logs", icon: "•" },
  { id: "status", label: "Update Ticket Status", icon: "•" },
  { id: "routed", label: "Receive Routed Ticket", icon: "•" },
  { id: "assignment", label: "Request Ticket Reassignment", icon: "•" },
  { id: "priority", label: "Ticket Priority View", icon: "•" },
  { id: "notifications", label: "Notifications", icon: "•", code: "notif" },
];

const ACTIVITY_TYPES = ["All Activities", "Ticket Assigned", "Ticket Updated", "Ticket Transferred", "Ticket Resolved", "ML Routing", "Staff Response", "Transfer Request", "Transfer Decision"];

/* ---------------- helpers ---------------- */

function formatTicketCode(ticketId) {
  return `TCK-${String(ticketId).padStart(4, "0")}`;
}

function toDisplayStatus(status) {
  const map = { pending: "Open", in_progress: "In Progress", resolved: "Resolved", closed: "Closed", transferred: "Transferred" };
  return map[status] || status;
}

function toDisplayPriority(priority) {
  const map = { low: "Low", medium: "Medium", high: "High" };
  return map[priority] || "Medium";
}

function timeAgo(dateStr) {
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function getStoredFeedItemIds(storageKey) {
  try {
    return new Set(JSON.parse(localStorage.getItem(storageKey) || "[]"));
  } catch (error) {
    console.error("load saved staff notification state error:", error);
    return new Set();
  }
}

export default function StaffDashboard() {
  const { session, profile } = useAuth();
  const [active, setActive] = useState(
  () => sessionStorage.getItem("chd-staff-active-tab") || "overview"
  );
  const [focusTicketId, setFocusTicketId] = useState(null);
  const isMobile = useIsMobile();
  const readFeedStorageKey = `chd-staff-read-feed-${session?.user?.id || "guest"}`;
  const [readFeedItemIds, setReadFeedItemIds] = useState(() => getStoredFeedItemIds(readFeedStorageKey));

  const [queue, setQueue] = useState([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [notifLoading, setNotifLoading] = useState(true);
  const [surveys, setSurveys] = useState([]);
  const [surveysLoading, setSurveysLoading] = useState(true);

  // Active office (overrides profile.office_id once the staff member switches)
  const [activeOfficeId, setActiveOfficeId] = useState(profile?.office_id ?? null);
  const [assignedOffices, setAssignedOffices] = useState([]);
  const [switchingOffice, setSwitchingOffice] = useState(false);

  const officeId = activeOfficeId;

  // Keep the selected office in sync when the auth profile loads or changes.
  useEffect(() => {
    setActiveOfficeId(profile?.office_id ?? null);
  }, [profile?.office_id]);

  useEffect(() => {
    sessionStorage.setItem("chd-staff-active-tab", active);
  }, [active]);

  async function loadQueue() {
    if (!officeId) return;
    setQueueLoading(true);
    const { data, error } = await supabase
      .from("tickets")
      .select("*, profiles:profiles!tickets_user_id_fkey(name), offices:offices!tickets_assigned_office_fkey(office_name)")
      .eq("assigned_office", officeId)
      .order("created_at", { ascending: false });
    if (error) console.error("loadQueue error:", error);
    if (!error) setQueue(data || []);
    setQueueLoading(false);
  }

  async function loadLogs() {
    if (!officeId) return;
    setLogsLoading(true);
    const { data, error } = await supabase
      .from("logs")
      .select("*, tickets(ticket_id, concern_text)")
      .eq("office_id", officeId)
      .order("created_at", { ascending: false });
    if (error) console.error("loadLogs error:", error);
    if (!error) setLogs(data || []);
    setLogsLoading(false);
  }

  async function loadNotifications() {
    if (!session?.user?.id) return;
    setNotifLoading(true);
    const { data, error } = await supabase
      .from("notifications")
      .select("*")
      .eq("user_id", session.user.id)
      .order("created_at", { ascending: false });
    if (error) console.error("loadNotifications error:", error);
    if (!error) setNotifications(applyStoredReadNotifications(data, session.user.id));
    setNotifLoading(false);
  }

  async function loadSurveys() {
    if (!officeId) return;
    setSurveysLoading(true);
    const { data, error } = await supabase
      .from("survey_responses")
      .select("*, tickets!inner(ticket_id, concern_text, assigned_office), profiles:profiles!survey_responses_user_id_fkey(name)")
      .eq("tickets.assigned_office", officeId)
      .order("submitted_at", { ascending: false });
    if (error) console.error("loadSurveys error:", error);
    if (!error) setSurveys(data || []);
    setSurveysLoading(false);
  }

async function loadAssignedOffices() {
  if (!session?.user?.id) return;

  // Offices the user heads, plus the office they were added to as a staff member
  const filters = [`head_user_id.eq.${session.user.id}`];
  if (profile?.office_id) filters.push(`office_id.eq.${profile.office_id}`);

  const { data, error } = await supabase
    .from("offices")
    .select("office_id, office_name")
    .or(filters.join(","))
    .order("office_name");
  if (error) console.error("loadAssignedOffices error:", error);
  if (!error) setAssignedOffices(data || []);
}

async function handleSwitchOffice(newOfficeId) {
  if (!session?.user?.id || newOfficeId === activeOfficeId) return;
  setSwitchingOffice(true);
  const { error } = await supabase
    .from("profiles")
    .update({ office_id: newOfficeId })
    .eq("user_id", session.user.id);
  if (error) {
    console.error("handleSwitchOffice error:", error);
  } else {
    setActiveOfficeId(newOfficeId);
  }
  setSwitchingOffice(false);
}

  useEffect(() => {
    loadQueue();
    loadLogs();
    loadNotifications();
    loadSurveys();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [officeId, session?.user?.id]);

  useEffect(() => {
    loadAssignedOffices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id, profile?.office_id]);

  const handleViewTicket = (ticketId) => {
    setFocusTicketId(ticketId);
    setActive("reports");
  };

  const handlePageSelect = (page) => {
    if (page !== "reports") setFocusTicketId(null);
    if (page === "notifications") {
      loadLogs();
      loadNotifications();
    }
    setActive(page);
  };

  const unreadCount =
    notifications.filter((n) => !n.is_read).length +
    queue.filter((ticket) => !readFeedItemIds.has(`ticket-${ticket.ticket_id}`)).length +
    logs.filter((entry) => !readFeedItemIds.has(`activity-${entry.log_id}`)).length;

  return (
    <div className="chd-app-shell" style={{ flexDirection: isMobile ? "column" : "row" }}>
      <Sidebar
        role="Faculty & Staff"
        userName={profile?.name || "Guest User"}
        items={NAV_ITEMS}
        activeId={active}
        onSelect={handlePageSelect}
        notifCount={unreadCount}
      />
      <div className="chd-main" style={isMobile ? { marginLeft: 0, width: "100%" } : undefined}>
        <div style={{ display: "flex", justifyContent: "flex-end", padding: isMobile ? "14px 14px 0" : "20px 26px 0" }}>
          <OfficeSwitcher
            offices={assignedOffices}
            activeOfficeId={activeOfficeId}
            onSwitch={handleSwitchOffice}
            switching={switchingOffice}
          />
        </div>
        <div className="chd-content" style={isMobile ? { padding: "16px 14px" } : undefined}>
          {active === "overview" && (
            <Overview
              queue={queue}
              loading={queueLoading}
              profile={profile}
              officeId={officeId}
              onLogged={loadLogs}
              onUpdated={loadQueue}
            />

          )}
          {active === "reports" && (
            <Reports
              queue={queue}
              loading={queueLoading}
              focusTicket={queue.find((ticket) => ticket.ticket_id === focusTicketId)}
              onClearFocus={() => setFocusTicketId(null)}
              onLogged={loadLogs}
              onUpdated={loadQueue}
            />
          )}
          {active === "logs" && <ActivityLogs logs={logs} loading={logsLoading} onViewTicket={handleViewTicket} />}
          {active === "status" && <UpdateStatus queue={queue} loading={queueLoading} onUpdated={loadQueue} onLogged={loadLogs} />}
          {active === "routed" && (<RoutedTickets queue={queue} logs={logs} loading={queueLoading} staffUserId={session?.user?.id} officeId={officeId} onLogged={loadLogs}/>)}
          {active === "assignment" && (
  <AutoAssignment
    queue={queue}
    logs={logs}
    loading={queueLoading || logsLoading}
    staffUserId={session?.user?.id}
    officeId={officeId}
    onLogged={loadLogs}
  />
)}
          {active === "priority" && <PriorityView queue={queue} loading={queueLoading} />}
          {active === "notifications" && (
            <Notifications
              userId={session?.user?.id}
              notifications={notifications}
              loading={notifLoading}
              onRead={loadNotifications}
              tickets={queue}
              ticketsLoading={queueLoading}
              logs={logs}
              logsLoading={logsLoading}
              hasOffice={Boolean(officeId)}
              surveys={surveys}
              surveysLoading={surveysLoading}
              readFeedStorageKey={readFeedStorageKey}
              readFeedItemIds={readFeedItemIds}
              setReadFeedItemIds={setReadFeedItemIds}
              onLogged={loadLogs}
              onUpdated={loadQueue}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ---------------- office switcher ---------------- */

function OfficeSwitcher({ offices, activeOfficeId, onSwitch, switching }) {
  const [open, setOpen] = useState(false);
  const activeOffice = offices.find((o) => o.office_id === activeOfficeId);

  return (
    <div style={{ position: "relative" }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={switching}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 14px",
          fontSize: 13,
          fontWeight: 600,
          borderRadius: 8,
          border: "1.5px solid var(--line)",
          background: "#fff",
          cursor: switching ? "not-allowed" : "pointer",
          opacity: switching ? 0.7 : 1,
        }}
      >
        Your Office: {activeOffice?.code || activeOffice?.office_name || "—"}
        <span style={{ fontSize: 10 }}>▾</span>
      </button>

      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: "fixed", inset: 0, zIndex: 999 }} />
          <div
            style={{
              position: "absolute",
              top: "calc(100% + 6px)",
              right: 0,
              zIndex: 1000,
              background: "#fff",
              border: "1px solid var(--line)",
              borderRadius: 8,
              boxShadow: "0 8px 24px rgba(0,0,0,0.12)",
              minWidth: 200,
              overflow: "hidden",
            }}
          >
            {offices.length === 0 ? (
              <div style={{ padding: "12px 14px", fontSize: 13, color: "var(--ink-soft)" }}>
                No offices assigned yet.
              </div>
            ) : (
              offices.map((o) => (
                <button
                  key={o.office_id}
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    if (o.office_id !== activeOfficeId) onSwitch(o.office_id);
                  }}
                  style={{
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "10px 14px",
                    fontSize: 13,
                    border: "none",
                    background: o.office_id === activeOfficeId ? "var(--surface, #f5f0ec)" : "transparent",
                    cursor: "pointer",
                  }}
                >
                  {o.code ? `[${o.code}] ` : ""}{o.office_name}
                </button>
              ))
            )}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------------- shared bits ---------------- */

function PageHeader({ title, subtitle }) {
  const isMobile = useIsMobile();
  return (
    <div style={{ marginBottom: isMobile ? 18 : 26 }}>
      <h1 style={{ fontSize: isMobile ? 22 : 28, marginTop: 6 }}>{title}</h1>
      {subtitle && <p style={{ fontSize: 14 }}>{subtitle}</p>}
    </div>
  );
}

function StatusBadge({ status }) {
  const map = { Open: "badge-open", "In Progress": "badge-progress", Resolved: "badge-resolved", Closed: "badge-resolved", Transferred: "badge-transferred" };
  return <span className={`badge ${map[status] || "badge-open"}`}>{status}</span>;
}

function PriorityDot({ level }) {
  const color = level === "High" ? "var(--danger)" : level === "Medium" ? "var(--warning)" : "var(--success)";
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
      <span style={{ width: 8, height: 8, borderRadius: "50%", background: color }} />
      {level}
    </span>
  );
}

function ConfidenceMeter({ pct }) {
  if (pct == null) return <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>Not yet classified</span>;
  return (
    <div className="ai-meter">
      <div className="ai-meter-ring" style={{ "--pct": pct }}>{pct}%</div>
    </div>
  );
}

function StarRating({ rating }) {
  return (
    <span style={{ color: "var(--warning, #b8860b)", fontSize: 14, letterSpacing: 1 }}>
      {"★".repeat(rating)}{"☆".repeat(5 - rating)}
    </span>
  );
}

function TableScroll({ children }) {
  return <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>{children}</div>;
}

const NOTIFICATIONS_PER_PAGE = 15;
const LOGS_PER_PAGE = 15;

function usePagination(items, pageSize = NOTIFICATIONS_PER_PAGE) {
  const [page, setPage] = useState(1);
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * pageSize;
  return {
    pageItems: items.slice(startIndex, startIndex + pageSize),
    currentPage,
    totalPages,
    startIndex,
    pageSize,
    total: items.length,
    setPage,
  };
}

function Pagination({ pg, noun = "item" }) {
  const isMobile = useIsMobile();
  const { currentPage, totalPages, startIndex, pageSize, total, setPage } = pg;

  const windowSize = isMobile ? 3 : 5;
  let windowStart = Math.max(1, currentPage - Math.floor(windowSize / 2));
  const windowEnd = Math.min(totalPages, windowStart + windowSize - 1);
  windowStart = Math.max(1, windowEnd - windowSize + 1);
  const pageNumbers = [];
  for (let n = windowStart; n <= windowEnd; n++) pageNumbers.push(n);

  const btnStyle = (disabled, isActive) => ({
    minWidth: 34,
    padding: "6px 10px",
    fontSize: 13,
    borderRadius: 6,
    border: "1.5px solid var(--line)",
    background: isActive ? "var(--primary, #6b1d2c)" : "transparent",
    color: isActive ? "#fff" : "inherit",
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
  });

  return (
    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, paddingTop: 14, marginTop: 6, borderTop: "1px solid var(--line)" }}>
      <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>
        Showing {startIndex + 1}–{Math.min(startIndex + pageSize, total)} of {total} {noun}{total === 1 ? "" : "s"}
      </span>
      {totalPages > 1 && (
        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <button type="button" onClick={() => setPage(currentPage - 1)} disabled={currentPage === 1} style={btnStyle(currentPage === 1, false)}>Prev</button>
          {windowStart > 1 && (
            <>
              <button type="button" onClick={() => setPage(1)} style={btnStyle(false, false)}>1</button>
              {windowStart > 2 && <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>…</span>}
            </>
          )}
          {pageNumbers.map((n) => (
            <button key={n} type="button" onClick={() => setPage(n)} aria-current={n === currentPage ? "page" : undefined} style={btnStyle(false, n === currentPage)}>
              {n}
            </button>
          ))}
          {windowEnd < totalPages && (
            <>
              {windowEnd < totalPages - 1 && <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>…</span>}
              <button type="button" onClick={() => setPage(totalPages)} style={btnStyle(false, false)}>{totalPages}</button>
            </>
          )}
          <button type="button" onClick={() => setPage(currentPage + 1)} disabled={currentPage === totalPages} style={btnStyle(currentPage === totalPages, false)}>Next</button>
        </div>
      )}
    </div>
  );
}

/* ---------------- sections ---------------- */

function StatusFilterDropdown({ value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  // Close when clicking outside or pressing Escape
  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current = options.find((o) => o.value === value) || options[0];

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button"
        className="btn btn-ghost"
        style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        Filter by: {current.label} ▾
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label="Filter tickets by status"
          style={{
            position: "absolute",
            top: "100%",
            right: 0,
            marginTop: 4,
            minWidth: 190,
            padding: 4,
            listStyle: "none",
            background: "var(--surface, #fff)",
            border: "1px solid var(--line)",
            borderRadius: 6,
            boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
            zIndex: 20,
          }}
        >
          {options.map((o) => (
            <li key={o.value} role="option" aria-selected={value === o.value}>
              <button
                type="button"
                onClick={() => { onChange(o.value); setOpen(false); }}
                style={{
                  width: "100%",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "8px 10px",
                  background: value === o.value ? "var(--maroon-050)" : "transparent",
                  color: "var(--ink)",
                  fontWeight: value === o.value ? 700 : 400,
                  fontSize: 13,
                  borderRadius: 4,
                  textAlign: "left",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                <span>{o.label}</span>
                <span style={{ color: "var(--ink-soft)" }}>{o.count}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const STATUS_FILTERS = [
  { value: "all", label: "All" },
  { value: "pending", label: "Open" },
  { value: "in_progress", label: "In Progress" },
  { value: "transferred", label: "Transferred" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];

function Overview({ queue, loading, profile, officeId, onLogged, onUpdated }) {
  const isMobile = useIsMobile();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [modalTicket, setModalTicket] = useState(null);

  // Search by ticket no. (accepts "TCK-0012", "tck0012", "0012" or "12")
  const query = search.trim().toLowerCase();
  const queryDigits = query.replace(/\D/g, "");
  const matchesSearch = (t) => {
    if (!query) return true;
    const code = formatTicketCode(t.ticket_id).toLowerCase();
    return code.includes(query) || Boolean(queryDigits && String(t.ticket_id).includes(queryDigits));
  };

  const filtered = queue.filter(
    (t) => (statusFilter === "all" || t.status === statusFilter) && matchesSearch(t)
  );

  // Hooks must run before the early return below
  const pg = usePagination(filtered, TICKETS_PER_PAGE);

  if (!officeId) {
    return (
      <>
        <PageHeader title={`Good day, ${profile?.name || "there"}`} subtitle="Your account isn't linked to an office yet." />
        <div className="card">
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>
            No office is assigned to your profile, so no tickets can be routed to you. Ask an admin to add you to an office in Manage Offices.
          </p>
        </div>
      </>
    );
  }

  const now = new Date();
  const weekAgo = new Date(now - 7 * 864e5);

  const stats = [
    { label: "Assigned to you", value: queue.filter((t) => t.status !== "resolved" && t.status !== "closed").length },
    { label: "High priority", value: queue.filter((t) => t.priority === "high").length },
    { label: "Resolved this week", value: queue.filter((t) => t.status === "resolved" && t.resolved_at && new Date(t.resolved_at) >= weekAgo).length },
  ];

  const countFor = (value) =>
    value === "all" ? queue.length : queue.filter((t) => t.status === value).length;

  const filtersActive = Boolean(search) || statusFilter !== "all";
  const activeStatusLabel = STATUS_FILTERS.find((f) => f.value === statusFilter)?.label || "";

  return (
    <>
      <PageHeader title={`Good day, ${profile?.name || "there"}`} subtitle="Here's your current ticket queue at the moment." />
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(3, 1fr)", gap: isMobile ? 10 : 16, marginBottom: isMobile ? 20 : 28 }}>
        {stats.map((s) => (
          <div key={s.label} className="card">
            <div style={{ fontSize: 28, fontFamily: "var(--font-display)" }}>{s.value}</div>
            <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>{s.label}</div>
          </div>
        ))}
      </div>
      <div className="card">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>Your queue</h3>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center", flex: "1 1 360px", justifyContent: "flex-end", minWidth: 0 }}>
            <StatusFilterDropdown
              value={statusFilter}
              options={STATUS_FILTERS.map((f) => ({ ...f, count: countFor(f.value) }))}
              onChange={(v) => {
                setStatusFilter(v);
                pg.setPage(1);
              }}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                pg.setPage(1);
              }}
              placeholder="Search by ticket no. (e.g. TCK-0012 or 12)"
              aria-label="Search tickets by ticket number"
              style={{ flex: "1 1 220px", minWidth: 0, maxWidth: 360, padding: "9px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontSize: 14, fontFamily: "inherit", background: "#fff", boxSizing: "border-box" }}
            />
            {filtersActive && (
              <button
                type="button"
                onClick={() => {
                  setSearch("");
                  setStatusFilter("all");
                  pg.setPage(1);
                }}
                style={{ padding: "8px 14px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer", whiteSpace: "nowrap" }}
              >
                Clear
              </button>
            )}
          </div>
        </div>

        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : queue.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets assigned to your office yet.</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>
            {search.trim()
              ? `No tickets match "${search.trim()}"${statusFilter !== "all" ? ` in ${activeStatusLabel}` : ""}.`
              : `No ${activeStatusLabel.toLowerCase()} tickets found.`}
          </p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead><tr><th>Ticket</th><th>Concern</th><th>Priority</th><th>Status</th></tr></thead>
                <tbody>
                  {pg.pageItems.map((t) => (
                    <tr
                      key={t.ticket_id}
                      onClick={() => setModalTicket(t)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setModalTicket(t);
                        }
                      }}
                      tabIndex={0}
                      aria-label={`View details for ${formatTicketCode(t.ticket_id)}`}
                      style={{ cursor: "pointer" }}
                    >
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.concern_text.slice(0, 50)}{t.concern_text.length > 50 ? "..." : ""}</td>
                      <td><PriorityDot level={toDisplayPriority(t.priority)} /></td>
                      <td><StatusBadge status={toDisplayStatus(t.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <Pagination pg={pg} noun="ticket" />
          </>
        )}
      </div>

      {modalTicket && (
        <TicketDetailModal
          ticket={queue.find((t) => t.ticket_id === modalTicket.ticket_id) || modalTicket}
          onClose={() => setModalTicket(null)}
          allowRespond
          onLogged={onLogged}
          onUpdated={onUpdated}
        />
      )}
    </>
  );
}

const TICKETS_PER_PAGE = 15;

function Reports({ queue, loading, focusTicket, onClearFocus, onLogged, onUpdated }) {
  const isMobile = useIsMobile();
  const [modalTicket, setModalTicket] = useState(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const visibleModalTicket = modalTicket || focusTicket;

  const totalHandled = queue.filter((t) => t.status === "resolved" || t.status === "closed").length;
  const resolvedWithTimes = queue.filter((t) => t.resolved_at);
  const avgResolutionHrs =
    resolvedWithTimes.length > 0
      ? (resolvedWithTimes.reduce((sum, t) => sum + (new Date(t.resolved_at) - new Date(t.created_at)) / 36e5, 0) / resolvedWithTimes.length).toFixed(1)
      : "—";

  // Search by ticket no. (accepts "TCK-0012", "tck0012", "0012" or "12")
  const query = search.trim().toLowerCase();
  const queryDigits = query.replace(/\D/g, "");
  const matchesSearch = (t) => {
    if (!query) return true;
    const code = formatTicketCode(t.ticket_id).toLowerCase();
    return code.includes(query) || Boolean(queryDigits && String(t.ticket_id).includes(queryDigits));
  };

  const filtered = queue.filter(
    (t) => (statusFilter === "all" || t.status === statusFilter) && matchesSearch(t)
  );

  const pg = usePagination(filtered, TICKETS_PER_PAGE);

  const countFor = (value) =>
    value === "all" ? queue.length : queue.filter((t) => t.status === value).length;

  const filtersActive = Boolean(search) || statusFilter !== "all";
  const activeStatusLabel = STATUS_FILTERS.find((f) => f.value === statusFilter)?.label || "";

  return (
    <>
      <PageHeader title="Submitted Tickets" subtitle="This section provides an overview of the submitted tickets." />
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)", gap: 16, marginBottom: 20 }}>
        <div className="card"><div style={{ fontSize: 24, fontFamily: "var(--font-display)" }}>{totalHandled}</div><div style={{ fontSize: 13, color: "var(--ink-soft)" }}>Total handled</div></div>
        <div className="card"><div style={{ fontSize: 24, fontFamily: "var(--font-display)" }}>{avgResolutionHrs === "—" ? "—" : `${avgResolutionHrs}h`}</div><div style={{ fontSize: 13, color: "var(--ink-soft)" }}>Avg. resolution time</div></div>
        <div className="card"><div style={{ fontSize: 24, fontFamily: "var(--font-display)" }}>—</div><div style={{ fontSize: 13, color: "var(--ink-soft)" }}>Satisfaction score</div></div>
      </div>

      {/* Filter + search bar */}
      <div className="card" style={{ marginBottom: 20, padding: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
          <StatusFilterDropdown
            value={statusFilter}
            options={STATUS_FILTERS.map((f) => ({ ...f, count: countFor(f.value) }))}
            onChange={(v) => {
              setStatusFilter(v);
              pg.setPage(1);
            }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              pg.setPage(1);
            }}
            placeholder="Search by ticket no. (e.g. TCK-0012 or 12)"
            aria-label="Search tickets by ticket number"
            style={{ flex: "1 1 220px", minWidth: 0, padding: "9px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontSize: 14, fontFamily: "inherit", background: "#fff", boxSizing: "border-box" }}
          />
          {filtersActive && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setStatusFilter("all");
                pg.setPage(1);
              }}
              style={{ padding: "8px 14px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer", whiteSpace: "nowrap" }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="card">
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : queue.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets yet.</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>
            {search.trim()
              ? `No tickets match "${search.trim()}"${statusFilter !== "all" ? ` in ${activeStatusLabel}` : ""}.`
              : `No ${activeStatusLabel.toLowerCase()} tickets found.`}
          </p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead><tr><th>Ticket</th><th>Student</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {pg.pageItems.map((t) => (
                    <tr key={t.ticket_id} onClick={() => setModalTicket(t)} style={{ cursor: "pointer" }}>
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.profiles?.name || "Unknown"}</td>
                      <td><StatusBadge status={toDisplayStatus(t.status)} /></td>
                      <td>
                        <button
                          onClick={(e) => { e.stopPropagation(); setModalTicket(t); }}
                          style={{ padding: "5px 12px", fontSize: 12.5, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer" }}
                        >
                          View
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <Pagination pg={pg} noun="ticket" />
          </>
        )}
      </div>

      {visibleModalTicket && (
  <TicketDetailModal
    ticket={queue.find((t) => t.ticket_id === visibleModalTicket.ticket_id) || visibleModalTicket}
    onClose={() => {
      setModalTicket(null);
      onClearFocus();
    }}
    allowRespond
    onLogged={onLogged}
    onUpdated={onUpdated}
  />
)}
    </>
  );
}

function TicketDetailModal({ ticket: ticketProp, onClose, allowRespond = false, onLogged, onUpdated }) {
  const { session, profile } = useAuth();
  const [responseSubmitted, setResponseSubmitted] = useState(false);
  const [showRespond, setShowRespond] = useState(false);
  const [responsesVersion, setResponsesVersion] = useState(0);
  const [resolvedAt, setResolvedAt] = useState(null);

  // Show "Resolved" immediately after responding, before the queue reloads
  const ticket = resolvedAt
    ? { ...ticketProp, status: "resolved", resolved_at: resolvedAt }
    : ticketProp;

  // Respond is only available while the ticket is still active
  const canRespond = allowRespond && !["resolved", "closed"].includes(ticket.status);

  const rows = [
    { label: "Ticket ID", value: formatTicketCode(ticket.ticket_id) },
    { label: "Submitted by", value: ticket.profiles?.name || "Unknown" },
    ...(ticket.assigned_office ? [{ label: "Assigned office", value: ticket.offices?.office_name || "Unknown" }] : []),
    { label: "Priority", value: <PriorityDot level={toDisplayPriority(ticket.priority)} /> },
    { label: "Status", value: <StatusBadge status={toDisplayStatus(ticket.status)} /> },
    { label: "AI confidence", value: ticket.classification_confidence != null ? `${ticket.classification_confidence}%` : "Not yet classified" },
    ...(otherPredictedOffices(ticket).length
      ? [{ label: "Also predicted", value: otherPredictedOffices(ticket).join(", ") }]
      : []),
    { label: "Concern", value: ticket.concern_text },
    ...(ticket.created_at ? [{ label: "Submitted", value: new Date(ticket.created_at).toLocaleString() }] : []),
    ...(ticket.resolved_at ? [{ label: "Resolved", value: new Date(ticket.resolved_at).toLocaleString() }] : []),
  ];

  return (
    <>
      <div role="dialog" aria-modal="true" onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
        <div onClick={(e) => e.stopPropagation()} className="card ticket-conversation-modal" style={{ background: "#fff" }}>
          <div className="ticket-detail-header">{formatTicketCode(ticket.ticket_id)}</div>
          <div className="ticket-conversation-layout">
            <div className="ticket-modal-details">
              {rows.map((r, i) => (
                <div key={r.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "10px 0", borderBottom: i < rows.length - 1 ? "1px solid var(--line)" : "none" }}>
                  <span style={{ fontSize: 13, color: "var(--ink-soft)", flexShrink: 0 }}>{r.label}</span>
                  <span style={{ fontSize: 14, textAlign: "right" }}>{r.value}</span>
                </div>
              ))}
              <TicketResponses
                ticket={ticket}
                refreshKey={responsesVersion}
                onRespond={canRespond ? () => setShowRespond(true) : undefined}
              />
            </div>

            <TicketThread
              ticket={ticket}
              currentUserId={session?.user?.id}
              role="staff"
              officeId={ticket.assigned_office || null}
              allowReply={true}
              profileName={profile?.name || "You"}
              onReplySent={() => setResponseSubmitted(true)}
            />
          </div>

          <div className="ticket-detail-actions">
            <button onClick={onClose} style={{ padding: "8px 16px", fontSize: 13, borderRadius: 6, border: "none", background: "var(--primary, #6b1d2c)", color: "#fff", cursor: "pointer" }}>Close</button>
          </div>
        </div>
      </div>
      {responseSubmitted && (
        <div className="ticket-modal-overlay" onClick={() => setResponseSubmitted(false)}>
          <div
            className="ticket-detail-box"
            onClick={(event) => event.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="staff-response-submitted-title"
          >
            <div className="ticket-detail-header" id="staff-response-submitted-title">
              Response submitted
            </div>
            <div className="ticket-detail-body">
              Your response has been recorded for the student.
            </div>
            <div className="ticket-detail-actions">
              <button type="button" className="btn btn-primary" onClick={() => setResponseSubmitted(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {showRespond && (
        <RespondModal
          ticket={ticket}
          staffUserId={session?.user?.id}
          onClose={() => setShowRespond(false)}
          onSent={(at) => {
            if (at) setResolvedAt(at);
            setResponsesVersion((v) => v + 1);
            onLogged?.();
            onUpdated?.();
          }}
        />
      )}
    </>
  );
}

function LogFilterDropdown({ label, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  // Close when clicking outside or pressing Escape
  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const current = options.find((o) => o.value === value) || options[0];

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button"
        className="btn btn-ghost"
        style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {label}: {current.label} ▾
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label={`Filter by ${label.toLowerCase()}`}
          style={{
            position: "absolute",
            top: "100%",
            left: 0,
            marginTop: 4,
            minWidth: 190,
            maxHeight: 280,
            overflowY: "auto",
            padding: 4,
            listStyle: "none",
            background: "var(--surface, #fff)",
            border: "1px solid var(--line)",
            borderRadius: 6,
            boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
            zIndex: 20,
          }}
        >
          {options.map((o) => (
            <li key={o.value} role="option" aria-selected={value === o.value}>
              <button
                type="button"
                onClick={() => { onChange(o.value); setOpen(false); }}
                style={{
                  width: "100%",
                  display: "flex",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "8px 10px",
                  background: value === o.value ? "var(--maroon-050)" : "transparent",
                  color: "var(--ink)",
                  fontWeight: value === o.value ? 700 : 400,
                  fontSize: 13,
                  borderRadius: 4,
                  textAlign: "left",
                  border: "none",
                  cursor: "pointer",
                }}
              >
                <span>{o.label}</span>
                {o.count != null && <span style={{ color: "var(--ink-soft)" }}>{o.count}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ActivityLogs({ logs, loading, onViewTicket }) {
  const [selectedActivity, setSelectedActivity] = useState(null);
  const [activityFilter, setActivityFilter] = useState("All Activities");
  const [ticketFilter, setTicketFilter] = useState("All Tickets");
  const [dateFilter, setDateFilter] = useState("Newest");

  const matchesActivity = (l, activity) => activity === "All Activities" || l.module === activity;
  const matchesTicket = (l, ticket) =>
    ticket === "All Tickets" || (l.ticket_id && formatTicketCode(l.ticket_id) === ticket);

  const ticketCodes = [...new Set(logs.filter((l) => l.ticket_id).map((l) => formatTicketCode(l.ticket_id)))];

  // Each dropdown's counts respect the other dropdown's selection
  const activityOptions = ACTIVITY_TYPES.map((type) => ({
    value: type,
    label: type === "All Activities" ? "All" : type,
    count: logs.filter((l) => matchesActivity(l, type) && matchesTicket(l, ticketFilter)).length,
  }));

  const ticketOptions = [
    { value: "All Tickets", label: "All", count: logs.filter((l) => matchesActivity(l, activityFilter)).length },
    ...ticketCodes.map((code) => ({
      value: code,
      label: code,
      count: logs.filter((l) => matchesActivity(l, activityFilter) && matchesTicket(l, code)).length,
    })),
  ];

  const dateOptions = [
    { value: "Newest", label: "Newest" },
    { value: "Oldest", label: "Oldest" },
  ];

  const filtered = logs
    .filter((l) => matchesActivity(l, activityFilter) && matchesTicket(l, ticketFilter))
    .sort((a, b) => {
      const diff = new Date(a.created_at) - new Date(b.created_at);
      return dateFilter === "Oldest" ? diff : -diff;
    });

  const pg = usePagination(filtered, LOGS_PER_PAGE);

  const filtersActive = activityFilter !== "All Activities" || ticketFilter !== "All Tickets" || dateFilter !== "Newest";

  return (
    <>
      <PageHeader title="Activity log" subtitle="This section displays your recent ticket and system activities." />
      <div className="card" style={{ marginBottom: 20, padding: 16 }}>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <LogFilterDropdown
            label="Activity"
            value={activityFilter}
            options={activityOptions}
            onChange={(v) => { setActivityFilter(v); pg.setPage(1); }}
          />
          <LogFilterDropdown
            label="Tickets"
            value={ticketFilter}
            options={ticketOptions}
            onChange={(v) => { setTicketFilter(v); pg.setPage(1); }}
          />
          <LogFilterDropdown
            label="Sort"
            value={dateFilter}
            options={dateOptions}
            onChange={(v) => { setDateFilter(v); pg.setPage(1); }}
          />
          {filtersActive && (
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
              onClick={() => {
                setActivityFilter("All Activities");
                setTicketFilter("All Tickets");
                setDateFilter("Newest");
                pg.setPage(1);
              }}
            >
              Clear filters
            </button>
          )}
        </div>
      </div>

      <div className="card">
        {loading ? (
          <p style={{ fontSize: 14, margin: 0, color: "var(--ink-soft)" }}>Loading...</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 14, margin: 0, color: "var(--ink-soft)" }}>No activity matches the selected filters.</p>
        ) : (
          <>
            {pg.pageItems.map((entry) => (
              <button
                key={entry.log_id}
                type="button"
                onClick={() => setSelectedActivity(entry)}
                style={{ width: "100%", textAlign: "left", background: "transparent", border: "none", borderBottom: "1px solid var(--line)", padding: "12px 0", cursor: "pointer", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6, color: "inherit" }}
              >
                <span style={{ fontSize: 14 }}>{entry.action}</span>
                <span style={{ fontSize: 12, color: "var(--ink-soft)", whiteSpace: "nowrap" }}>{timeAgo(entry.created_at)}</span>
              </button>
            ))}
            <Pagination pg={pg} noun="log" />
          </>
        )}
      </div>

      {selectedActivity && (
        <ActivityDetailModal
          activity={selectedActivity}
          onClose={() => setSelectedActivity(null)}
          onViewTicket={selectedActivity.ticket_id ? () => { onViewTicket?.(selectedActivity.ticket_id); setSelectedActivity(null); } : null}
        />
      )}
    </>
  );
}

function ActivityDetailModal({ activity, onClose, onViewTicket }) {
  useEffect(() => {
    const handleEscape = (e) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handleEscape);
    return () => document.removeEventListener("keydown", handleEscape);
  }, [onClose]);

  const rows = [
    { label: "Module", value: activity.module || "—" },
    ...(activity.ticket_id ? [{ label: "Ticket ID", value: formatTicketCode(activity.ticket_id) }] : []),
    { label: "Action", value: activity.action },
    ...(activity.description ? [{ label: "Description", value: activity.description }] : []),
    { label: "Date & Time", value: new Date(activity.created_at).toLocaleString() },
  ];

  return (
    <div role="dialog" aria-modal="true" onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(15,15,20,0.45)", display: "grid", placeItems: "center", padding: 16, zIndex: 1000 }}>
      <div onClick={(e) => e.stopPropagation()} className="card" style={{ width: "100%", maxWidth: 520, background: "#fff", borderRadius: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>Activity Details</h3>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "none", fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ borderTop: "1px solid var(--line)", paddingTop: 12 }}>
          {rows.map((row, i) => (
            <div key={row.label} style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "8px 0", borderBottom: i < rows.length - 1 ? "1px solid var(--line)" : "none" }}>
              <span style={{ fontSize: 12.5, color: "var(--ink-soft)", fontWeight: 600 }}>{row.label}:</span>
              <span style={{ fontSize: 13.5, textAlign: "right", maxWidth: 260 }}>{row.value}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18, flexWrap: "wrap" }}>
          {onViewTicket && <button type="button" onClick={onViewTicket} className="btn btn-primary" style={{ padding: "8px 16px", fontSize: 13 }}>View Ticket</button>}
          <button type="button" onClick={onClose} className="btn btn-ghost" style={{ padding: "8px 16px", fontSize: 13 }}>Close</button>
        </div>
      </div>
    </div>
  );
}

const TICKET_STATUS_OPTIONS = [
  { value: "pending", label: "Open" },
  { value: "in_progress", label: "In Progress" },
  { value: "resolved", label: "Resolved" },
  { value: "closed", label: "Closed" },
];

function TicketStatusDropdown({ value, onChange, disabled }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ left: 0, top: null, bottom: null });
  const btnRef = useRef(null);
  const menuRef = useRef(null);
  const [hovered, setHovered] = useState(null);

  // Close on outside click, Escape, scroll or resize
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onClickOutside = (e) => {
      if (btnRef.current?.contains(e.target) || menuRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const toggle = () => {
    if (disabled) return;
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const flipUp = window.innerHeight - rect.bottom < 190;
      setPos(
        flipUp
          ? { left: rect.left, top: null, bottom: window.innerHeight - rect.top + 4 }
          : { left: rect.left, top: rect.bottom + 4, bottom: null }
      );
    }
    setOpen((o) => !o);
  };

  const label = TICKET_STATUS_OPTIONS.find((o) => o.value === value)?.label || toDisplayStatus(value);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className="btn btn-ghost"
        onClick={toggle}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{ width: 160, padding: "8px 14px", fontSize: 13, display: "flex", justifyContent: "space-between", alignItems: "center", whiteSpace: "nowrap", opacity: disabled ? 0.6 : 1, cursor: disabled ? "not-allowed" : "pointer" }}
      >
        <span>{label}</span>
        <span>▾</span>
      </button>

      {open && (
        <ul
          ref={menuRef}
          role="listbox"
          aria-label="Change ticket status"
          style={{
            position: "fixed",
            left: pos.left,
            top: pos.top ?? undefined,
            bottom: pos.bottom ?? undefined,
            width: 160,
            padding: 4,
            margin: 0,
            listStyle: "none",
            background: "var(--surface, #fff)",
            border: "1px solid var(--line)",
            borderRadius: 6,
            boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
            zIndex: 1100,
          }}
        >
          {TICKET_STATUS_OPTIONS.map((o) => (
            <li key={o.value} role="option" aria-selected={value === o.value}>
              <button
                type="button"
                onMouseEnter={() => setHovered(o.value)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(o.value)}
                onBlur={() => setHovered(null)}
                onClick={() => {
                  setOpen(false);
                  setHovered(null);
                  if (o.value !== value) onChange(o.value);
                }}
                style={{
                  width: "100%",
                  padding: "8px 10px",
                  background:
                    value === o.value
                      ? "var(--maroon-050)"
                      : hovered === o.value
                        ? "rgba(128, 0, 32, 0.08)"
                        : "transparent",
                  color: "var(--ink)",
                  fontWeight: value === o.value ? 700 : 400,
                  fontSize: 13,
                  borderRadius: 4,
                  textAlign: "left",
                  border: "none",
                  cursor: "pointer",
                  transition: "background 0.12s ease",
                }}
              >
                {o.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function UpdateStatus({ queue, loading, onUpdated, onLogged }) {
  const isMobile = useIsMobile();
  const [updatingId, setUpdatingId] = useState(null);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [modalTicket, setModalTicket] = useState(null);

  const handleChange = async (ticketId, newStatus) => {
    setUpdatingId(ticketId);
    const payload = { status: newStatus };
    if (newStatus === "resolved") payload.resolved_at = new Date().toISOString();
    const { error } = await supabase.from("tickets").update(payload).eq("ticket_id", ticketId);
    if (error) console.error("UpdateStatus error:", error);
    setUpdatingId(null);
    onUpdated?.();
  };

  // Search by ticket no. (accepts "TCK-0012", "tck0012", "0012" or "12")
  const query = search.trim().toLowerCase();
  const queryDigits = query.replace(/\D/g, "");
  const filtered = query
    ? queue.filter((t) => {
        const code = formatTicketCode(t.ticket_id).toLowerCase();
        return code.includes(query) || (queryDigits && String(t.ticket_id).includes(queryDigits));
      })
    : queue;

  // Pagination
  const totalPages = Math.max(1, Math.ceil(filtered.length / TICKETS_PER_PAGE));
  const currentPage = Math.min(page, totalPages);
  const startIndex = (currentPage - 1) * TICKETS_PER_PAGE;
  const pageTickets = filtered.slice(startIndex, startIndex + TICKETS_PER_PAGE);

  // Show a small window of page numbers around the current page
  const windowSize = isMobile ? 3 : 5;
  let windowStart = Math.max(1, currentPage - Math.floor(windowSize / 2));
  const windowEnd = Math.min(totalPages, windowStart + windowSize - 1);
  windowStart = Math.max(1, windowEnd - windowSize + 1);
  const pageNumbers = [];
  for (let n = windowStart; n <= windowEnd; n++) pageNumbers.push(n);

  const pageBtnStyle = (disabled, isActive) => ({
    minWidth: 34,
    padding: "6px 10px",
    fontSize: 13,
    borderRadius: 6,
    border: "1.5px solid var(--line)",
    background: isActive ? "var(--primary, #6b1d2c)" : "transparent",
    color: isActive ? "#fff" : "inherit",
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
  });

  return (
    <>
      <PageHeader title="Update ticket status" subtitle="This is where the ticket that you can update the status." />

      {/* Search bar */}
      <div className="card" style={{ marginBottom: 20, padding: 16 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by ticket no. (e.g. TCK-0012 or 12)"
            aria-label="Search tickets by ticket number"
            style={{ flex: 1, minWidth: 0, padding: "9px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontSize: 14, fontFamily: "inherit", background: "#fff", boxSizing: "border-box" }}
          />
          {search && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setPage(1);
              }}
              style={{ padding: "8px 14px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer", whiteSpace: "nowrap" }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="card">
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : queue.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets yet.</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets match "{search.trim()}".</p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead><tr><th>Ticket</th><th>Concern</th><th>Status</th></tr></thead>
                <tbody>
                  {pageTickets.map((t) => (
                    <tr
                      key={t.ticket_id}
                      onClick={() => setModalTicket(t)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setModalTicket(t);
                        }
                      }}
                      tabIndex={0}
                      aria-label={`View details for ${formatTicketCode(t.ticket_id)}`}
                      style={{ cursor: "pointer" }}
                    >
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.concern_text.slice(0, 50)}{t.concern_text.length > 50 ? "..." : ""}</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        <TicketStatusDropdown
                          value={t.status}
                          disabled={updatingId === t.ticket_id}
                          onChange={(v) => handleChange(t.ticket_id, v)}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>

            {/* Pagination */}
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, paddingTop: 14, marginTop: 6, borderTop: "1px solid var(--line)" }}>
              <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>
                Showing {startIndex + 1}–{Math.min(startIndex + TICKETS_PER_PAGE, filtered.length)} of {filtered.length} ticket{filtered.length === 1 ? "" : "s"}
              </span>
              {totalPages > 1 && (
                <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => setPage(currentPage - 1)}
                    disabled={currentPage === 1}
                    style={pageBtnStyle(currentPage === 1, false)}
                  >
                    Prev
                  </button>
                  {windowStart > 1 && (
                    <>
                      <button type="button" onClick={() => setPage(1)} style={pageBtnStyle(false, false)}>1</button>
                      {windowStart > 2 && <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>…</span>}
                    </>
                  )}
                  {pageNumbers.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setPage(n)}
                      aria-current={n === currentPage ? "page" : undefined}
                      style={pageBtnStyle(false, n === currentPage)}
                    >
                      {n}
                    </button>
                  ))}
                  {windowEnd < totalPages && (
                    <>
                      {windowEnd < totalPages - 1 && <span style={{ fontSize: 13, color: "var(--ink-soft)" }}>…</span>}
                      <button type="button" onClick={() => setPage(totalPages)} style={pageBtnStyle(false, false)}>{totalPages}</button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setPage(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    style={pageBtnStyle(currentPage === totalPages, false)}
                  >
                    Next
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {modalTicket && (
        <TicketDetailModal
          ticket={queue.find((t) => t.ticket_id === modalTicket.ticket_id) || modalTicket}
          onClose={() => setModalTicket(null)}
          allowRespond
          onLogged={onLogged}
          onUpdated={onUpdated}
        />
      )}
    </>
  );
}

function RoutedTickets({ queue, logs, loading, staffUserId, officeId, onLogged }) {
  const respondedTicketIds = new Set(
    logs.filter((l) => l.module === "Staff Response" && l.ticket_id).map((l) => l.ticket_id)
  );
  const recentlyRouted = queue.filter((t) => !respondedTicketIds.has(t.ticket_id));
  const pg = usePagination(recentlyRouted, TICKETS_PER_PAGE);

  const [modalTicket, setModalTicket] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const openModal = (ticket) => {
    setModalTicket(ticket);
    setDraft("");
    setSubmitted(false);
    setSubmitError("");
  };
  const closeModal = () => {
    setModalTicket(null);
    setDraft("");
    setSubmitted(false);
    setSubmitError("");
  };

  const submitFeedback = async () => {
    if (!draft.trim() || !modalTicket) return;
    setSubmitError("");
    setSending(true);

    const { error: notifError } = await supabase.from("notifications").insert({
      ticket_id: modalTicket.ticket_id,
      user_id: modalTicket.user_id,
      message: draft.trim(),
    });
    if (notifError) console.error("submitFeedback notification error:", notifError);

    const { error: logError } = await supabase.from("logs").insert({
      user_id: staffUserId,
      office_id: officeId,
      ticket_id: modalTicket.ticket_id,
      action: `Responded to student on ${formatTicketCode(modalTicket.ticket_id)}`,
      module: "Staff Response",
    });
    if (logError) console.error("submitFeedback log error:", logError);

    if (logError || notifError) {
      setSubmitError(notifError
        ? "Your response could not be delivered to the student. Please try again."
        : "Your response could not be recorded. Please try again.");
      setSending(false);
      if (!logError) onLogged?.();
      return;
    }

    setSending(false);
    onLogged?.();
    setSubmitted(true);
  };

  return (
    <>
      <PageHeader title="Newly routed tickets" subtitle="This section displays all routed ticket." />
      <div className="card">
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : recentlyRouted.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets routed to your office yet.</p>
        ) : (
          <>
            {pg.pageItems.map((t) => (
              <div key={t.ticket_id} style={{ padding: "14px 0", borderBottom: "1px solid var(--line)" }}>
                <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6 }}>
                  <strong style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</strong>
                  <PriorityDot level={toDisplayPriority(t.priority)} />
                </div>
                <p style={{ fontSize: 14, margin: "4px 0 8px" }}>{t.concern_text.slice(0, 60)} - from {t.profiles?.name || "Unknown"}</p>
                <button
                  onClick={() => openModal(t)}
                  style={{ padding: "6px 14px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "var(--primary, #6b1d2c)", color: "#fff", cursor: "pointer" }}
                >
                  Respond
                </button>
              </div>
            ))}
            <Pagination pg={pg} noun="ticket" />
          </>
        )}
      </div>

      {modalTicket && (
        <FeedbackModal
          ticket={modalTicket}
          draft={draft}
          setDraft={setDraft}
          onCancel={closeModal}
          onDone={closeModal}
          onSubmit={submitFeedback}
          sending={sending}
          submitted={submitted}
          submitError={submitError}
        />
      )}
    </>
  );
}

/* Standalone respond modal: owns its own state + send logic so it can be
   opened from anywhere (e.g. the "Respond" button in Staff & Faculty Response). */
function RespondModal({ ticket, staffUserId, onClose, onSent }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const submit = async () => {
    if (!draft.trim()) return;
    setSubmitError("");
    setSending(true);

    // 1. Deliver the response to the student
    const { error: notifError } = await supabase.from("notifications").insert({
      ticket_id: ticket.ticket_id,
      user_id: ticket.user_id,
      message: draft.trim(),
    });
    if (notifError) {
      console.error("respond notification error:", notifError);
      setSubmitError("Your response could not be delivered to the student. Please try again.");
      setSending(false);
      return;
    }

    // 2. Record it in the activity log
    const { error: logError } = await supabase.from("logs").insert({
      user_id: staffUserId,
      office_id: ticket.assigned_office,
      ticket_id: ticket.ticket_id,
      action: `Responded to student on ${formatTicketCode(ticket.ticket_id)}`,
      module: "Staff Response",
    });
    if (logError) console.error("respond log error:", logError);

    // 3. Automatically mark the ticket as resolved
    const resolvedAt = new Date().toISOString();
    const { error: statusError } = await supabase
      .from("tickets")
      .update({ status: "resolved", resolved_at: resolvedAt })
      .eq("ticket_id", ticket.ticket_id);
    if (statusError) console.error("respond auto-resolve error:", statusError);

    setSending(false);
    onSent?.(statusError ? null : resolvedAt);
    setSubmitted(true);
  };

  return (
    <FeedbackModal
      ticket={ticket}
      draft={draft}
      setDraft={setDraft}
      onCancel={onClose}
      onDone={onClose}
      onSubmit={submit}
      sending={sending}
      submitted={submitted}
      submitError={submitError}
    />
  );
}

function FeedbackModal({ ticket, draft, setDraft, onCancel, onDone, onSubmit, sending, submitted, submitError }) {
  if (submitted) {
    return (
      <div className="ticket-modal-overlay" onClick={onDone}>
        <div
          className="ticket-detail-box"
          onClick={(event) => event.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-labelledby="staff-routed-response-title"
        >
          <div className="ticket-detail-header" id="staff-routed-response-title">
            Response submitted
          </div>
          <div className="ticket-detail-body">
            Your response has been sent to the student.
          </div>
          <div className="ticket-detail-actions">
            <button type="button" className="btn btn-primary" onClick={onDone}>
              Close
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="dialog" aria-modal="true" onClick={onCancel} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} className="card" style={{ width: "100%", maxWidth: 460, maxHeight: "calc(100vh - 32px)", overflowY: "auto", background: "#fff" }}>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--ink-soft)" }}>{formatTicketCode(ticket.ticket_id)}</div>
        <div style={{ marginTop: 16, padding: 12, borderRadius: 6, background: "var(--surface, #f7f7f7)" }}>
          <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Student concern</div>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {ticket.concern_text || "No concern details provided."}
          </p>
        </div>
        <div style={{ marginTop: 16 }}>
          <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 6 }}>Your feedback</label>
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Let the student know the status, resolution steps, or next actions..."
            rows={5}
            style={{ width: "100%", padding: "10px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontFamily: "inherit", fontSize: 14, resize: "vertical", boxSizing: "border-box" }}
          />
        </div>
        {submitError && <p role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{submitError}</p>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
          <button onClick={onCancel} style={{ padding: "8px 16px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer" }}>Cancel</button>
          <button
            onClick={onSubmit}
            disabled={!draft.trim() || sending}
            style={{ padding: "8px 16px", fontSize: 13, borderRadius: 6, border: "none", background: "var(--primary, #6b1d2c)", color: "#fff", cursor: draft.trim() ? "pointer" : "not-allowed", opacity: draft.trim() ? 1 : 0.6 }}
          >
            {sending ? "Sending..." : "Send to student"}
          </button>
        </div>
      </div>
    </div>
  );
}

function AutoAssignment({ queue, logs, loading, staffUserId, officeId, onLogged }) {
  const [modalTicket, setModalTicket] = useState(null);
  const [search, setSearch] = useState("");
  const [offices, setOffices] = useState([]);

  useEffect(() => {
    supabase
      .from("offices")
      .select("office_id, office_name")
      .order("office_name")
      .then(({ data, error }) => {
        if (error) console.error("AutoAssignment load offices error:", error);
        else setOffices(data || []);
      });
  }, []);

  const requests = buildTransferRequests(logs);
  // newest first, so find() returns the latest request for that ticket
  const requestFor = (ticketId) =>
    requests.find((r) => r.ticket_id === ticketId && r.office_id === officeId);

  // Only Open, In Progress and Transferred tickets can be reassigned
  const eligible = queue.filter((t) => TRANSFERABLE_STATUSES.includes(t.status));

  const query = search.trim().toLowerCase();
  const queryDigits = query.replace(/\D/g, "");
  const filtered = query
    ? eligible.filter((t) => {
        const code = formatTicketCode(t.ticket_id).toLowerCase();
        return code.includes(query) || Boolean(queryDigits && String(t.ticket_id).includes(queryDigits));
      })
    : eligible;

  const pg = usePagination(filtered, TICKETS_PER_PAGE);

  const requestLabel = (ticketId) => {
    const r = requestFor(ticketId);
    if (!r) return <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>—</span>;
    if (!r.decision) return <span className="badge badge-progress">Pending admin approval</span>;
    return r.decision === "approved"
      ? <span className="badge badge-resolved">Approved</span>
      : <span className="badge badge-transferred">Declined</span>;
  };

  return (
    <>
      <PageHeader title="Request Ticket Reassignment" subtitle="Choose a ticket below to route it to another office." />

      <div className="card" style={{ marginBottom: 20, padding: 16 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); pg.setPage(1); }}
            placeholder="Search by ticket no. (e.g. TCK-0012 or 12)"
            aria-label="Search tickets by ticket number"
            style={{ flex: 1, minWidth: 0, padding: "9px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontSize: 14, fontFamily: "inherit", background: "#fff", boxSizing: "border-box" }}
          />
          {search && (
            <button
              type="button"
              onClick={() => { setSearch(""); pg.setPage(1); }}
              style={{ padding: "8px 14px", fontSize: 13, borderRadius: 6, border: "1.5px solid var(--line)", background: "transparent", cursor: "pointer", whiteSpace: "nowrap" }}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="card">
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : eligible.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No open, in-progress or transferred tickets available.</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets match "{search.trim()}".</p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead>
                  <tr><th>Ticket</th><th>Concern</th><th>Status</th><th>AI confidence</th><th>Transfer request</th></tr>
                </thead>
                <tbody>
                  {pg.pageItems.map((t) => (
                    <tr
                      key={t.ticket_id}
                      onClick={() => setModalTicket(t)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setModalTicket(t);
                        }
                      }}
                      tabIndex={0}
                      style={{ cursor: "pointer" }}
                      aria-label={`View details for ${formatTicketCode(t.ticket_id)}`}
                    >
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.concern_text.slice(0, 50)}{t.concern_text.length > 50 ? "..." : ""}</td>
                      <td><StatusBadge status={toDisplayStatus(t.status)} /></td>
                      <td><ConfidenceMeter pct={t.classification_confidence} /></td>
                      <td>{requestLabel(t.ticket_id)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <Pagination pg={pg} noun="ticket" />
          </>
        )}
      </div>

      {modalTicket && (
        <TransferRequestModal
          ticket={queue.find((t) => t.ticket_id === modalTicket.ticket_id) || modalTicket}
          offices={offices}
          request={requestFor(modalTicket.ticket_id)}
          staffUserId={staffUserId}
          officeId={officeId}
          onClose={() => setModalTicket(null)}
          onSent={onLogged}
        />
      )}
    </>
  );
}

function TransferRequestModal({ ticket, offices, request, staffUserId, officeId, onClose, onSent }) {
  const [step, setStep] = useState("details"); // "details" | "form"
  const [reason, setReason] = useState("");
  const [targetId, setTargetId] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  const currentOffice = offices.find((o) => o.office_id === ticket.assigned_office);
  const targets = offices.filter((o) => o.office_id !== ticket.assigned_office);
  const hasPending = request && !request.decision;

  const rows = [
    { label: "Ticket ID", value: formatTicketCode(ticket.ticket_id) },
    { label: "Submitted by", value: ticket.profiles?.name || "Unknown" },
    { label: "Current office", value: currentOffice?.office_name || ticket.offices?.office_name || "—" },
    { label: "Priority", value: <PriorityDot level={toDisplayPriority(ticket.priority)} /> },
    { label: "Status", value: <StatusBadge status={toDisplayStatus(ticket.status)} /> },
    { label: "AI confidence", value: ticket.classification_confidence != null ? `${ticket.classification_confidence}%` : "Not yet classified" },
    ...(otherPredictedOffices(ticket).length ? [{ label: "Also predicted", value: otherPredictedOffices(ticket).join(", ") }] : []),
    { label: "Concern", value: ticket.concern_text },
  ];

  const handleSuggest = async () => {
    setError("");
    setSuggestion(null);
    setSuggesting(true);
    const result = await suggestTransferOffice({
      concernText: ticket.concern_text,
      transferReason: reason,
      currentOffice: currentOffice?.office_name,
    });
    setSuggesting(false);

    if (!result) {
      setError("The AI couldn't suggest an office. Please pick one manually.");
      return;
    }
    const match = findOfficeByLabel(result.office, targets);
    if (!match) {
      setError(`The AI suggested "${result.office}", but no matching office exists. Please pick one manually.`);
      return;
    }
    setTargetId(String(match.office_id));
    setSuggestion({ ...result, officeName: match.office_name });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    if (!reason.trim()) { setError("Please enter a transfer reason."); return; }
    if (!targetId) { setError("Please select the office to transfer to."); return; }

    const target = targets.find((o) => o.office_id === Number(targetId));
    if (!target) { setError("Selected office is invalid."); return; }

    setSubmitting(true);
    const code = formatTicketCode(ticket.ticket_id);

    // 1. Save the request (stored as an activity log)
    const { error: logError } = await supabase.from("logs").insert({
      user_id: staffUserId,
      office_id: officeId,
      ticket_id: ticket.ticket_id,
      action: `Requested transfer of ${code} to ${target.office_name}`,
      description: buildRequestDescription(target, reason.trim()),
      module: TRANSFER_REQUEST_MODULE,
    });
    if (logError) {
      console.error("transfer request log error:", logError);
      setError("Your request could not be sent. Please try again.");
      setSubmitting(false);
      return;
    }

    // 2. Notify every admin
    const { data: admins, error: adminError } = await supabase
      .from("profiles")
      .select("user_id")
      .eq("role", "admin");
    if (adminError) console.error("load admins error:", adminError);

    if (admins?.length) {
      const { error: notifError } = await supabase.from("notifications").insert(
        admins.map((a) => ({
          ticket_id: ticket.ticket_id,
          user_id: a.user_id,
          message: `${TRANSFER_NOTIF_PREFIX} ${code} from ${currentOffice?.office_name || "an office"} to ${target.office_name}. Reason: ${reason.trim()}`,
        }))
      );
      if (notifError) console.error("notify admins error:", notifError);
    }

    setSubmitting(false);
    setSent(true);
    onSent?.();
  };

  const overlay = { position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 };
  const inputBase = { width: "100%", padding: "10px 12px", border: "1.5px solid var(--line)", borderRadius: 6, fontFamily: "inherit", fontSize: 14, boxSizing: "border-box" };

  if (sent) {
    return (
      <div className="ticket-modal-overlay" onClick={onClose}>
        <div className="ticket-detail-box" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true">
          <div className="ticket-detail-header">Transfer requested</div>
          <div className="ticket-detail-body">
            Your request was sent to the admin. The ticket stays in your queue until the admin confirms the transfer.
          </div>
          <div className="ticket-detail-actions">
            <button type="button" className="btn btn-primary" onClick={onClose}>Close</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div role="dialog" aria-modal="true" onClick={onClose} style={overlay}>
      <div onClick={(e) => e.stopPropagation()} className="card" style={{ width: "100%", maxWidth: 480, maxHeight: "calc(100vh - 32px)", overflowY: "auto", background: "#fff" }}>
        <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, color: "var(--ink-soft)", marginBottom: 10 }}>
          {formatTicketCode(ticket.ticket_id)}
        </div>

        {step === "details" ? (
          <>
            {rows.map((r, i) => (
              <div key={r.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, padding: "10px 0", borderBottom: i < rows.length - 1 ? "1px solid var(--line)" : "none" }}>
                <span style={{ fontSize: 13, color: "var(--ink-soft)", flexShrink: 0 }}>{r.label}</span>
                <span style={{ fontSize: 14, textAlign: "right" }}>{r.value}</span>
              </div>
            ))}

            {request && (
              <p style={{ fontSize: 13, margin: "14px 0 0", color: "var(--ink-soft)" }}>
                {request.decision === null && `A transfer request to ${request.targetOfficeName} is waiting for admin approval.`}
                {request.decision === "approved" && `Your last request to ${request.targetOfficeName} was approved.`}
                {request.decision === "declined" && `Your last request to ${request.targetOfficeName} was declined by the admin.`}
              </p>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
              <button onClick={onClose} className="btn btn-ghost" style={{ padding: "8px 16px", fontSize: 13 }}>Close</button>
              <button
                className="btn btn-primary"
                style={{ padding: "8px 16px", fontSize: 13 }}
                disabled={hasPending}
                onClick={() => setStep("form")}
              >
                ⇄ Request to Transfer
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <h3 style={{ margin: "0 0 4px", fontSize: 18 }}>Request to transfer</h3>
            <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: "0 0 14px" }}>
              {ticket.concern_text.slice(0, 80)}{ticket.concern_text.length > 80 ? "..." : ""}
              <br />
              Currently: <strong>{currentOffice?.office_name || "—"}</strong>
            </p>

            <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 6 }} htmlFor="req-reason">Transfer reason</label>
            <textarea
              id="req-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. This is a subject-specific grade concern, not a records issue."
              rows={4}
              style={{ ...inputBase, resize: "vertical", marginBottom: 14 }}
              autoFocus
            />

            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
              <label style={{ fontSize: 13, fontWeight: 600 }} htmlFor="req-office">Transfer to</label>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: "5px 12px", fontSize: 12 }}
                onClick={handleSuggest}
                disabled={suggesting || submitting}
              >
                {suggesting ? "Thinking..." : "✦ Suggest with AI"}
              </button>
            </div>
            <select
              id="req-office"
              value={targetId}
              onChange={(e) => { setTargetId(e.target.value); setSuggestion(null); }}
              style={inputBase}
            >
              <option value="">Select an office…</option>
              {targets.map((o) => (
                <option key={o.office_id} value={o.office_id}>{o.office_name}</option>
              ))}
            </select>

            {suggestion && (
              <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "8px 0 0", lineHeight: 1.5 }}>
                ✦ AI picked <strong>{suggestion.officeName}</strong> ({suggestion.confidence}% confident). {suggestion.reasoning}
              </p>
            )}

            {error && <p role="alert" style={{ fontSize: 13, color: "var(--danger)", margin: "12px 0 0" }}>{error}</p>}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
              <button type="button" className="btn btn-ghost" onClick={() => setStep("details")} disabled={submitting}>Back</button>
              <button type="submit" className="btn btn-primary" disabled={submitting || suggesting}>
                {submitting ? "Sending..." : "Transfer ticket"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function PriorityView({ queue, loading }) {
  const isMobile = useIsMobile();
  const grouped = ["high", "medium", "low"].map((level) => ({
    level: toDisplayPriority(level),
    tickets: queue.filter((t) => t.priority === level),
  }));

  return (
    <>
      <PageHeader title="Tickets by priority" subtitle="This section displays the priority level of each submitted ticket." />
      {loading ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)", gap: 16, alignItems: "stretch" }}>
          {grouped.map((g) => (
            <div key={g.level} className="card" style={{ display: "flex", flexDirection: "column" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <PriorityDot level={g.level} />
                <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>
                  {g.tickets.length} ticket{g.tickets.length === 1 ? "" : "s"}
                </span>
              </div>

              {/* Fixed-height scrollable ticket list */}
              <div
                style={{
                  marginTop: 10,
                  height: isMobile ? 280 : 420,
                  overflowY: "auto",
                  paddingRight: 6,
                  WebkitOverflowScrolling: "touch",
                }}
              >
                {g.tickets.length === 0 && <p style={{ fontSize: 13 }}>None right now.</p>}
                {g.tickets.map((t) => (
                  <div key={t.ticket_id} style={{ padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
                    <span style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</span> - {t.concern_text.slice(0, 40)}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

function Notifications({ userId, notifications, loading, onRead, tickets, ticketsLoading, logs, logsLoading, hasOffice, surveys, surveysLoading, readFeedStorageKey, readFeedItemIds, setReadFeedItemIds, onLogged, onUpdated }) {
  const isMobile = useIsMobile();
  const [selectedNotification, setSelectedNotification] = useState(null);
  const [selectedFeedback, setSelectedFeedback] = useState(null);
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [selectedActivity, setSelectedActivity] = useState(null);
  const [checkedIds, setCheckedIds] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

  const markRead = async (n) => {
    if (n.is_read) return;
    storeReadNotification(userId, n.notif_id);
    const { data, error } = await supabase
      .from("notifications")
      .update({ is_read: true })
      .eq("notif_id", n.notif_id)
      .eq("user_id", userId)
      .select("notif_id")
      .maybeSingle();
    if (error || !data) {
      console.error("mark staff notification read error:", error || "No notification row was updated.");
    } else {
      clearStoredReadNotification(userId, n.notif_id);
    }
    setSelectedNotification((current) => current?.notif_id === n.notif_id ? { ...current, is_read: true } : current);
    onRead?.();
  };

  const feedItems = [
    ...notifications.map((notification) => ({
      id: `notification-${notification.notif_id}`,
      type: "notification",
      createdAt: notification.created_at,
      message: notification.message,
      isUnread: !notification.is_read,
      item: notification,
    })),
    ...tickets.map((ticket) => ({
      id: `ticket-${ticket.ticket_id}`,
      type: "ticket",
      createdAt: ticket.created_at,
      message: `${formatTicketCode(ticket.ticket_id)} - ${ticket.concern_text}`,
      isUnread: !readFeedItemIds.has(`ticket-${ticket.ticket_id}`),
      item: ticket,
    })),
    ...logs.map((entry) => ({
      id: `activity-${entry.log_id}`,
      type: "activity",
      createdAt: entry.created_at,
      message: entry.module === "Ticket Reply" && entry.ticket_id
        ? `${entry.action} on ${formatTicketCode(entry.ticket_id)}: ${entry.description || ""}`
        : entry.action,
      isUnread: !readFeedItemIds.has(`activity-${entry.log_id}`),
      item: entry,
    })),
  ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const feedLoading = loading || (hasOffice && (ticketsLoading || logsLoading));

  const pg = usePagination(feedItems, NOTIFICATIONS_PER_PAGE);
  const checkedItems = feedItems.filter((f) => checkedIds.has(f.id));
  const allChecked = pg.pageItems.length > 0 && pg.pageItems.every((f) => checkedIds.has(f.id));
  // Any unread item selected -> "Mark as read", otherwise "Mark as unread"
  const bulkAction = checkedItems.some((f) => f.isUnread) ? "read" : "unread";

  const toggleOne = (id) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      pg.pageItems.forEach((f) => (allChecked ? next.delete(f.id) : next.add(f.id)));
      return next;
    });
  };

  const saveReadFeedIds = (nextIds) => {
    setReadFeedItemIds(nextIds);
    try {
      localStorage.setItem(readFeedStorageKey, JSON.stringify([...nextIds]));
    } catch (error) {
      console.error("save read notification state error:", error);
    }
  };

  const handleBulkMark = async () => {
    if (checkedItems.length === 0 || bulkBusy) return;
    const markAsRead = bulkAction === "read";
    setBulkBusy(true);

    // 1. Ticket + activity rows (stored locally)
    const localItems = checkedItems.filter((f) => f.type !== "notification");
    if (localItems.length > 0) {
      const nextIds = new Set(readFeedItemIds);
      localItems.forEach((f) => (markAsRead ? nextIds.add(f.id) : nextIds.delete(f.id)));
      saveReadFeedIds(nextIds);
    }

    // 2. Real notifications (stored in Supabase)
    const notifIds = checkedItems
      .filter((f) => f.type === "notification")
      .map((f) => f.item.notif_id);

    if (notifIds.length > 0) {
      if (markAsRead) notifIds.forEach((id) => storeReadNotification(userId, id));
      else notifIds.forEach((id) => clearStoredReadNotification(userId, id));

      const { data, error } = await supabase
        .from("notifications")
        .update({ is_read: markAsRead })
        .in("notif_id", notifIds)
        .eq("user_id", userId)
        .select("notif_id");

      if (error) {
        console.error("bulk mark staff notifications error:", error);
      } else if (markAsRead && data?.length) {
        data.forEach((row) => clearStoredReadNotification(userId, row.notif_id));
      }
      onRead?.();
    }

    setCheckedIds(new Set());
    setBulkBusy(false);
  };

  const openFeedItem = (feedItem) => {
    if (feedItem.type === "notification") {
      setSelectedNotification(feedItem.item);
      void markRead(feedItem.item);
    } else {
      const nextReadIds = new Set(readFeedItemIds);
      nextReadIds.add(feedItem.id);
      saveReadFeedIds(nextReadIds);
    }

    if (feedItem.type === "ticket") {
      setSelectedTicket(feedItem.item);
    } else if (feedItem.type === "activity") {
      setSelectedActivity(feedItem.item);
    }
  };

  return (
    <>
      <PageHeader title="Notifications" subtitle="This section displays all the notifications you have received." />
      <div style={{ display: "flex", flexDirection: isMobile ? "column-reverse" : "row-reverse", alignItems: "flex-start", gap: 16 }}>
        <section style={{ flex: "0.9 1 0", minWidth: 0, width: isMobile ? "100%" : undefined }}>
          <h3 style={{ margin: "0 0 10px" }}>Student feedback</h3>
          <div className="card">
            {surveysLoading ? (
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading feedback...</p>
            ) : surveys.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No survey responses yet.</p>
            ) : (
              surveys.map((survey, i) => (
                <button
                  type="button"
                  key={survey.response_id}
                  onClick={() => setSelectedFeedback(survey)}
                  style={{ display: "block", width: "100%", padding: "12px 0", border: "none", borderBottom: i < surveys.length - 1 ? "1px solid var(--line)" : "none", background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer" }}
                >
                  <span style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6 }}>
                    <span style={{ fontFamily: "var(--font-mono)", fontSize: 13 }}>{formatTicketCode(survey.ticket_id)}</span>
                    {survey.rating != null ? <StarRating rating={survey.rating} /> : <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>No rating</span>}
                  </span>
                  <span style={{ display: "block", fontSize: 13, margin: "4px 0 0", color: "var(--ink-soft)" }}>
                    {survey.profiles?.name || "Unknown student"} · {timeAgo(survey.submitted_at)}
                  </span>
                  {survey.feedback && <span style={{ display: "block", fontSize: 14, margin: "6px 0 0" }}>{survey.feedback}</span>}
                </button>
              ))
            )}
          </div>
        </section>

        <section style={{ flex: "1.3 1 0", minWidth: 0, width: isMobile ? "100%" : undefined }}>
          <h3 style={{ margin: "0 0 10px" }}>Notifications</h3>
          <div className="card">
            {feedLoading ? (
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
            ) : feedItems.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No notifications yet.</p>
            ) : (
              <>
                {/* Toolbar: select all + mark as read/unread */}
                <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "4px 8px 12px", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
                  <input
                    type="checkbox"
                    checked={allChecked}
                    onChange={toggleAll}
                    aria-label="Select all notifications"
                    style={{ width: 16, height: 16, cursor: "pointer", accentColor: "var(--maroon-500)" }}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: "6px 12px", fontSize: 12, whiteSpace: "nowrap" }}
                    onClick={handleBulkMark}
                    disabled={checkedItems.length === 0 || bulkBusy}
                  >
                    {bulkBusy ? "Saving..." : bulkAction === "read" ? "Mark as read" : "Mark as unread"}
                  </button>
                  {checkedItems.length > 0 && (
                    <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>{checkedItems.length} selected</span>
                  )}
                </div>

                {pg.pageItems.map((feedItem, i) => (
                  <div
                    key={feedItem.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 4,
                      borderBottom: i < pg.pageItems.length - 1 ? "1px solid var(--line)" : "none",
                      borderRadius: 4,
                      background: feedItem.isUnread ? "var(--maroon-050)" : "transparent",
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={checkedIds.has(feedItem.id)}
                      onChange={() => toggleOne(feedItem.id)}
                      aria-label={`Select ${feedItem.message.slice(0, 40)}`}
                      style={{ width: 16, height: 16, margin: "0 4px 0 8px", flexShrink: 0, cursor: "pointer", accentColor: "var(--maroon-500)" }}
                    />
                    <button
                      type="button"
                      onClick={() => openFeedItem(feedItem)}
                      style={{ flex: 1, minWidth: 0, display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "12px 8px", border: "none", background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer", fontWeight: feedItem.isUnread ? 700 : 400 }}
                    >
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        {feedItem.isUnread && (
                          <span
                            aria-label="Unread notification"
                            style={{
                              width: 8,
                              height: 8,
                              borderRadius: "50%",
                              background: "#ff5a5f",
                              boxShadow: "0 0 0 2px rgba(255,90,95,0.18)",
                              flexShrink: 0,
                            }}
                          />
                        )}
                        <span style={{ minWidth: 0, fontSize: 14 }}>{feedItem.message}</span>
                      </span>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                        {feedItem.type === "ticket" && <StatusBadge status={toDisplayStatus(feedItem.item.status)} />}
                        <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>{timeAgo(feedItem.createdAt)}</span>
                      </span>
                    </button>
                  </div>
                ))}
                <Pagination pg={pg} noun="notification" />
              </>
            )}
          </div>
        </section>
      </div>

      {selectedTicket && (
      <TicketDetailModal
      ticket={tickets.find((t) => t.ticket_id === selectedTicket.ticket_id) || selectedTicket}
      onClose={() => setSelectedTicket(null)}
      allowRespond
      onLogged={onLogged}
      onUpdated={onUpdated}
      />
      )}
      {selectedActivity && <ActivityDetailModal activity={selectedActivity} onClose={() => setSelectedActivity(null)} />}
      {selectedNotification && (
        <NotificationDetailModal notification={selectedNotification} onClose={() => setSelectedNotification(null)} />
      )}

      {selectedFeedback && (
        <FeedbackDetailModal feedback={selectedFeedback} onClose={() => setSelectedFeedback(null)} />
      )}
    </>
  );
}

function FeedbackDetailModal({ feedback, onClose }) {
  const rows = [
    { label: "Response ID", value: feedback.response_id },
    { label: "Ticket ID", value: formatTicketCode(feedback.ticket_id) },
    { label: "Submitted by", value: feedback.profiles?.name || "Unknown student" },
    { label: "Rating", value: feedback.rating != null ? <StarRating rating={feedback.rating} /> : "No rating" },
    { label: "Concern", value: feedback.tickets?.concern_text || "Not available" },
    { label: "Feedback", value: feedback.feedback || "No written feedback" },
    { label: "Submitted", value: feedback.submitted_at ? new Date(feedback.submitted_at).toLocaleString() : "Not available" },
  ];

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="feedback-detail-title" onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={(event) => event.stopPropagation()} className="card" style={{ width: "100%", maxWidth: 520, maxHeight: "85vh", overflowY: "auto", background: "#fff" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <h3 id="feedback-detail-title" style={{ margin: 0, fontSize: 18 }}>Feedback details</h3>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "none", fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ marginTop: 14, borderTop: "1px solid var(--line)" }}>
          {rows.map((row, index) => (
            <div key={row.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, padding: "10px 0", borderBottom: index < rows.length - 1 ? "1px solid var(--line)" : "none" }}>
              <span style={{ fontSize: 13, color: "var(--ink-soft)", flexShrink: 0 }}>{row.label}</span>
              <span style={{ fontSize: 14, textAlign: "right", overflowWrap: "anywhere" }}>{row.value}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function NotificationDetailModal({ notification, onClose }) {
  const rows = [
    { label: "Notification ID", value: notification.notif_id },
    ...(notification.ticket_id ? [{ label: "Ticket ID", value: formatTicketCode(notification.ticket_id) }] : []),
    { label: "Message", value: notification.message },
    { label: "Read status", value: notification.is_read ? "Read" : "Unread" },
    { label: "Received", value: new Date(notification.created_at).toLocaleString() },
  ];

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="notification-detail-title" onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={(event) => event.stopPropagation()} className="card" style={{ width: "100%", maxWidth: 520, maxHeight: "85vh", overflowY: "auto", background: "#fff" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12 }}>
          <h3 id="notification-detail-title" style={{ margin: 0, fontSize: 18 }}>Notification details</h3>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "none", fontSize: 22, cursor: "pointer" }}>×</button>
        </div>
        <div style={{ marginTop: 14, borderTop: "1px solid var(--line)" }}>
          {rows.map((row, index) => (
            <div key={row.label} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, padding: "10px 0", borderBottom: index < rows.length - 1 ? "1px solid var(--line)" : "none" }}>
              <span style={{ fontSize: 13, color: "var(--ink-soft)", flexShrink: 0 }}>{row.label}</span>
              <span style={{ fontSize: 14, textAlign: "right", overflowWrap: "anywhere" }}>{row.value}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}