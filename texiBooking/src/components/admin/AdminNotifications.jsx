import React, { useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const initialNotifications = [
  { id: "n1", title: "System update", body: "Dispatch nodes restarted", channel: "push", status: "sent" },
  { id: "n2", title: "Promo", body: "Flat Rs 50 off on airport runs", channel: "sms", status: "scheduled" },
];

const AdminNotifications = () => {
  const [items, setItems] = useState(initialNotifications);
  const [form, setForm] = useState({ title: "", body: "", channel: "push" });
  const [sending, setSending] = useState(false);
  const [auditLogs, setAuditLogs] = useState([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditFilters, setAuditFilters] = useState({ action: "", adminEmail: "", from: "", to: "" });
  const [auditPage, setAuditPage] = useState(1);
  const [auditMeta, setAuditMeta] = useState({ total: 0, limit: 20, skip: 0 });
  const { toasts, showToast, dismissToast } = useAdminToast();
  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";

  const disabled = useMemo(() => !form.title.trim() || !form.body.trim(), [form]);

  const handleSend = async () => {
    if (disabled) {
      showToast("Title and message are required", "danger");
      return;
    }
    setSending(true);
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/notifications/send`, {
        title: form.title.trim(),
        body: form.body.trim(),
        audience: form.channel,
      }, { headers: { Authorization: `Bearer ${token}` } });
      const next = { id: `n-${Date.now()}`, title: form.title.trim(), body: form.body.trim(), channel: form.channel, status: "sent" };
      setItems((prev) => [next, ...prev].slice(0, 12));
      showToast("Notification sent", "success");
      setForm({ title: "", body: "", channel: "push" });
    } catch (err) {
      showToast(err?.response?.data?.message || "Failed to send notification", "danger");
    }
    setSending(false);
  };

  const markRead = (id) => {
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, status: "read" } : n)));
    showToast("Marked as read", "info");
  };

  const remove = (id) => {
    setItems((prev) => prev.filter((n) => n.id !== id));
    showToast("Notification cleared", "info");
  };

  const loadAuditLogs = async (page = 1) => {
    if (!token) {
      showToast("Missing admin token", "danger");
      return;
    }
    setAuditLoading(true);
    try {
      const limit = 20;
      const skip = Math.max(0, (page - 1) * limit);
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/audit-logs`, {
        headers: { Authorization: `Bearer ${token}` },
        params: {
          limit,
          skip,
          action: auditFilters.action,
          adminEmail: auditFilters.adminEmail,
          from: auditFilters.from,
          to: auditFilters.to,
        },
      });
      setAuditLogs(Array.isArray(res.data?.logs) ? res.data.logs : []);
      setAuditMeta({
        total: Number(res.data?.total || 0),
        limit: Number(res.data?.limit || limit),
        skip: Number(res.data?.skip || skip),
      });
      setAuditPage(page);
      showToast("Audit logs loaded", "success");
    } catch (err) {
      showToast(err?.response?.data?.message || "Unable to load audit logs", "danger");
    } finally {
      setAuditLoading(false);
    }
  };

  const exportAuditCsv = () => {
    if (!auditLogs.length) {
      showToast("No audit logs to export", "info");
      return;
    }

    const escapeCsv = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const header = ["createdAt", "action", "targetType", "targetId", "adminEmail", "note", "ip"];
    const rows = auditLogs.map((log) => [
      log.createdAt,
      log.action,
      log.targetType,
      log.targetId,
      log.adminId?.email || "",
      log.note || "",
      log.ip || "",
    ]);
    const csv = [header, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `admin-audit-logs-${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    showToast("CSV exported", "success");
  };

  const totalPages = Math.max(1, Math.ceil((auditMeta.total || 0) / (auditMeta.limit || 20)));

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "grid", gap: 10 }}>
        <h4 style={{ margin: 0 }}>Send notification</h4>
        <div className="input-row">
          <label>
            Title
            <input value={form.title} onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))} maxLength={80} placeholder="Outage, promo, or info" />
          </label>
          <label>
            Channel
            <select value={form.channel} onChange={(e) => setForm((prev) => ({ ...prev, channel: e.target.value }))}>
              <option value="push">Push</option>
              <option value="sms">SMS</option>
              <option value="email">Email</option>
            </select>
          </label>
        </div>
        <label className="input-row" style={{ gridTemplateColumns: "1fr" }}>
          <span>Message</span>
          <textarea value={form.body} onChange={(e) => setForm((prev) => ({ ...prev, body: e.target.value }))} rows={4} placeholder="Write a concise message" />
        </label>
        <div className="actions" style={{ gap: 10 }}>
          <button className="btn primary" disabled={sending || disabled} onClick={handleSend}>Send</button>
          <button className="btn ghost" onClick={() => setForm({ title: "", body: "", channel: "push" })}>Clear</button>
        </div>
        <small className="muted">Notifications are logged in the admin audit trail.</small>
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Recent notifications</h4>
          <span className="muted">Click to manage</span>
        </div>
        <div className="list">
          {items.length === 0 ? <p className="muted">No notifications yet</p> : items.map((n) => (
            <div key={n.id} className="list-row">
              <div>
                <p>{n.title}</p>
                <small className="muted">{n.body}</small>
              </div>
              <div className="actions">
                <span className="tag">{n.channel}</span>
                <button className="pill-btn" onClick={() => markRead(n.id)} disabled={n.status === "read"}>Mark read</button>
                <button className="pill-btn" onClick={() => remove(n.id)}>Remove</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Admin audit logs</h4>
          <div className="actions">
            <button className="pill-btn" onClick={() => loadAuditLogs(auditPage)} disabled={auditLoading}>{auditLoading ? "Loading..." : "Refresh"}</button>
            <button className="pill-btn" onClick={exportAuditCsv}>Export CSV</button>
          </div>
        </div>

        <div className="input-row" style={{ marginBottom: 10 }}>
          <label>
            Action
            <input
              value={auditFilters.action}
              onChange={(e) => setAuditFilters((prev) => ({ ...prev, action: e.target.value }))}
              placeholder="ride_cancelled"
            />
          </label>
          <label>
            Admin email
            <input
              value={auditFilters.adminEmail}
              onChange={(e) => setAuditFilters((prev) => ({ ...prev, adminEmail: e.target.value }))}
              placeholder="admin@example.com"
            />
          </label>
          <label>
            From
            <input
              type="date"
              value={auditFilters.from}
              onChange={(e) => setAuditFilters((prev) => ({ ...prev, from: e.target.value }))}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={auditFilters.to}
              onChange={(e) => setAuditFilters((prev) => ({ ...prev, to: e.target.value }))}
            />
          </label>
          <div className="actions" style={{ alignSelf: "end" }}>
            <button className="pill-btn" onClick={() => loadAuditLogs(1)} disabled={auditLoading}>Apply</button>
          </div>
        </div>

        <div className="card-head" style={{ marginBottom: 8 }}>
          <span className="muted">Total logs: {auditMeta.total}</span>
          <div className="actions">
            <button className="pill-btn" disabled={auditLoading || auditPage <= 1} onClick={() => loadAuditLogs(auditPage - 1)}>Prev</button>
            <span className="muted">Page {auditPage} / {totalPages}</span>
            <button className="pill-btn" disabled={auditLoading || auditPage >= totalPages} onClick={() => loadAuditLogs(auditPage + 1)}>Next</button>
          </div>
        </div>
        <div className="list">
          {auditLogs.length === 0 ? <p className="muted">No audit logs loaded yet</p> : auditLogs.map((log) => (
            <div key={log._id} className="list-row">
              <div>
                <p>{log.action}</p>
                <small className="muted">{log.targetType || "system"} · {log.targetId || "-"} · {new Date(log.createdAt).toLocaleString()}</small>
                {log.note && <small className="muted">{log.note}</small>}
              </div>
              <span className="tag">{log.adminId?.email || "admin"}</span>
            </div>
          ))}
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminNotifications;
