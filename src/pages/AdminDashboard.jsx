import { useEffect, useMemo, useState, useRef } from "react";
import Sidebar from "../components/Sidebar";
import useIsMobile from "../hooks/useIsMobile";
import { useAuth } from "../context/AuthContext";
import { supabase } from "../lib/supabaseClient";
import { applyStoredReadNotifications, clearStoredReadNotification, storeReadNotification } from "../lib/notificationReadState";
import { generateTicketReport, suggestTransferOffice } from "../lib/ai";
import "../styles/theme.css";
import TicketThread from "../components/TicketThread";
import TicketResponses from "../components/TicketResponses";
import { otherPredictedOffices } from "../lib/offices";
import { downloadReportPdf } from "../lib/reportPdf";
import {
  TRANSFER_REQUEST_MODULE,
  TRANSFER_DECISION_MODULE,
  TRANSFER_NOTIF_PREFIX,
  buildDecisionDescription,
  buildTransferRequests,
} from "../lib/transferRequests";

const NAV_ITEMS = [
  { id: "overview", label: "Dashboard", icon: "•" },
  { id: "logs", label: "View System Logs", icon: "•" },
  { id: "tickets", label: "Manage Tickets", icon: "•" },
  { id: "users", label: "Manage Users", icon: "•" },
  { id: "offices", label: "Manage Offices", icon: "•" },
  { id: "analytics", label: "Generate Analytics Reports", icon: "•" },
  { id: "transfer", label: "Ticket Transfer Management", icon: "•" },
  { id: "notifications", label: "Notifications", icon: "•", code: "notif" },
];

/* ---------------- helpers ---------------- */

function formatTicketCode(ticketId) {
  return `TCK-${String(ticketId).padStart(4, "0")}`;
}

function toDisplayStatus(status) {
  const map = { pending: "Open", in_progress: "In Progress", resolved: "Resolved", closed: "Closed", transferred: "Transferred" };
  return map[status] || status;
}

function timeAgo(dateStr) {
  const diffMs = Date.now() - new Date(dateStr).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function escapeCsv(value) {
  if (value == null) return "";
  let str = String(value);
  // Prevent spreadsheet formula injection (=, +, -, @ at the start of a cell)
  if (/^[=+\-@]/.test(str)) str = `'${str}`;
  // Wrap in quotes if it contains commas, quotes, or line breaks
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

function downloadTicketsCsv(tickets, filename = "tickets.csv") {
  const headers = [
    "ticket_id",
    "user_id",
    "concern_text",
    "assigned_office",
    "status",
    "created_at",
    "resolved_at",
    "transfer_reason",
    "priority",
    "classification_confidence",
  ];

  const rows = tickets.map((t) => [
    t.ticket_id ?? "",
    t.user_id ?? "",
    t.concern_text ?? "",
    t.assigned_office ?? "",
    t.status ?? "",
    t.created_at ?? "",
    t.resolved_at ?? "",
    t.transfer_reason ?? "",
    t.priority ?? "",
    t.classification_confidence ?? "",
  ]);

  const csv = [headers, ...rows]
    .map((row) => row.map(escapeCsv).join(","))
    .join("\r\n");

  // "\uFEFF" (BOM) makes Excel read UTF-8 characters correctly
  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

function replaceUserIds(text, userMap) {
  if (!text) return text;
  return text.replace(UUID_RE, (id) => userMap.get(id.toLowerCase()) || id);
}

function getStoredTicketReadIds(storageKey) {
  try {
    return new Set(JSON.parse(localStorage.getItem(storageKey) || "[]"));
  } catch (error) {
    console.error("load saved admin notification state error:", error);
    return new Set();
  }
}

export default function AdminDashboard() {
  const { session, profile } = useAuth();
  const [active, setActive] = useState(
    () => sessionStorage.getItem("chd-admin-active-tab") || "overview"
  );
  const isMobile = useIsMobile();
  const readTicketStorageKey = `chd-admin-read-tickets-${session?.user?.id || "guest"}`;
  const [readTicketIds, setReadTicketIds] = useState(() => getStoredTicketReadIds(readTicketStorageKey));

  const [tickets, setTickets] = useState([]);
  const [ticketsLoading, setTicketsLoading] = useState(true);
  const [users, setUsers] = useState([]);
  const [usersLoading, setUsersLoading] = useState(true);
  const [offices, setOffices] = useState([]);
  const [officesLoading, setOfficesLoading] = useState(true);
  const [logs, setLogs] = useState([]);
  const [logsLoading, setLogsLoading] = useState(true);
  const [notifications, setNotifications] = useState([]);
  const [notifLoading, setNotifLoading] = useState(true);

  async function loadTickets() {
    setTicketsLoading(true);
    const { data, error } = await supabase
      .from("tickets")
      .select("*, offices:offices!tickets_assigned_office_fkey(office_id, office_name), profiles:profiles!tickets_user_id_fkey(name)")
      .order("created_at", { ascending: false });
    if (error) console.error("loadTickets error:", error);
    if (!error) setTickets(data || []);
    setTicketsLoading(false);
  }

  async function loadUsers() {
    setUsersLoading(true);
    const { data, error } = await supabase
      .from("profiles")
      .select("*, offices!profiles_office_id_fkey(office_name)")
      .order("name");
    if (error) console.error("loadUsers error:", error);
    if (!error) setUsers(data || []);
    setUsersLoading(false);
  }

  async function loadOffices() {
    setOfficesLoading(true);
    const { data, error } = await supabase
      .from("offices")
      .select("*, head:profiles!offices_head_user_id_fkey(name, email)")
      .order("office_name");
    if (error) console.error("loadOffices error:", error);
    if (!error) setOffices(data || []);
    setOfficesLoading(false);
  }

  async function loadLogs() {
    setLogsLoading(true);
    const { data, error } = await supabase
      .from("logs")
      .select("*, profiles(name)")
      .order("created_at", { ascending: false })
      .limit(500);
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

  useEffect(() => {
    loadTickets();
    loadUsers();
    loadOffices();
    loadLogs();
    loadNotifications();
    sessionStorage.setItem("chd-admin-active-tab", active);
  }, [active]);

  const unreadCount =
    notifications.filter((n) => !n.is_read).length +
    tickets.filter((ticket) => !readTicketIds.has(`ticket-${ticket.ticket_id}`)).length;

  return (
    <div className="chd-app-shell" style={{ flexDirection: isMobile ? "column" : "row" }}>
      <Sidebar
        role="Admin"
        userName={profile?.name || "System Admin"}
        items={NAV_ITEMS}
        activeId={active}
        onSelect={setActive}
        notifCount={unreadCount}
      />
      <div className="chd-main" style={isMobile ? { marginLeft: 0, width: "100%" } : undefined}>
        <div className="chd-content" style={isMobile ? { padding: "16px 14px" } : undefined}>
          {active === "overview" && (<Overview tickets={tickets} users={users} offices={offices} loading={ticketsLoading || usersLoading || officesLoading} onSelect={setActive} />)}
          {active === "logs" && <SystemLogs logs={logs} users={users} loading={logsLoading} />}
          {active === "tickets" && (
            <ManageTickets tickets={tickets} loading={ticketsLoading} offices={offices} onUpdated={loadTickets} />
          )}
          {active === "users" && <ManageUsers users={users} loading={usersLoading} onUpdated={loadUsers} />}
          {active === "offices" && (<ManageOffices offices={offices} loading={officesLoading} users={users} onUpdated={() => { loadOffices(); loadUsers(); }} />)}
          {active === "analytics" && <Analytics tickets={tickets} offices={offices} loading={ticketsLoading || officesLoading} />}
          {active === "transfer" && (<Transfers tickets={tickets} offices={offices} loading={ticketsLoading || officesLoading} onUpdated={loadTickets} />)}
          {active === "notifications" && (
            <Notifications
              userId={session?.user?.id}
              tickets={tickets}
              ticketsLoading={ticketsLoading}
              notifications={notifications}
              notificationsLoading={notifLoading}
              onRead={loadNotifications}
              readTicketStorageKey={readTicketStorageKey}
              readTicketIds={readTicketIds}
              setReadTicketIds={setReadTicketIds}
              offices={offices}
              onTicketsUpdated={loadTickets}
              onGoToTransfers={() => setActive("transfer")}
            />
          )}
        </div>
      </div>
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

function ConfidenceMeter({ pct }) {
  if (pct == null) return <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>—</span>;
  return (
    <div className="ai-meter">
      <div className="ai-meter-ring" style={{ "--pct": pct }}>{pct}%</div>
    </div>
  );
}

function StatCard({ label, value }) {
  return (
    <div className="card">
      <div style={{ fontSize: 28, fontFamily: "var(--font-display)" }}>{value}</div>
      <div style={{ fontSize: 13, color: "var(--ink-soft)" }}>{label}</div>
    </div>
  );
}

function TableScroll({ children }) {
  return <div style={{ overflowX: "auto", WebkitOverflowScrolling: "touch" }}>{children}</div>;
}

function SearchInput({ value, onChange, placeholder = "Search..." }) {
  return (
    <div style={{ position: "relative", flex: "1 1 220px", maxWidth: 360 }}>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        style={{ ...inputStyle, padding: "8px 12px", fontSize: 13 }}
      />
    </div>
  );
}

const ITEMS_PER_PAGE = 15;

function usePagination(items, pageSize = ITEMS_PER_PAGE) {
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

// Tracks open modals so Esc only closes the top-most one
const modalStack = [];

function Modal({ title, onClose, children, width = 420, className = "" }) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const entry = {};
    modalStack.push(entry);

    const onKeyDown = (e) => {
      if (e.key === "Escape" && modalStack[modalStack.length - 1] === entry) {
        onCloseRef.current?.();
      }
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      const i = modalStack.indexOf(entry);
      if (i !== -1) modalStack.splice(i, 1);
    };
  }, []);

  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(20, 10, 10, 0.45)", display: "grid", placeItems: "center", zIndex: 1000, padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} className={`card ${className}`} style={{ width: "100%", maxWidth: width, background: "var(--paper, #fff)" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>{title}</h3>
          <button onClick={onClose} aria-label="Close" className="btn btn-ghost" style={{ padding: "4px 10px", fontSize: 14, lineHeight: 1 }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const inputStyle = { width: "100%", padding: "10px 12px", borderRadius: 8, border: "1px solid var(--line)", fontSize: 14, fontFamily: "inherit", boxSizing: "border-box" };
const labelStyle = { display: "block", fontSize: 13, fontWeight: 600, marginBottom: 6 };

/* ---------------- sections ---------------- */

function Overview({ tickets, users, offices, loading, onSelect }) {
  const isMobile = useIsMobile();
  const transferredCount = tickets.filter((t) => t.status === "transferred").length;
  // null/undefined is_active counts as active
  const activeUsers = users.filter((u) => u.is_active !== false).length;

  const officeCounts = offices.map((o) => ({
    name: o.office_name,
    openTickets: tickets.filter((t) => t.assigned_office === o.office_id && t.status !== "resolved" && t.status !== "closed").length,
  }));

  return (
    <>
      <PageHeader title="System overview" subtitle="Real-time snapshot of the helpdesk across all offices." />
      <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(4, 1fr)", gap: isMobile ? 10 : 16, marginBottom: isMobile ? 20 : 28 }}>
        <StatCard label="Total tickets" value={tickets.length} />
        <StatCard label="Transferred" value={transferredCount} />
        <StatCard label="Active users" value={activeUsers} />
        <StatCard label="Offices" value={offices.length} />
      </div>

      {loading ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.4fr 1fr", gap: 20 }}>
          <div className="card">
            <h3>Latest tickets</h3>
            <TableScroll>
              <table className="chd-table">
                <thead><tr><th>Ticket</th><th>Office</th><th>Status</th></tr></thead>
                <tbody>
                  {tickets.slice(0, 13).map((t) => (
                    <tr key={t.ticket_id}>
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.offices?.office_name || "Unassigned"}</td>
                      <td><StatusBadge status={toDisplayStatus(t.status)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <button className="btn btn-ghost" style={{ marginTop: 14 }} onClick={() => onSelect("tickets")}>
              Manage all tickets →
            </button>
          </div>

          <div className="card">
            <h3>Offices at a glance</h3>
            {officeCounts.map((o) => (
              <div key={o.name} style={{ display: "flex", justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--line)", fontSize: 13 }}>
                <span>{o.name}</span>
                <strong style={{ color: o.openTickets > 3 ? "var(--danger)" : "var(--ink)" }}>{o.openTickets} open</strong>
              </div>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

const LOG_FILTERS = [
  { key: "all", label: "All", match: () => true },
  { key: "user", label: "User", match: (l) => !!l.user_id || !!l.profiles?.name },
  { key: "system", label: "System", match: (l) => !l.user_id && !l.profiles?.name },
];

function SystemLogs({ logs, users, loading }) {
  const [selectedLog, setSelectedLog] = useState(null);
  const [logFilter, setLogFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const filterRef = useRef(null);

  const userMap = useMemo(
    () => new Map(users.map((u) => [String(u.user_id).toLowerCase(), u.name])),
    [users]
  );

  // Close the dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e) => {
      if (filterRef.current && !filterRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const counts = useMemo(() => {
    const result = {};
    LOG_FILTERS.forEach((f) => {
      result[f.key] = logs.filter(f.match).length;
    });
    return result;
  }, [logs]);

  const activeFilter = LOG_FILTERS.find((f) => f.key === logFilter) || LOG_FILTERS[0];
  const query = search.trim().toLowerCase();

  const filteredLogs = useMemo(
    () =>
      logs.filter((l) => {
        if (!activeFilter.match(l)) return false;
        if (!query) return true;

        const ticketCode = l.ticket_id != null ? formatTicketCode(l.ticket_id) : "";
        return [
          ticketCode,                      // e.g. TCK-0012
          l.ticket_id,                     // e.g. 12
          l.profiles?.name || "System",    // user name, or "System"
          replaceUserIds(l.action, userMap),
          replaceUserIds(l.description, userMap),
          l.module,
        ].some((v) => String(v ?? "").toLowerCase().includes(query));
      }),
    [logs, activeFilter, query, userMap]
  );

  const pg = usePagination(filteredLogs, ITEMS_PER_PAGE);

  return (
    <>
      <PageHeader title="System logs" subtitle="Retrieved from the Logs database." />
      <div className="card">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 16 }}>
          {/* Filter dropdown */}
          <div ref={filterRef} style={{ position: "relative", display: "inline-block" }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
            >
              Filter by: {activeFilter.label} ▾
            </button>

            {menuOpen && (
              <ul
                role="listbox"
                aria-label="Filter logs by source"
                style={{
                  position: "absolute",
                  top: "100%",
                  left: 0,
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
                {LOG_FILTERS.map((f) => (
                  <li key={f.key} role="option" aria-selected={logFilter === f.key}>
                    <button
                      type="button"
                      onClick={() => { setLogFilter(f.key); pg.setPage(1); setMenuOpen(false); }}
                      style={{
                        width: "100%",
                        display: "flex",
                        justifyContent: "space-between",
                        padding: "8px 10px",
                        background: logFilter === f.key ? "var(--maroon-050)" : "transparent",
                        color: "var(--ink)",
                        fontWeight: logFilter === f.key ? 700 : 400,
                        fontSize: 13,
                        borderRadius: 4,
                        textAlign: "left",
                        border: "none",
                        cursor: "pointer",
                      }}
                    >
                      <span>{f.label}</span>
                      <span style={{ color: "var(--ink-soft)" }}>{counts[f.key]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <SearchInput
            value={search}
            onChange={(v) => { setSearch(v); pg.setPage(1); }}
            placeholder="Search ticket no., user, system..."
          />
        </div>

        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : logs.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No log entries yet.</p>
        ) : filteredLogs.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No logs match your search or filter.</p>
        ) : (
          <>
            {pg.pageItems.map((l) => (
              <button
                key={l.log_id}
                type="button"
                onClick={() => setSelectedLog(l)}
                style={{ width: "100%", display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6, padding: "12px 0", border: "none", borderBottom: "1px solid var(--line)", background: "transparent", color: "inherit", textAlign: "left", cursor: "pointer" }}
              >
                <span style={{ fontSize: 14 }}>
                  <strong>{l.profiles?.name || "System"}</strong> - {replaceUserIds(l.action, userMap)}
                </span>
                <span style={{ fontSize: 12, color: "var(--ink-soft)", whiteSpace: "nowrap" }}>{timeAgo(l.created_at)}</span>
              </button>
            ))}
            <Pagination pg={pg} noun="log" />
          </>
        )}
      </div>

      {selectedLog && (
        <Modal title="System log details" onClose={() => setSelectedLog(null)} width={520}>
          <div style={{ display: "grid", gap: 12 }}>
            {selectedLog.ticket_id != null && (
              <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Ticket</span>
                <strong style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}>{formatTicketCode(selectedLog.ticket_id)}</strong>
              </div>
            )}
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>User</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{selectedLog.profiles?.name || "System"}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Action</span>
              <span style={{ fontSize: 14, textAlign: "right", maxWidth: 340 }}>
                {replaceUserIds(selectedLog.action, userMap)}
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Description</span>
              <span style={{ fontSize: 14, textAlign: "right", maxWidth: 340 }}>
                {replaceUserIds(selectedLog.description, userMap) || "—"}
              </span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Module</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{selectedLog.module || "—"}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Time</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{new Date(selectedLog.created_at).toLocaleString()}</span>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

const TICKET_FILTER_OPTIONS = ["All", "Open", "In Progress", "Resolved", "Transferred"];

function ManageTickets({ tickets, loading, offices, onUpdated }) {
  const [filter, setFilter] = useState("All");
  const [search, setSearch] = useState("");
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const filterRef = useRef(null);

  const filterMap = {
    Open: ["pending"],
    "In Progress": ["in_progress"],
    Resolved: ["resolved", "closed"],
    Transferred: ["transferred"],
  };

  // Close the dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e) => {
      if (filterRef.current && !filterRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const countFor = (option) =>
    option === "All"
      ? tickets.length
      : tickets.filter((t) => filterMap[option].includes(t.status)).length;

  const query = search.trim().toLowerCase();

  const filtered = tickets.filter((t) => {
    const matchesStatus = filter === "All" || filterMap[filter].includes(t.status);
    if (!matchesStatus) return false;
    if (!query) return true;

    return [
      formatTicketCode(t.ticket_id),
      t.profiles?.name,
      t.concern_text,
      t.offices?.office_name || "Unassigned",
      toDisplayStatus(t.status),
    ].some((v) => String(v || "").toLowerCase().includes(query));
  });

  const pg = usePagination(filtered, ITEMS_PER_PAGE);

  return (
    <>
      <PageHeader
        title="All tickets"
        subtitle="List of all submitted tickets and their offices. Open a ticket to transfer it to another office."
      />

      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 16 }}>
        {/* Filter dropdown */}
        <div ref={filterRef} style={{ position: "relative" }}>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
            onClick={() => setMenuOpen((o) => !o)}
            aria-haspopup="listbox"
            aria-expanded={menuOpen}
          >
            Filter by: {filter} ▾
          </button>

          {menuOpen && (
            <ul
              role="listbox"
              aria-label="Filter tickets by status"
              style={{
                position: "absolute",
                top: "100%",
                left: 0,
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
              {TICKET_FILTER_OPTIONS.map((option) => (
                <li key={option} role="option" aria-selected={filter === option}>
                  <button
                    type="button"
                    onClick={() => { setFilter(option); pg.setPage(1); setMenuOpen(false); }}
                    style={{
                      width: "100%",
                      display: "flex",
                      justifyContent: "space-between",
                      padding: "8px 10px",
                      background: filter === option ? "var(--maroon-050)" : "transparent",
                      color: "var(--ink)",
                      fontWeight: filter === option ? 700 : 400,
                      fontSize: 13,
                      borderRadius: 4,
                      textAlign: "left",
                      border: "none",
                      cursor: "pointer",
                    }}
                  >
                    <span>{option}</span>
                    <span style={{ color: "var(--ink-soft)" }}>{countFor(option)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <SearchInput
          value={search}
          onChange={(v) => { setSearch(v); pg.setPage(1); }}
          placeholder="Search ticket, name, concern, office..."
        />

        <button
          type="button"
          className="btn btn-ghost"
          style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
          onClick={() => downloadTicketsCsv(filtered, "tickets.csv")}
          disabled={loading || filtered.length === 0}
        >
          ⬇ Download CSV
        </button>
      </div>

      <div className="card">
        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : filtered.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets match your search or filter.</p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead>
                  <tr>
                    <th>Ticket</th>
                    <th>Submitted by</th>
                    <th>Concern</th>
                    <th>Office</th>
                    <th>AI confidence</th>
                    <th>Status</th>
                    <th>Submitted</th>
                  </tr>
                </thead>
                <tbody>
                  {pg.pageItems.map((t) => (
                    <tr
                      key={t.ticket_id}
                      onClick={() => setSelectedTicket(t)}
                      style={{ cursor: "pointer" }}
                    >
                      <td style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</td>
                      <td>{t.profiles?.name || "Unknown user"}</td>
                      <td>
                        {t.concern_text.slice(0, 50)}
                        {t.concern_text.length > 50 ? "..." : ""}
                      </td>
                      <td>{t.offices?.office_name || "Unassigned"}</td>
                      <td><ConfidenceMeter pct={t.classification_confidence} /></td>
                      <td><StatusBadge status={toDisplayStatus(t.status)} /></td>
                      <td style={{ whiteSpace: "nowrap", fontSize: 12, color: "var(--ink-soft)" }}>
                        {timeAgo(t.created_at)}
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

      {selectedTicket && (
        <TicketStatusModal
          ticket={selectedTicket}
          offices={offices}
          onUpdated={onUpdated}
          onClose={() => setSelectedTicket(null)}
        />
      )}
    </>
  );
}

const FILTERS = [
  { key: "all", label: "All", match: () => true },
  { key: "student", label: "Students", match: (r) => r === "student" },
  { key: "staff", label: "Faculty & Staff", match: (r) => r === "staff" || r === "faculty" },
  { key: "admin", label: "Admin", match: (r) => r === "admin" },
];

function ManageUsers({ users, loading, onUpdated }) {
  const { session } = useAuth();
  const [roleFilter, setRoleFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [actionError, setActionError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const filterRef = useRef(null);

  // Close the dropdown when clicking outside or pressing Escape
  useEffect(() => {
    if (!menuOpen) return;
    const onClickOutside = (e) => {
      if (filterRef.current && !filterRef.current.contains(e.target)) setMenuOpen(false);
    };
    const onKeyDown = (e) => { if (e.key === "Escape") setMenuOpen(false); };
    document.addEventListener("mousedown", onClickOutside);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onClickOutside);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const toggleStatus = async (userId, current) => {
    setActionError("");

    if (userId === session?.user?.id) {
      setActionError("You can't suspend your own account.");
      return;
    }

    // Treat null/undefined as active, so `current` is always a real boolean
    const isActive = current !== false;

    const { data, error } = await supabase
      .from("profiles")
      .update({ is_active: !isActive })
      .eq("user_id", userId)
      .select("user_id, is_active")
      .maybeSingle();

    if (error || !data) {
      console.error("toggleStatus failed:", error || "No row updated (check RLS policies).");
      setActionError(error?.message || "Status was not saved. Check your update permissions on profiles.");
      return;
    }

    const { error: logError } = await supabase.from("logs").insert({
      action: `Admin ${isActive ? "suspended" : "reactivated"} user ${userId}`,
      module: "User Management",
    });
    if (logError) console.error("Log insert failed:", logError);

    onUpdated?.();
  };

  const counts = useMemo(() => {
    const result = {};
    FILTERS.forEach((f) => {
      result[f.key] = users.filter((u) => f.match(u.role)).length;
    });
    return result;
  }, [users]);

  const activeFilter = FILTERS.find((f) => f.key === roleFilter) || FILTERS[0];

  const query = search.trim().toLowerCase();

  const filteredUsers = useMemo(
    () =>
      users.filter((u) => {
        if (!activeFilter.match(u.role)) return false;
        if (!query) return true;

        return [
          u.name,
          u.email,
          u.role === "staff" ? "Faculty & Staff" : u.role,
          u.is_active !== false ? "Active" : "Suspended",
        ].some((v) => String(v || "").toLowerCase().includes(query));
      }),
    [users, activeFilter, query]
  );

  const pg = usePagination(filteredUsers, ITEMS_PER_PAGE);

  return (
    <>
      <PageHeader title="Users" subtitle="Saved to and retrieved from the User database." />
      <div className="card">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 16 }}>
          {/* Filter dropdown */}
          <div ref={filterRef} style={{ position: "relative", display: "inline-block" }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: "8px 14px", fontSize: 13, whiteSpace: "nowrap" }}
              onClick={() => setMenuOpen((o) => !o)}
              aria-haspopup="listbox"
              aria-expanded={menuOpen}
            >
              Filter by: {activeFilter.label} ▾
            </button>

            {menuOpen && (
              <ul
                role="listbox"
                aria-label="Filter users by role"
                style={{
                  position: "absolute",
                  top: "100%",
                  left: 0,
                  marginTop: 4,
                  minWidth: 200,
                  padding: 4,
                  listStyle: "none",
                  background: "var(--surface, #fff)",
                  border: "1px solid var(--line)",
                  borderRadius: 6,
                  boxShadow: "0 6px 18px rgba(0,0,0,0.12)",
                  zIndex: 20,
                }}
              >
                {FILTERS.map((f) => (
                  <li key={f.key} role="option" aria-selected={roleFilter === f.key}>
                    <button
                      type="button"
                      onClick={() => { setRoleFilter(f.key); pg.setPage(1); setMenuOpen(false); }}
                      style={{
                        width: "100%",
                        display: "flex",
                        justifyContent: "space-between",
                        padding: "8px 10px",
                        background: roleFilter === f.key ? "var(--maroon-050)" : "transparent",
                        color: "var(--ink)",
                        fontWeight: roleFilter === f.key ? 700 : 400,
                        fontSize: 13,
                        borderRadius: 4,
                        textAlign: "left",
                        border: "none",
                        cursor: "pointer",
                      }}
                    >
                      <span>{f.label}</span>
                      <span style={{ color: "var(--ink-soft)" }}>{counts[f.key]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <SearchInput
            value={search}
            onChange={(v) => { setSearch(v); pg.setPage(1); }}
            placeholder="Search name, email, role..."
          />
        </div>

        {actionError && (
          <p style={{ fontSize: 13, color: "var(--danger)", marginBottom: 14 }}>{actionError}</p>
        )}

        {loading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : filteredUsers.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No users match your search or filter.</p>
        ) : (
          <>
            <TableScroll>
              <table className="chd-table">
                <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {pg.pageItems.map((u) => {
                    const isActive = u.is_active !== false;
                    return (
                      <tr key={u.user_id}>
                        <td>{u.name}</td>
                        <td style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{u.email}</td>
                        <td style={{ textTransform: "capitalize" }}>{u.role === "staff" ? "Faculty & Staff" : u.role}</td>
                        <td>
                          <span className={isActive ? "badge badge-resolved" : "badge badge-transferred"}>
                            {isActive ? "Active" : "Suspended"}
                          </span>
                        </td>
                        <td>
                          <button
                            className="btn btn-ghost"
                            style={{ padding: "6px 12px", fontSize: 12, whiteSpace: "nowrap" }}
                            onClick={() => toggleStatus(u.user_id, isActive)}
                            disabled={u.user_id === session?.user?.id}
                          >
                            {isActive ? "Suspend" : "Reactivate"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableScroll>
            <Pagination pg={pg} noun="user" />
          </>
        )}
      </div>
    </>
  );
}

function OfficeForm({ staff, office, onCancel, onSubmit, submitting, submitError }) {
  const [name, setName] = useState(office?.office_name || "");
  const [location, setLocation] = useState(office?.location || "");
  const [contactEmail, setContactEmail] = useState(office?.contact_email || "");
  const [headId, setHeadId] = useState(office?.head_user_id || "");
  const [error, setError] = useState("");

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    const trimmedName = name.trim();
    const trimmedLocation = location.trim();
    const trimmedEmail = contactEmail.trim();

    if (!trimmedName) { setError("Office name is required."); return; }
    if (trimmedName.length > 150) { setError("Office name must be 150 characters or fewer."); return; }
    if (trimmedLocation.length > 255) { setError("Location must be 255 characters or fewer."); return; }
    if (trimmedEmail) {
      if (trimmedEmail.length > 150) { setError("Contact email must be 150 characters or fewer."); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
        setError("Please enter a valid contact email.");
        return;
      }
    }
    if (!headId) { setError("Please select a head for this office."); return; }

    await onSubmit({
      office_name: trimmedName,
      location: trimmedLocation || null,
      contact_email: trimmedEmail || null,
      head_user_id: headId,
    });
  };

  return (
    <form onSubmit={handleSubmit}>
      <div style={{ marginBottom: 14 }}>
        <label style={labelStyle} htmlFor="office-name">Office name</label>
        <input
          id="office-name"
          style={inputStyle}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Student Affairs"
          maxLength={150}
          autoFocus
        />
      </div>

      <div style={{ marginBottom: 14 }}>
        <label style={labelStyle} htmlFor="office-location">
          Location <span style={{ fontWeight: 400, color: "var(--ink-soft)" }}>(optional)</span>
        </label>
        <input
          id="office-location"
          style={inputStyle}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="e.g. Main Building, 2nd Floor, Room 204"
          maxLength={255}
        />
      </div>

      <div style={{ marginBottom: 14 }}>
        <label style={labelStyle} htmlFor="office-email">
          Contact email <span style={{ fontWeight: 400, color: "var(--ink-soft)" }}>(optional)</span>
        </label>
        <input
          id="office-email"
          type="email"
          style={inputStyle}
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          placeholder="e.g. studentaffairs@spc.edu.ph"
          maxLength={150}
        />
      </div>

      <div style={{ marginBottom: 14 }}>
        <label style={labelStyle} htmlFor="office-head">Office head</label>
        {staff.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No Faculty & Staff accounts available. Add one under Manage Users first.</p>
        ) : (
          <select id="office-head" style={inputStyle} value={headId} onChange={(e) => setHeadId(e.target.value)}>
            <option value="">Select a staff member…</option>
            {staff.map((u) => (
              <option key={u.user_id} value={u.user_id}>{u.name} — {u.email}</option>
            ))}
          </select>
        )}
      </div>

      {(error || submitError) && <p style={{ fontSize: 13, color: "var(--danger)", marginBottom: 14 }}>{error || submitError}</p>}

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={staff.length === 0 || submitting}>
          {submitting ? "Saving..." : office ? "Save changes" : "Add office"}
        </button>
      </div>
    </form>
  );
}

function OfficeStaffManager({ office, users, offices, onChanged }) {
  const [selectedId, setSelectedId] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState("");

  const headIds = new Set(offices.map((o) => o.head_user_id).filter(Boolean));

  // Staff already linked to this office
  const members = users.filter(
    (u) =>
      u.role === "staff" &&
      (u.office_id === office.office_id || u.user_id === office.head_user_id)
  );

  // Active staff not in this office and not heading another office
  const available = users.filter(
    (u) =>
      u.role === "staff" &&
      u.is_active !== false &&
      u.office_id !== office.office_id &&
      !headIds.has(u.user_id)
  );

  const writeLog = async (action) => {
    const { error: logError } = await supabase.from("logs").insert({
      office_id: office.office_id,
      action,
      module: "Office Management",
    });
    if (logError) console.error("Log insert failed:", logError);
  };

  const handleAdd = async () => {
    if (!selectedId) return;
    setError("");
    setBusyId("add");

    const person = users.find((u) => u.user_id === selectedId);

    const { data, error: updateError } = await supabase
      .from("profiles")
      .update({ office_id: office.office_id })
      .eq("user_id", selectedId)
      .select("user_id")
      .maybeSingle();

    if (updateError || !data) {
      console.error("Add staff failed:", updateError || "No row updated (check RLS policies).");
      setError(updateError?.message || "Could not add this staff member. Check your update permissions on profiles.");
      setBusyId(null);
      return;
    }

    await writeLog(`Admin added ${person?.name || selectedId} to ${office.office_name}`);
    setSelectedId("");
    setBusyId(null);
    onChanged?.();
  };

  const handleRemove = async (person) => {
    if (person.user_id === office.head_user_id) {
      setError("You can't remove the office head. Change the head first, then remove them.");
      return;
    }
    if (!window.confirm(`Remove ${person.name} from ${office.office_name}?`)) return;

    setError("");
    setBusyId(person.user_id);

    const { data, error: updateError } = await supabase
      .from("profiles")
      .update({ office_id: null })
      .eq("user_id", person.user_id)
      .eq("office_id", office.office_id)
      .select("user_id")
      .maybeSingle();

    if (updateError || !data) {
      console.error("Remove staff failed:", updateError || "No row updated (check RLS policies).");
      setError(updateError?.message || "Could not remove this staff member. Check your update permissions on profiles.");
      setBusyId(null);
      return;
    }

    await writeLog(`Admin removed ${person.name} from ${office.office_name}`);
    setBusyId(null);
    onChanged?.();
  };

  return (
    <div style={{ marginTop: 20, paddingTop: 16, borderTop: "1px solid var(--line)" }}>
      <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>
        Staff members <span style={{ fontWeight: 400, color: "var(--ink-soft)" }}>({members.length})</span>
      </h4>

      {members.length === 0 ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: "0 0 12px" }}>No staff members yet.</p>
      ) : (
        <div style={{ marginBottom: 12 }}>
          {members.map((m) => {
            const isHead = m.user_id === office.head_user_id;
            return (
              <div
                key={m.user_id}
                style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, padding: "8px 0", borderBottom: "1px solid var(--line)" }}
              >
                <div style={{ minWidth: 0, fontSize: 13 }}>
                  <div style={{ fontWeight: 600 }}>{m.name}</div>
                  <div style={{ fontSize: 12, color: "var(--ink-soft)", wordBreak: "break-all" }}>{m.email}</div>
                </div>
                {isHead ? (
                  <span className="badge badge-resolved">Head</span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: "5px 10px", fontSize: 12, whiteSpace: "nowrap", color: "var(--danger)" }}
                    onClick={() => handleRemove(m)}
                    disabled={busyId === m.user_id}
                  >
                    {busyId === m.user_id ? "Removing..." : "Remove"}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      <label style={labelStyle} htmlFor="office-add-staff">Add staff member</label>
      {available.length === 0 ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: 0 }}>
          No more Faculty & Staff accounts available.
        </p>
      ) : (
        <div style={{ display: "flex", gap: 8 }}>
          <select
            id="office-add-staff"
            style={inputStyle}
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
          >
            <option value="">Select a staff member…</option>
            {available.map((u) => (
              <option key={u.user_id} value={u.user_id}>
                {u.name} — {u.email}
                {u.offices?.office_name ? ` (moves from ${u.offices.office_name})` : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary"
            style={{ padding: "8px 16px", fontSize: 13, whiteSpace: "nowrap" }}
            onClick={handleAdd}
            disabled={!selectedId || busyId === "add"}
          >
            {busyId === "add" ? "Adding..." : "+ Add"}
          </button>
        </div>
      )}

      {error && <p style={{ fontSize: 13, color: "var(--danger)", margin: "10px 0 0" }}>{error}</p>}
    </div>
  );
}

function ManageOffices({ offices, loading, users, onUpdated }) {
  const isMobile = useIsMobile();
  const [modalOpen, setModalOpen] = useState(false);
  const [editingOffice, setEditingOffice] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const staffOptions = users.filter((u) => u.role === "staff" && (u.is_active !== false || u.user_id === editingOffice?.head_user_id));

  const handleAddOffice = async (payload) => {
    setSubmitting(true);
    setSubmitError("");

    const { data: newOffice, error: officeError } = await supabase
      .from("offices")
      .insert(payload)
      .select()
      .single();

    if (officeError) {
      console.error("Add office failed:", officeError);
      setSubmitError(officeError.message || "Could not add this office.");
      setSubmitting(false);
      return;
    }

    const { error: profileError } = await supabase
      .from("profiles")
      .update({ office_id: newOffice.office_id })
      .eq("user_id", payload.head_user_id);

    if (profileError) {
      console.error("Linking head to office failed:", profileError);
    }

    setSubmitting(false);
    onUpdated?.();
    setModalOpen(false);
  };

  const handleEditOffice = async (payload) => {
    setSubmitting(true);
    setSubmitError("");
    const { error: officeError } = await supabase
      .from("offices")
      .update(payload)
      .eq("office_id", editingOffice.office_id);

    if (officeError) {
      console.error("Update office failed:", officeError);
      setSubmitError(officeError.message || "Could not update this office.");
      setSubmitting(false);
      return;
    }

    if (payload.head_user_id !== editingOffice.head_user_id) {

      const { error: newHeadError } = await supabase
        .from("profiles")
        .update({ office_id: editingOffice.office_id })
        .eq("user_id", payload.head_user_id);
      if (newHeadError) {
        console.error("Linking new office head failed:", newHeadError);
        setSubmitError(newHeadError.message || "Office saved, but the new head could not be linked.");
        setSubmitting(false);
        onUpdated?.();
        return;
      }
    }

    setSubmitting(false);
    onUpdated?.();
    setModalOpen(false);
  };

  return (
    <>
      <PageHeader title="Offices" subtitle="Saved to and retrieved from the Offices database." />
      {loading ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)", gap: 16 }}>
          {offices.map((o) => (
            <div key={o.office_id} className="card">
              <h3 style={{ fontSize: 16 }}>{o.office_name}</h3>
              <p style={{ fontSize: 13, margin: "4px 0" }}> Staff: {users.filter((u) => u.role === "staff" && u.office_id === o.office_id).length}</p>
              <p style={{ fontSize: 13, margin: "4px 0" }}>Location: {o.location || "—"}</p>
              <p style={{ fontSize: 13, margin: "4px 0", wordBreak: "break-word" }}>
                Email: {o.contact_email || "—"}
              </p>
              <button type="button" className="btn btn-primary" style={{ padding: "6px 12px", fontSize: 12, marginTop: 10 }} onClick={() => { setEditingOffice(o); setSubmitError(""); setModalOpen(true); }}>
                Edit office
              </button>
            </div>
          ))}
          <div className="card" style={{ display: "grid", placeItems: "center", border: "1.5px dashed var(--line)" }}>
            <button className="btn btn-primary" onClick={() => { setEditingOffice(null); setSubmitError(""); setModalOpen(true); }}>+ Add office</button>
          </div>
        </div>
      )}

        {modalOpen && (
        <Modal title={editingOffice ? "Edit office" : "Add office"} onClose={() => setModalOpen(false)} width={520}>
          <div style={{ maxHeight: "75vh", overflowY: "auto", paddingRight: 4 }}>
            <OfficeForm
              key={editingOffice?.office_id || "new-office"}
              staff={staffOptions}
              office={editingOffice}
              onCancel={() => setModalOpen(false)}
              onSubmit={editingOffice ? handleEditOffice : handleAddOffice}
              submitting={submitting}
              submitError={submitError}
            />

            {editingOffice && (
              <OfficeStaffManager
                office={editingOffice}
                users={users}
                offices={offices}
                onChanged={onUpdated}
              />
            )}
          </div>
        </Modal>
      )}
    </>
  );
}

const STATUS_META = [
  { key: "open", label: "Open", color: "#e0a030", match: ["pending"] },
  { key: "progress", label: "In Progress", color: "#3b82f6", match: ["in_progress"] },
  { key: "resolved", label: "Resolved", color: "#2e9e6b", match: ["resolved", "closed"] },
  { key: "transferred", label: "Transferred", color: "#8b5cf6", match: ["transferred"] },
];

const SEVERITY_COLOR = {
  high: "var(--danger, #c0392b)",
  medium: "#b7791f",
  low: "var(--success, #2e9e6b)",
};

function SeverityPill({ level }) {
  const color = SEVERITY_COLOR[level] || SEVERITY_COLOR.low;
  return (
    <span style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.4, color, border: `1px solid ${color}`, borderRadius: 999, padding: "2px 8px", whiteSpace: "nowrap" }}>
      {level}
    </span>
  );
}

function SectionTitle({ children, hint }) {
  return (
    <div style={{ marginBottom: 14 }}>
      <h3 style={{ margin: 0, fontSize: 16 }}>{children}</h3>
      {hint && <p style={{ margin: "2px 0 0", fontSize: 12, color: "var(--ink-soft)" }}>{hint}</p>}
    </div>
  );
}

const REPORT_KEY = "chd-analytics-report";

function loadSavedReport() {
  try {
    const raw = localStorage.getItem(REPORT_KEY);
    if (!raw) return { report: null, generatedAt: null };
    const parsed = JSON.parse(raw);
    return {
      report: parsed.report || null,
      generatedAt: parsed.generatedAt ? new Date(parsed.generatedAt) : null,
    };
  } catch {
    return { report: null, generatedAt: null };
  }
}

function saveReport(report, generatedAt) {
  try {
    localStorage.setItem(
      REPORT_KEY,
      JSON.stringify({ report, generatedAt: generatedAt.toISOString() })
    );
  } catch (e) {
    console.error("Could not save report:", e);
  }
}

function Analytics({ tickets, offices, loading }) {
  const isMobile = useIsMobile();
  const [saved] = useState(loadSavedReport);
  const [report, setReport] = useState(saved.report);
  const [generating, setGenerating] = useState(false);
  const [reportError, setReportError] = useState("");
  const [generatedAt, setGeneratedAt] = useState(saved.generatedAt);
  const [copied, setCopied] = useState(false);

  const stats = useMemo(() => {
    const now = Date.now();
    const isActive = (t) => t.status !== "resolved" && t.status !== "closed";
    const last30 = tickets.filter((t) => now - new Date(t.created_at).getTime() <= 30 * 864e5);

    const statusCounts = STATUS_META.map((s) => ({
      ...s,
      count: tickets.filter((t) => s.match.includes(t.status)).length,
    }));

    const resolvedWithTimes = tickets.filter((t) => t.resolved_at);
    const avgResolutionHrs = resolvedWithTimes.length
      ? Number(
          (
            resolvedWithTimes.reduce(
              (sum, t) => sum + (new Date(t.resolved_at) - new Date(t.created_at)) / 36e5,
              0
            ) / resolvedWithTimes.length
          ).toFixed(1)
        )
      : null;

    const resolvedCount = statusCounts.find((s) => s.key === "resolved").count;
    const resolutionRate = tickets.length ? Math.round((resolvedCount / tickets.length) * 100) : 0;

    const byOffice = offices.map((o) => {
      const mine = tickets.filter((t) => t.assigned_office === o.office_id);
      return { name: o.office_name, active: mine.filter(isActive).length, total: mine.length };
    });

    const unassigned = tickets.filter((t) => t.assigned_office == null && isActive(t)).length;

    const daily = Array.from({ length: 7 }, (_, i) => {
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      start.setDate(start.getDate() - (6 - i));
      const end = new Date(start);
      end.setDate(start.getDate() + 1);
      return {
        label: start.toLocaleDateString(undefined, { weekday: "short" }),
        count: tickets.filter((t) => {
          const c = new Date(t.created_at);
          return c >= start && c < end;
        }).length,
      };
    });

    return { last30: last30.length, statusCounts, avgResolutionHrs, resolutionRate, byOffice, unassigned, daily };
  }, [tickets, offices]);

  const maxOffice = Math.max(...stats.byOffice.map((o) => o.active), 1);
  const maxDaily = Math.max(...stats.daily.map((d) => d.count), 1);

  async function handleGenerate() {
    setGenerating(true);
    setReportError("");
    setCopied(false);

    const payload = {
      stats: {
        totalTickets: tickets.length,
        ticketsLast30Days: stats.last30,
        avgResolutionHours: stats.avgResolutionHrs,
        resolutionRatePercent: stats.resolutionRate,
        unassignedActive: stats.unassigned,
        byStatus: Object.fromEntries(stats.statusCounts.map((s) => [s.label, s.count])),
        byOffice: stats.byOffice,
      },
      // No names/emails are sent; concerns are truncated and capped to keep the request small
      tickets: tickets.slice(0, 120).map((t) => ({
        code: formatTicketCode(t.ticket_id),
        status: toDisplayStatus(t.status),
        office: t.offices?.office_name || "Unassigned",
        concern: (t.concern_text || "").slice(0, 200),
        aiConfidence: t.classification_confidence,
        escalation: t.escalation_level,
        transferReason: t.transfer_reason,
        createdAt: t.created_at,
        resolvedAt: t.resolved_at,
      })),
    };

    try {
      const result = await generateTicketReport(payload);
      const now = new Date();
      saveReport(result, now);
      setReport(result);
      setGeneratedAt(now);
    } catch (err) {
      const msg = String(err?.message || err);
      if (/429|RESOURCE_EXHAUSTED/i.test(msg)) {
        setReportError("AI quota reached. Please wait a minute and try again.");
      } else if (/404|not found/i.test(msg)) {
        setReportError("AI model not found. Check the model name in ai.js.");
      } else if (/JSON/i.test(msg)) {
        setReportError("The AI response was incomplete. Please try again.");
      } else {
        setReportError(`The AI couldn't generate a report: ${msg.slice(0, 120)}`);
      }
    }
    setGenerating(false);
  }

  function reportToText() {
    if (!report) return "";
    const lines = [
      "HELPDESK ANALYTICS REPORT",
      `Generated: ${generatedAt?.toLocaleString() || ""}`,
      "",
      "SUMMARY",
      report.summary,
      "",
      "STATUS INSIGHTS",
      `Open: ${report.status_insights.open}`,
      `In Progress: ${report.status_insights.in_progress}`,
      `Resolved: ${report.status_insights.resolved}`,
      "",
      "OFFICE INSIGHTS",
      ...report.office_insights.map((o) => `- [${o.severity.toUpperCase()}] ${o.office}: ${o.observation}`),
      "",
      "RECURRING THEMES",
      ...report.recurring_themes.map((t) => `- ${t.theme} (~${t.approx_count})`),
      "",
      "RECOMMENDATIONS",
      ...report.recommendations.map((r) => `- [${r.priority.toUpperCase()}] ${r.action}`),
      "",
      "NEEDS ATTENTION",
      ...report.attention_tickets.map((t) => `- ${t.code}: ${t.reason}`),
    ];
    return lines.join("\n");
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(reportToText());
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch (e) {
      console.error("Copy failed:", e);
    }
  }

  function handlePrint() {
  downloadReportPdf({
    report,
    generatedAt,
    kpis,
    statusCounts: stats.statusCounts,
    filename: `SPC-Helpdesk-Analytics-Report-${(generatedAt || new Date()).toISOString().slice(0, 10)}.pdf`,
  });
}

  const kpis = [
    { label: "Tickets (30 days)", value: stats.last30 },
    { label: "Avg. resolution time", value: stats.avgResolutionHrs == null ? "—" : `${stats.avgResolutionHrs}h` },
    { label: "Resolution rate", value: `${stats.resolutionRate}%` },
    { label: "Unassigned (active)", value: stats.unassigned },
  ];

  return (
    <>
      <style>{`
        @keyframes chd-spin { to { transform: rotate(360deg); } }
        @keyframes chd-fade-up { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
        .chd-report-section { animation: chd-fade-up .35s ease both; }
        .chd-bar { transition: height .5s ease, width .5s ease; }
      `}</style>

      {/* Header + action */}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "flex-end", gap: 12, marginBottom: isMobile ? 18 : 26 }}>
        <div>
          <h1 style={{ fontSize: isMobile ? 22 : 28, marginTop: 6 }}>Analytics</h1>
          <p style={{ fontSize: 14 }}>Live ticket metrics, plus an AI-written report across Open, In Progress and Resolved tickets.</p>
        </div>
        <button
          className="btn btn-primary"
          onClick={handleGenerate}
          disabled={generating || loading || tickets.length === 0}
          style={{ display: "inline-flex", alignItems: "center", gap: 8, padding: "10px 18px", width: isMobile ? "100%" : "auto", justifyContent: "center" }}
        >
          {generating ? (
            <>
              <span style={{ width: 14, height: 14, border: "2px solid rgba(255,255,255,.4)", borderTopColor: "#fff", borderRadius: "50%", animation: "chd-spin .7s linear infinite" }} />
              Generating report...
            </>
          ) : (
            <>✦ {report ? "Regenerate report" : "Generate report"}</>
          )}
        </button>
      </div>

      {loading ? (
        <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
      ) : (
        <>
          {/* KPIs */}
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(4, 1fr)", gap: isMobile ? 10 : 16, marginBottom: 20 }}>
            {kpis.map((k) => (
              <StatCard key={k.label} label={k.label} value={k.value} />
            ))}
          </div>

          {/* Status breakdown */}
          <div className="card" style={{ marginBottom: 20 }}>
            <SectionTitle hint="Share of all tickets by current status">Status breakdown</SectionTitle>
            {tickets.length === 0 ? (
              <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No tickets yet.</p>
            ) : (
              <>
                <div style={{ display: "flex", height: 14, borderRadius: 999, overflow: "hidden", background: "var(--line)" }}>
                  {stats.statusCounts.map((s) => (
                    <div
                      key={s.key}
                      className="chd-bar"
                      title={`${s.label}: ${s.count}`}
                      style={{ width: `${(s.count / tickets.length) * 100}%`, background: s.color }}
                    />
                  ))}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "repeat(2, 1fr)" : "repeat(4, 1fr)", gap: 12, marginTop: 16 }}>
                  {stats.statusCounts.map((s) => (
                    <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      <span style={{ width: 10, height: 10, borderRadius: 3, background: s.color, flexShrink: 0 }} />
                      <div>
                        <div style={{ fontSize: 18, fontFamily: "var(--font-display)", lineHeight: 1.1 }}>{s.count}</div>
                        <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>{s.label}</div>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>

          {/* Charts row */}
          <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1.4fr 1fr", gap: 20, marginBottom: 20 }}>
            <div className="card">
              <SectionTitle hint="Active tickets (not resolved/closed) per office">Open tickets by office</SectionTitle>
              {stats.byOffice.length === 0 ? (
                <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No offices yet.</p>
              ) : (
                <div style={{ display: "grid", gap: 12 }}>
                  {stats.byOffice.map((o) => (
                    <div key={o.name}>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13, marginBottom: 5 }}>
                        <span>{o.name}</span>
                        <strong>{o.active}</strong>
                      </div>
                      <div style={{ height: 8, borderRadius: 999, background: "var(--line)", overflow: "hidden" }}>
                        <div className="chd-bar" style={{ height: "100%", width: `${(o.active / maxOffice) * 100}%`, background: "linear-gradient(90deg, var(--maroon-500), #c0504d)", borderRadius: 999 }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="card">
              <SectionTitle hint="New tickets over the last 7 days">Recent volume</SectionTitle>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 140 }}>
                {stats.daily.map((d, i) => (
                  <div key={i} style={{ flex: 1, textAlign: "center" }}>
                    <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 4 }}>{d.count}</div>
                    <div className="chd-bar" style={{ height: `${(d.count / maxDaily) * 90 + 4}px`, background: "var(--maroon-500)", opacity: 0.85, borderRadius: "6px 6px 0 0" }} />
                    <div style={{ fontSize: 11, color: "var(--ink-soft)", marginTop: 6 }}>{d.label}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* AI report */}
          <div className="card" style={{ borderTop: "3px solid var(--maroon-500)" }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 14 }}>
              <SectionTitle hint={generatedAt ? `Generated ${generatedAt.toLocaleString()}` : "Summarizes Open, In Progress and Resolved tickets"}>
                ✦ AI report
              </SectionTitle>
              {report && (
  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
    <button className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: 12 }} onClick={handleCopy}>
      {copied ? "Copied ✓" : "Copy report"}
    </button>
    <button
      type="button"
      onClick={handlePrint}
      style={{
        padding: "6px 14px",
        fontSize: 12,
        fontWeight: 700,
        color: "#fff",
        background: "#c0392b",
        border: "1.5px solid #c0392b",
        borderRadius: 6,
        cursor: "pointer",
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
      }}
    >
      🖨 Print Report
    </button>
  </div>
)}
            </div>

            {reportError && <p style={{ fontSize: 13, color: "var(--danger)" }}>{reportError}</p>}

            {generating && (
              <div style={{ display: "grid", gap: 10 }}>
                {[100, 92, 76].map((w, i) => (
                  <div key={i} style={{ height: 12, width: `${w}%`, borderRadius: 6, background: "var(--line)", opacity: 0.7 }} />
                ))}
                <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "6px 0 0" }}>Reading {Math.min(tickets.length, 120)} tickets...</p>
              </div>
            )}

            {!generating && !report && !reportError && (
              <p style={{ fontSize: 14, color: "var(--ink-soft)", margin: "4px 0" }}>
                Click <strong>Generate report</strong> to get an AI summary with trends, office bottlenecks, and recommended actions.
              </p>
            )}

            {!generating && report && (
              <div style={{ display: "grid", gap: 22 }}>
                <div className="chd-report-section" style={{ padding: 14, borderRadius: 10, background: "rgba(128, 0, 32, 0.05)", borderLeft: "3px solid var(--maroon-500)" }}>
                  <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6 }}>{report.summary}</p>
                </div>

                <div className="chd-report-section">
                  <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>By status</h4>
                  <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "repeat(3, 1fr)", gap: 12 }}>
                    {[
                      { label: "Open", color: "#e0a030", text: report.status_insights.open },
                      { label: "In Progress", color: "#3b82f6", text: report.status_insights.in_progress },
                      { label: "Resolved", color: "#2e9e6b", text: report.status_insights.resolved },
                    ].map((s) => (
                      <div key={s.label} style={{ padding: 12, borderRadius: 10, border: "1px solid var(--line)", borderTop: `3px solid ${s.color}` }}>
                        <div style={{ fontSize: 12, fontWeight: 700, color: s.color, marginBottom: 6 }}>{s.label}</div>
                        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>{s.text}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {report.office_insights.length > 0 && (
                  <div className="chd-report-section">
                    <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>Office insights</h4>
                    {report.office_insights.map((o, i) => (
                      <div key={i} style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, padding: "10px 0", borderBottom: i < report.office_insights.length - 1 ? "1px solid var(--line)" : "none" }}>
                        <div style={{ fontSize: 13, lineHeight: 1.5 }}>
                          <strong>{o.office}</strong> — {o.observation}
                        </div>
                        <SeverityPill level={o.severity} />
                      </div>
                    ))}
                  </div>
                )}

                {report.recurring_themes.length > 0 && (
                  <div className="chd-report-section">
                    <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>Recurring themes</h4>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {report.recurring_themes.map((t, i) => (
                        <span key={i} style={{ fontSize: 12, padding: "5px 12px", borderRadius: 999, border: "1px solid var(--line)" }}>
                          {t.theme} <strong style={{ marginLeft: 4 }}>~{t.approx_count}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                <div style={{ display: "grid", gridTemplateColumns: isMobile ? "1fr" : "1fr 1fr", gap: 20 }}>
                  <div className="chd-report-section">
                    <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>Recommendations</h4>
                    <div style={{ display: "grid", gap: 10 }}>
                      {report.recommendations.map((r, i) => (
                        <div key={i} style={{ display: "flex", gap: 10, alignItems: "flex-start", fontSize: 13, lineHeight: 1.5 }}>
                          <span style={{ width: 22, height: 22, borderRadius: "50%", background: "var(--maroon-500)", color: "#fff", fontSize: 11, fontWeight: 700, display: "grid", placeItems: "center", flexShrink: 0 }}>{i + 1}</span>
                          <span style={{ flex: 1 }}>{r.action}</span>
                          <SeverityPill level={r.priority} />
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="chd-report-section">
                    <h4 style={{ margin: "0 0 10px", fontSize: 14 }}>Needs attention</h4>
                    {report.attention_tickets.length === 0 ? (
                      <p style={{ fontSize: 13, color: "var(--ink-soft)", margin: 0 }}>Nothing flagged.</p>
                    ) : (
                      report.attention_tickets.map((t, i) => (
                        <div key={i} style={{ padding: "8px 0", borderBottom: i < report.attention_tickets.length - 1 ? "1px solid var(--line)" : "none", fontSize: 13, lineHeight: 1.5 }}>
                          <strong style={{ fontFamily: "var(--font-mono)" }}>{t.code}</strong>
                          <span style={{ color: "var(--ink-soft)" }}> — {t.reason}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </>
  );
}

/* ---------------- ticket transfer management tab ---------------- */

function Transfers({ tickets, offices, loading, onUpdated }) {
  const { session } = useAuth();
  const [tab, setTab] = useState("requests"); // "requests" | "unassigned"
  const [requestLogs, setRequestLogs] = useState([]);
  const [requestsLoading, setRequestsLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [transferTicket, setTransferTicket] = useState(null);
  const [selectedTransfer, setSelectedTransfer] = useState(null);
  const [actionError, setActionError] = useState("");

  async function loadRequests() {
    setRequestsLoading(true);
    const { data, error } = await supabase
      .from("logs")
      .select("*, profiles(name)")
      .in("module", [TRANSFER_REQUEST_MODULE, TRANSFER_DECISION_MODULE])
      .order("created_at", { ascending: false });
    if (error) console.error("loadRequests error:", error);
    if (!error) setRequestLogs(data || []);
    setRequestsLoading(false);
  }

  useEffect(() => {
    loadRequests();
  }, []);

  const requests = buildTransferRequests(requestLogs);
  const pendingCount = requests.filter((r) => !r.decision).length;

  // Pending first, then decided; newest first inside each group
  const sortedRequests = [...requests].sort((a, b) => {
    if (!a.decision !== !b.decision) return a.decision ? 1 : -1;
    return new Date(b.created_at) - new Date(a.created_at);
  });
  const requestsPg = usePagination(sortedRequests, ITEMS_PER_PAGE);

  // Unassigned tab (unchanged behaviour)
  const transfers = tickets.filter(
    (t) => t.assigned_office == null && t.status !== "resolved" && t.status !== "closed"
  );

  const handleResolve = async (ticketId) => {
    setActionError("");
    const { error } = await supabase
      .from("tickets")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .eq("ticket_id", ticketId);
    if (error) {
      console.error("Resolve failed:", error);
      setActionError(error.message || "Could not resolve this ticket.");
      return;
    }
    const { error: logError } = await supabase.from("logs").insert({
      ticket_id: ticketId,
      action: `Admin marked ${formatTicketCode(ticketId)} as resolved`,
      module: "Ticket Resolved",
    });
    if (logError) console.error("Log insert failed:", logError);
    onUpdated?.();
  };

  // Yes = approve and transfer, No = decline
  const handleDecision = async (req, approve) => {
    setActionError("");
    setBusyId(req.log_id);
    const code = formatTicketCode(req.ticket_id);
    const fromOffice = offices.find((o) => o.office_id === req.office_id);

    if (approve) {
      const { data, error } = await supabase
        .from("tickets")
        .update({
          assigned_office: req.targetOfficeId,
          transfer_reason: req.reason,
          status: TRANSFER_STATUS,
        })
        .eq("ticket_id", req.ticket_id)
        .select("ticket_id")
        .maybeSingle();

      if (error || !data) {
        console.error("Approve transfer failed:", error || "No row updated (check RLS policies).");
        setActionError(error?.message || "Transfer was not saved. Check your update permissions on tickets.");
        setBusyId(null);
        return;
      }

      const { error: transferLogError } = await supabase.from("logs").insert({
        ticket_id: req.ticket_id,
        office_id: req.targetOfficeId,
        action: `Admin transferred ${code} from ${fromOffice?.office_name || "Unknown office"} to ${req.targetOfficeName}`,
        description: `Reason: ${req.reason}`,
        module: "Ticket Transferred",
      });
      if (transferLogError) console.error("Log insert failed:", transferLogError);
    }

    // Record the decision (office_id = requesting office, so that office's staff can see it)
    const { error: decisionError } = await supabase.from("logs").insert({
      user_id: session?.user?.id,
      office_id: req.office_id,
      ticket_id: req.ticket_id,
      action: `Admin ${approve ? "approved" : "declined"} transfer request for ${code}`,
      description: buildDecisionDescription(req.log_id, approve),
      module: TRANSFER_DECISION_MODULE,
    });
    if (decisionError) {
      console.error("Decision log failed:", decisionError);
      setActionError("The decision could not be saved. Please try again.");
      setBusyId(null);
      if (approve) onUpdated?.();
      return;
    }

    // Let the requesting staff member know
    if (req.user_id) {
      const { error: notifError } = await supabase.from("notifications").insert({
        ticket_id: req.ticket_id,
        user_id: req.user_id,
        message: approve
          ? `Your transfer request for ${code} to ${req.targetOfficeName} was approved.`
          : `Your transfer request for ${code} to ${req.targetOfficeName} was declined.`,
      });
      if (notifError) console.error("Notify staff failed:", notifError);
    }

    setBusyId(null);
    await loadRequests();
    onUpdated?.();
  };

  const tabButton = (key, label, count) => (
    <button
      type="button"
      onClick={() => setTab(key)}
      aria-current={tab === key ? "page" : undefined}
      style={{
        padding: "9px 16px",
        fontSize: 13,
        fontWeight: tab === key ? 700 : 500,
        border: "none",
        borderBottom: tab === key ? "3px solid var(--maroon-500)" : "3px solid transparent",
        background: "transparent",
        color: "var(--ink)",
        cursor: "pointer",
      }}
    >
      {label} <span style={{ color: "var(--ink-soft)" }}>({count})</span>
    </button>
  );

  return (
    <>
      <PageHeader
        title="Ticket transfer management"
        subtitle="Review transfer requests from staff, and handle tickets with no assigned office."
      />

      <div style={{ display: "flex", gap: 4, borderBottom: "1px solid var(--line)", marginBottom: 16, flexWrap: "wrap" }}>
        {tabButton("requests", "Transfer request", pendingCount)}
        {tabButton("unassigned", "Unassigned tickets", transfers.length)}
      </div>

      {actionError && (
        <p style={{ fontSize: 13, color: "var(--danger)", marginBottom: 14 }}>{actionError}</p>
      )}

      {tab === "requests" && (
        <div className="card">
          {requestsLoading || loading ? (
            <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
          ) : sortedRequests.length === 0 ? (
            <p style={{ fontSize: 14, color: "var(--ink-soft)", margin: "8px 0" }}>No transfer requests yet.</p>
          ) : (
            <>
              {requestsPg.pageItems.map((r, i) => {
                const ticket = tickets.find((t) => t.ticket_id === r.ticket_id);
                const fromOffice = offices.find((o) => o.office_id === r.office_id);
                const busy = busyId === r.log_id;
                return (
                  <div
                    key={r.log_id}
                    style={{ padding: "14px 0", borderBottom: i < requestsPg.pageItems.length - 1 ? "1px solid var(--line)" : "none", opacity: r.decision ? 0.8 : 1 }}
                  >
                    <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6 }}>
                      <strong style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(r.ticket_id)}</strong>
                      <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>{timeAgo(r.created_at)}</span>
                    </div>
                    {ticket && (
                      <p style={{ fontSize: 14, margin: "4px 0 2px" }}>
                        {ticket.concern_text.slice(0, 80)}{ticket.concern_text.length > 80 ? "..." : ""}
                      </p>
                    )}
                    <p style={{ fontSize: 13, margin: "2px 0" }}>
                      <strong>{fromOffice?.office_name || "Unknown office"}</strong> ⇄ <strong>{r.targetOfficeName}</strong>
                      <span style={{ color: "var(--ink-soft)" }}> · requested by {r.requesterName}</span>
                    </p>
                    <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: "2px 0 0" }}>Reason: {r.reason}</p>

                    <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      {r.decision ? (
                        <span className={r.decision === "approved" ? "badge badge-resolved" : "badge badge-transferred"}>
                          {r.decision === "approved" ? "Yes — transferred" : "No — declined"}
                        </span>
                      ) : (
                        <>
                          <span style={{ fontSize: 13, fontWeight: 600 }}>Confirm transfer?</span>
                          <button
                            className="btn btn-primary"
                            style={{ padding: "7px 16px", fontSize: 12 }}
                            onClick={() => handleDecision(r, true)}
                            disabled={busy}
                          >
                            {busy ? "Saving..." : "Yes"}
                          </button>
                          <button
                            className="btn btn-ghost"
                            style={{ padding: "7px 16px", fontSize: 12 }}
                            onClick={() => handleDecision(r, false)}
                            disabled={busy}
                          >
                            No
                          </button>
                          {ticket && (
                            <button
                              className="btn btn-ghost"
                              style={{ padding: "7px 14px", fontSize: 12 }}
                              onClick={() => setSelectedTransfer(ticket)}
                            >
                              View ticket
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              <Pagination pg={requestsPg} noun="request" />
            </>
          )}
        </div>
      )}

      {tab === "unassigned" && (
        <div className="card">
          {loading ? (
            <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
          ) : transfers.length === 0 ? (
            <p style={{ fontSize: 14, color: "var(--ink-soft)", margin: "8px 0" }}>
              No unassigned tickets right now.
            </p>
          ) : (
            transfers.map((t, i) => (
              <div
                key={t.ticket_id}
                style={{ padding: "14px 0", borderBottom: i < transfers.length - 1 ? "1px solid var(--line)" : "none" }}
              >
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedTransfer(t)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedTransfer(t);
                    }
                  }}
                  style={{ cursor: "pointer" }}
                >
                  <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", gap: 6 }}>
                    <strong style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(t.ticket_id)}</strong>
                    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                      {t.escalation_level && <span className="badge badge-transferred">{t.escalation_level}</span>}
                      <StatusBadge status={toDisplayStatus(t.status)} />
                    </span>
                  </div>
                  <p style={{ fontSize: 14, margin: "4px 0 2px" }}>
                    {t.concern_text.slice(0, 60)}{t.concern_text.length > 60 ? "..." : ""} - Unassigned
                  </p>
                  {t.transfer_reason && (
                    <p style={{ fontSize: 12, color: "var(--ink-soft)", margin: 0 }}>Reason: {t.transfer_reason}</p>
                  )}
                </div>

                <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button
                    className="btn btn-primary"
                    style={{ padding: "7px 14px", fontSize: 12 }}
                    onClick={() => { setActionError(""); setTransferTicket(t); }}
                  >
                    ⇄ Transfer Ticket
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {transferTicket && (
        <TransferTicketModal
          ticket={transferTicket}
          offices={offices}
          onClose={() => setTransferTicket(null)}
          onDone={() => {
            setTransferTicket(null);
            onUpdated?.();
          }}
        />
      )}

      {selectedTransfer && (
        <TicketStatusModal
          ticket={selectedTransfer}
          offices={offices}
          onUpdated={() => { onUpdated?.(); loadRequests(); }}
          onClose={() => setSelectedTransfer(null)}
        />
      )}
    </>
  );
}

function Notifications({ userId, tickets, ticketsLoading, notifications, notificationsLoading, onRead, readTicketStorageKey, readTicketIds, setReadTicketIds, offices, onTicketsUpdated, onGoToTransfers }) {
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);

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
      isUnread: !readTicketIds.has(`ticket-${ticket.ticket_id}`),
      item: ticket,
    })),
  ].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const pg = usePagination(feedItems, ITEMS_PER_PAGE);
  const selectedItems = feedItems.filter((f) => selectedIds.has(f.id));
  const allSelected = pg.pageItems.length > 0 && pg.pageItems.every((f) => selectedIds.has(f.id));
  // If any selected item is unread -> offer "Mark as read", otherwise "Mark as unread"
  const bulkAction = selectedItems.some((f) => f.isUnread) ? "read" : "unread";

  const toggleOne = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      pg.pageItems.forEach((f) => (allSelected ? next.delete(f.id) : next.add(f.id)));
      return next;
    });
  };

  const saveReadTicketIds = (nextIds) => {
    setReadTicketIds(nextIds);
    try {
      localStorage.setItem(readTicketStorageKey, JSON.stringify([...nextIds]));
    } catch (error) {
      console.error("save read ticket state error:", error);
    }
  };

  const handleBulkMark = async () => {
    if (selectedItems.length === 0 || bulkBusy) return;
    const markRead = bulkAction === "read";
    setBulkBusy(true);

    // 1. Ticket rows (stored locally)
    const ticketItems = selectedItems.filter((f) => f.type === "ticket");
    if (ticketItems.length > 0) {
      const nextIds = new Set(readTicketIds);
      ticketItems.forEach((f) => (markRead ? nextIds.add(f.id) : nextIds.delete(f.id)));
      saveReadTicketIds(nextIds);
    }

    // 2. Real notifications (stored in Supabase)
    const notifIds = selectedItems
      .filter((f) => f.type === "notification")
      .map((f) => f.item.notif_id);

    if (notifIds.length > 0) {
      if (markRead) notifIds.forEach((id) => storeReadNotification(userId, id));
      else notifIds.forEach((id) => clearStoredReadNotification(userId, id));

      const { data, error } = await supabase
        .from("notifications")
        .update({ is_read: markRead })
        .in("notif_id", notifIds)
        .eq("user_id", userId)
        .select("notif_id");

      if (error) {
        console.error("bulk mark notifications error:", error);
      } else if (markRead && data?.length) {
        data.forEach((row) => clearStoredReadNotification(userId, row.notif_id));
      }
      onRead?.();
    }

    setSelectedIds(new Set());
    setBulkBusy(false);
  };

  const openFeedItem = async (feedItem) => {
    if (feedItem.type === "ticket") {
      const nextReadIds = new Set(readTicketIds);
      nextReadIds.add(feedItem.id);
      saveReadTicketIds(nextReadIds);
      setSelectedTicket(feedItem.item);
      return;
    }

    if (!feedItem.item.is_read) {
      storeReadNotification(userId, feedItem.item.notif_id);
      const { data, error } = await supabase
        .from("notifications")
        .update({ is_read: true })
        .eq("notif_id", feedItem.item.notif_id)
        .eq("user_id", userId)
        .select("notif_id")
        .maybeSingle();
      if (error || !data) {
        console.error("mark admin notification read error:", error || "No notification row was updated.");
      } else {
        clearStoredReadNotification(userId, feedItem.item.notif_id);
      }
      onRead?.();
    }
    if (String(feedItem.item.message || "").startsWith(TRANSFER_NOTIF_PREFIX)) {
      onGoToTransfers?.();
    }
  };

  return (
    <>
      <PageHeader title="Notifications" subtitle="Ticket updates and notifications for your account." />
      <div className="card">
        {notificationsLoading || ticketsLoading ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>Loading...</p>
        ) : feedItems.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--ink-soft)" }}>No notifications yet.</p>
        ) : (
          <>
            {/* Toolbar: select all + mark as read/unread */}
            <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "4px 8px 12px", borderBottom: "1px solid var(--line)", flexWrap: "wrap" }}>
              <input
                type="checkbox"
                checked={allSelected}
                onChange={toggleAll}
                aria-label="Select all notifications"
                style={{ width: 16, height: 16, cursor: "pointer", accentColor: "var(--maroon-500)" }}
              />
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: "6px 12px", fontSize: 12, whiteSpace: "nowrap" }}
                onClick={handleBulkMark}
                disabled={selectedItems.length === 0 || bulkBusy}
              >
                {bulkBusy ? "Saving..." : bulkAction === "read" ? "Mark as read" : "Mark as unread"}
              </button>
              {selectedItems.length > 0 && (
                <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>{selectedItems.length} selected</span>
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
                  checked={selectedIds.has(feedItem.id)}
                  onChange={() => toggleOne(feedItem.id)}
                  aria-label={`Select ${feedItem.message.slice(0, 40)}`}
                  style={{ width: 16, height: 16, margin: "0 4px 0 8px", flexShrink: 0, cursor: "pointer", accentColor: "var(--maroon-500)" }}
                />
                <button
                  type="button"
                  onClick={() => void openFeedItem(feedItem)}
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
      {selectedTicket && (
        <TicketStatusModal
          ticket={selectedTicket}
          offices={offices}
          onUpdated={onTicketsUpdated}
          onClose={() => setSelectedTicket(null)}
        />
      )}
    </>
  );
}

/* ---------------- ticket transfer ---------------- */

// Status given to a ticket after an admin transfers it.
// Change to "pending" or "in_progress" if the receiving office should see it as a fresh/active ticket.
const TRANSFER_STATUS = "transferred";

const normalizeName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// AI labels (ai.js OFFICE_LABELS) that don't match the office_name in your DB 1:1
const OFFICE_LABEL_ALIASES = {
  gs: ["graduatestudies"],
  guidanceoffice: ["guidance"],
  humanresource: ["hr", "humanresources"],
};

function findOfficeByLabel(label, offices) {
  const key = normalizeName(label);
  if (!key) return null;
  const candidates = [key, ...(OFFICE_LABEL_ALIASES[key] || [])];

  // 1) exact match, 2) loose "contains" match (only for names 4+ chars to avoid false hits)
  return (
    offices.find((o) => candidates.includes(normalizeName(o.office_name))) ||
    offices.find((o) => {
      const n = normalizeName(o.office_name);
      return candidates.some((c) => c.length >= 4 && (n.includes(c) || c.includes(n)));
    }) ||
    null
  );
}

function TransferTicketModal({ ticket, offices, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [officeId, setOfficeId] = useState("");
  const [suggestion, setSuggestion] = useState(null);
  const [suggesting, setSuggesting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const currentOffice = offices.find((o) => o.office_id === ticket.assigned_office);
  const targets = offices.filter((o) => o.office_id !== ticket.assigned_office);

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

    setOfficeId(String(match.office_id));
    setSuggestion({ ...result, officeName: match.office_name });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");

    if (!reason.trim()) { setError("Please enter a transfer reason."); return; }
    if (!officeId) { setError("Please select the office to transfer to."); return; }

    const newOfficeId = Number(officeId);
    const newOffice = offices.find((o) => o.office_id === newOfficeId);

    setSubmitting(true);

    const { data, error: updateError } = await supabase
      .from("tickets")
      .update({
        assigned_office: newOfficeId,
        transfer_reason: reason.trim(),
        status: TRANSFER_STATUS,
      })
      .eq("ticket_id", ticket.ticket_id)
      .select("ticket_id")
      .maybeSingle();

    if (updateError || !data) {
      console.error("Transfer failed:", updateError || "No row updated (check RLS policies).");
      setError(updateError?.message || "Transfer was not saved. Check your update permissions on tickets.");
      setSubmitting(false);
      return;
    }

    const { error: logError } = await supabase.from("logs").insert({
      ticket_id: ticket.ticket_id,
      office_id: newOfficeId,
      action: `Admin transferred ${formatTicketCode(ticket.ticket_id)} from ${currentOffice?.office_name || "Unassigned"} to ${newOffice?.office_name || "Unknown office"}`,
      description: `Reason: ${reason.trim()}`,
      module: "Ticket Transferred",
    });
    if (logError) console.error("Log insert failed:", logError);

    setSubmitting(false);
    onDone?.();
  };

  return (
    <Modal title="Transfer ticket" onClose={onClose} width={480}>
      <form onSubmit={handleSubmit}>
        <p style={{ fontSize: 13, color: "var(--ink-soft)", marginTop: 0, marginBottom: 14 }}>
          <strong style={{ fontFamily: "var(--font-mono)" }}>{formatTicketCode(ticket.ticket_id)}</strong>
          {" — "}{ticket.concern_text.slice(0, 80)}{ticket.concern_text.length > 80 ? "..." : ""}
          <br />
          Currently: <strong>{currentOffice?.office_name || "Unassigned"}</strong>
        </p>

        <div style={{ marginBottom: 14 }}>
          <label style={labelStyle} htmlFor="transfer-reason">Transfer reason</label>
          <textarea
            id="transfer-reason"
            style={{ ...inputStyle, minHeight: 90, resize: "vertical" }}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. This is a subject-specific grade concern, not a records issue."
            autoFocus
          />
        </div>

        <div style={{ marginBottom: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
            <label style={{ ...labelStyle, marginBottom: 0 }} htmlFor="transfer-office">Transfer to</label>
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
            id="transfer-office"
            style={inputStyle}
            value={officeId}
            onChange={(e) => { setOfficeId(e.target.value); setSuggestion(null); }}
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
        </div>

        {error && <p style={{ fontSize: 13, color: "var(--danger)", marginBottom: 14 }}>{error}</p>}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={submitting || suggesting}>
            {submitting ? "Transferring..." : "Transfer ticket"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------------- ticket details modal ---------------- */

function TicketStatusModal({ ticket, onClose, offices = [], onUpdated }) {
  const { session, profile } = useAuth();
  const [showTransfer, setShowTransfer] = useState(false);
  const status = ticket?.status || "unknown";
  const isResolved = status === "resolved" || status === "closed";
  const statusLabel = ticket ? toDisplayStatus(status) : "Ticket details unavailable";
  const canTransfer = !isResolved && offices.length > 1 && !!onUpdated;

  return ticket ? (
    <>
      <Modal title="Ticket details" onClose={onClose} width={960} className="ticket-conversation-modal admin-ticket-conversation-modal">
        <div className="ticket-conversation-layout">
          <div className="ticket-modal-details" style={{ display: "grid", alignContent: "start", gap: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Ticket ID</span>
              <strong style={{ fontFamily: "var(--font-mono)", fontSize: 14 }}>{formatTicketCode(ticket.ticket_id)}</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Submitted by</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{ticket.profiles?.name || "Unknown user"}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Status</span>
              <StatusBadge status={statusLabel} />
            </div>
            <p style={{ margin: 0, fontSize: 14, color: isResolved ? "var(--success)" : "var(--ink-soft)" }}>
              {isResolved ? "This ticket is resolved." : "This ticket is not resolved yet."}
            </p>

            {canTransfer && (
              <button
                type="button"
                className="btn btn-primary"
                style={{ justifySelf: "start", padding: "8px 16px", fontSize: 13 }}
                onClick={() => setShowTransfer(true)}
              >
                ⇄ Transfer ticket
              </button>
            )}

            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Office</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{ticket.offices?.office_name || "Unassigned"}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Concern</span>
              <span style={{ fontSize: 14, textAlign: "right", maxWidth: 360 }}>{ticket.concern_text}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
              <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Submitted</span>
              <span style={{ fontSize: 14, textAlign: "right" }}>{new Date(ticket.created_at).toLocaleString()}</span>
            </div>
            {ticket.resolved_at && (
              <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Resolved</span>
                <span style={{ fontSize: 14, textAlign: "right" }}>{new Date(ticket.resolved_at).toLocaleString()}</span>
              </div>
            )}
            {ticket.classification_confidence != null && (
              <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>AI confidence</span>
                <span style={{ fontSize: 14, textAlign: "right" }}>{ticket.classification_confidence}%</span>
              </div>
            )}
            {otherPredictedOffices(ticket).length > 0 && (
              <div style={{ display: "flex", justifyContent: "space-between", gap: 16 }}>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Also predicted</span>
                <span style={{ fontSize: 14, textAlign: "right", maxWidth: 360 }}>
                  {otherPredictedOffices(ticket).join(", ")}
                </span>
              </div>
            )}
            {ticket.transfer_reason && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 16 }}>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>Transfer reason</span>
                <span style={{ fontSize: 14, textAlign: "right", maxWidth: 360 }}>{ticket.transfer_reason}</span>
              </div>
            )}
            <TicketResponses ticket={ticket} />
          </div>

          <TicketThread
            ticket={ticket}
            currentUserId={session?.user?.id}
            role="admin"
            allowReply={false}
            profileName={profile?.name || "Admin"}
          />
        </div>
      </Modal>

      {showTransfer && (
        <TransferTicketModal
          ticket={ticket}
          offices={offices}
          onClose={() => setShowTransfer(false)}
          onDone={() => {
            setShowTransfer(false);
            onUpdated?.();
            onClose();
          }}
        />
      )}
    </>
  ) : null;
}