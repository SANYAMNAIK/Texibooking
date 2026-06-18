import React, { useEffect, useMemo, useState } from "react";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminSupport = () => {
  const [tickets, setTickets] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const [replyText, setReplyText] = useState({});
  const [expandedId, setExpandedId] = useState(null);
  const { toasts, showToast, dismissToast } = useAdminToast();

  const token = localStorage.getItem("token");
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  useEffect(() => { fetchTickets(); }, []);

  const fetchTickets = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/api/v1/admin/support/tickets`, { headers });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTickets(data.tickets || []);
    } catch {
      showToast("Failed to load tickets", "danger");
    }
    setLoading(false);
  };

  const filtered = useMemo(() => (filter === "all" ? tickets : tickets.filter((t) => t.status === filter)), [tickets, filter]);

  const updateTicket = async (ticketId, status, reply) => {
    try {
      const body = {};
      if (status) body.status = status;
      if (reply) body.reply = reply;
      const res = await fetch(`${API}/api/v1/admin/support/tickets/${ticketId}`, { method: "POST", headers, body: JSON.stringify(body) });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setTickets((prev) => prev.map((t) => (t.ticketId === ticketId ? { ...t, ...data.ticket, status: status || t.status } : t)));
      showToast(status ? `Ticket ${status}` : "Reply sent", "success");
      if (reply) setReplyText((prev) => ({ ...prev, [ticketId]: "" }));
    } catch {
      showToast("Failed to update ticket", "danger");
    }
  };

  if (loading) return <div className="admin-dashboard"><p>Loading support tickets...</p></div>;

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h4 style={{ margin: 0 }}>Support Tickets</h4>
          <span className="muted">{tickets.length} total tickets</span>
        </div>
        <div className="filter-row">
          {["all", "open", "in_progress", "resolved", "closed"].map((opt) => (
            <button key={opt} className={filter === opt ? "active" : ""} onClick={() => setFilter(opt)}>{opt.replace("_", " ")}</button>
          ))}
        </div>
      </div>

      <div className="admin-card">
        {filtered.length === 0 ? (
          <p className="muted">No tickets in this category</p>
        ) : (
          <div className="list">
            {filtered.map((t) => (
              <div key={t.id || t.ticketId} className="list-row" style={{ flexDirection: "column", alignItems: "stretch" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <p style={{ margin: 0 }}><strong>{t.category || "General"}</strong> — {t.description || "No description"}</p>
                    <small className="muted">User: {t.userName} · {t.userEmail}{t.bookingId ? ` · Ride: ${t.bookingId}` : ""}</small>
                  </div>
                  <div className="actions" style={{ gap: 8 }}>
                    <span className="tag">{t.status}</span>
                    {t.status === "open" && <button className="pill-btn" onClick={() => updateTicket(t.ticketId, "in_progress")}>Assign</button>}
                    {t.status !== "closed" && t.status !== "resolved" && <button className="pill-btn" onClick={() => updateTicket(t.ticketId, "resolved")}>Resolve</button>}
                    {t.status !== "closed" && <button className="pill-btn" onClick={() => updateTicket(t.ticketId, "closed")}>Close</button>}
                    <button className="pill-btn" onClick={() => setExpandedId(expandedId === t.ticketId ? null : t.ticketId)}>
                      {expandedId === t.ticketId ? "Hide" : "View"}
                    </button>
                  </div>
                </div>
                {expandedId === t.ticketId && (
                  <div style={{ marginTop: 12, padding: "8px 0", borderTop: "1px solid rgba(255,255,255,0.1)" }}>
                    {(t.messages || []).length > 0 ? (
                      <div style={{ maxHeight: 200, overflow: "auto", marginBottom: 8 }}>
                        {t.messages.map((m, i) => (
                          <div key={i} style={{ marginBottom: 6, padding: "4px 8px", background: m.from === "admin" ? "rgba(52,152,219,0.15)" : "rgba(255,255,255,0.05)", borderRadius: 4 }}>
                            <small><strong>{m.from === "admin" ? "Admin" : "User"}</strong> · {new Date(m.sentAt).toLocaleString()}</small>
                            <p style={{ margin: "2px 0 0" }}>{m.text}</p>
                          </div>
                        ))}
                      </div>
                    ) : <p className="muted" style={{ marginBottom: 8 }}>No messages yet</p>}
                    <div style={{ display: "flex", gap: 8 }}>
                      <input
                        type="text"
                        value={replyText[t.ticketId] || ""}
                        onChange={(e) => setReplyText((prev) => ({ ...prev, [t.ticketId]: e.target.value }))}
                        placeholder="Reply to user..."
                        style={{ flex: 1 }}
                      />
                      <button className="btn primary" disabled={!replyText[t.ticketId]?.trim()} onClick={() => updateTicket(t.ticketId, null, replyText[t.ticketId])}>Send</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminSupport;
