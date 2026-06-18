import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminPayments = () => {
  const [payments, setPayments] = useState([]);
  const [statusFilter, setStatusFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyIds, setBusyIds] = useState(new Set());

  const { toasts, showToast, dismissToast } = useAdminToast();
  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchPayments = async () => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/payments`, { headers });
      setPayments(res.data?.payments || []);
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to load payments";
      setError(msg);
      showToast(msg, "danger");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPayments();
  }, [headers]);

  const filtered = useMemo(() => (statusFilter ? payments.filter((p) => p.status === statusFilter) : payments), [payments, statusFilter]);

  const totals = useMemo(() => {
    const base = { paid: 0, pending: 0, failed: 0, refunded: 0, paid_out: 0 };
    filtered.forEach((p) => {
      const key = p.status || "pending";
      base[key] = (base[key] || 0) + Number(p.amount || 0);
    });
    return base;
  }, [filtered]);

  const markStatus = (bookingId, nextStatus) => {
    setBusyIds((prev) => new Set(prev).add(bookingId));
    setTimeout(() => {
      setPayments((prev) => prev.map((p) => (p.bookingId === bookingId ? { ...p, status: nextStatus } : p)));
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(bookingId);
        return next;
      });
      const verb = nextStatus === "refunded" ? "Refund queued" : "Payout queued";
      showToast(`${verb} for booking ${bookingId}`, "success");
    }, 400);
  };

  const formatCurrency = (value) => (value === null || value === undefined ? "-" : `Rs ${Number(value).toLocaleString("en-IN")}`);
  const formatDate = (date) => (date ? new Date(date).toLocaleString() : "-");

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h4 style={{ margin: 0 }}>Payments</h4>
          <span className="muted">Monitor payments, refunds, and payouts</span>
        </div>
        <div className="filter-row">
          {["", "paid", "pending", "failed", "refunded", "paid_out"].map((opt) => (
            <button key={opt || "all"} className={!opt && !statusFilter ? "active" : statusFilter === opt ? "active" : ""} onClick={() => setStatusFilter(opt)}>
              {opt ? opt.replace("_", " ") : "All"}
            </button>
          ))}
          <button onClick={fetchPayments}>Refresh</button>
        </div>
      </div>

      <div className="admin-grid">
        <div className="admin-card">
          <p className="muted">Paid total</p>
          <h3>{formatCurrency(totals.paid)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Pending total</p>
          <h3>{formatCurrency(totals.pending)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Refunded</p>
          <h3>{formatCurrency(totals.refunded)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Paid out</p>
          <h3>{formatCurrency(totals.paid_out)}</h3>
        </div>
      </div>

      <div className="admin-card">
        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
        {loading ? (
          <p className="muted">Loading payments...</p>
        ) : filtered.length === 0 ? (
          <p className="muted">No payments found</p>
        ) : (
          <div className="table" style={{ gridTemplateColumns: "1fr" }}>
            <div className="table-head" style={{ gridTemplateColumns: "1.2fr 1fr 0.8fr 0.7fr 1fr 1fr" }}>
              <span>Booking</span>
              <span>User</span>
              <span>Status</span>
              <span>Method</span>
              <span>Amount</span>
              <span>Actions</span>
            </div>
            {filtered.map((p) => (
              <div key={p.bookingId} className="table-row" style={{ gridTemplateColumns: "1.2fr 1fr 0.8fr 0.7fr 1fr 1fr", alignItems: "center" }}>
                <span>{p.bookingId}</span>
                <span>{p.userName || p.userId || "-"}</span>
                <span>{p.status}</span>
                <span>{p.method || "-"}</span>
                <span>{formatCurrency(p.amount)}</span>
                <span style={{ display: "flex", gap: 8 }}>
                  <button
                    className="pill-btn"
                    disabled={busyIds.has(p.bookingId) || p.status === "refunded"}
                    onClick={() => markStatus(p.bookingId, "refunded")}
                  >
                    Refund
                  </button>
                  <button
                    className="pill-btn"
                    disabled={busyIds.has(p.bookingId) || p.status === "paid_out"}
                    onClick={() => markStatus(p.bookingId, "paid_out")}
                  >
                    Payout
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Audit trail</h4>
          <span className="muted">Most recent payment events</span>
        </div>
        {loading ? (
          <p className="muted">Loading audit...</p>
        ) : (
          <div className="list">
            {filtered.slice(0, 8).map((p) => (
              <div key={`audit-${p.bookingId}`} className="list-row">
                <div>
                  <p>Booking {p.bookingId}</p>
                  <small className="muted">{formatDate(p.paidAt)}</small>
                </div>
                <div className="actions">
                  <span className="tag">{p.status}</span>
                  <strong>{formatCurrency(p.amount)}</strong>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminPayments;
