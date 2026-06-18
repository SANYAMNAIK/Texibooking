import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminEarnings = () => {
  const [summary, setSummary] = useState(null);
  const [payments, setPayments] = useState([]);
  const [range, setRange] = useState("7d");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [payoutBatchQueued, setPayoutBatchQueued] = useState(false);

  const { toasts, showToast, dismissToast } = useAdminToast();
  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchData = async () => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const [summaryRes, paymentsRes] = await Promise.all([
        axios.get(`${API_BASE_URL}/api/v1/admin/dashboard/summary`, { headers, params: { range } }),
        axios.get(`${API_BASE_URL}/api/v1/admin/payments`, { headers }),
      ]);
      setSummary(summaryRes.data || null);
      setPayments(paymentsRes.data?.payments || []);
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to load earnings";
      setError(msg);
      showToast(msg, "danger");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [headers, range]);

  const commissionRate = summary?.earnings?.commissionRate || 0;
  const revenueSeries = summary?.charts?.revenuePerDay || [];

  const totals = useMemo(() => {
    const earnings = summary?.period?.earnings || 0;
    const commission = summary?.period?.commission || earnings * commissionRate;
    const payout = summary?.period?.payout || earnings - commission;
    return { earnings, commission, payout };
  }, [summary, commissionRate]);

  const handlePayoutBatch = async () => {
    setPayoutBatchQueued(true);
    try {
      const res = await axios.post(`${API_BASE_URL}/api/v1/admin/payouts/batch`, {}, { headers });
      showToast(`Payout batch: ${res.data?.processed || 0} drivers, ₹${res.data?.totalAmount || 0}`, "success");
      fetchData();
    } catch (err) {
      showToast(err?.response?.data?.message || "Payout batch failed", "danger");
    }
    setTimeout(() => setPayoutBatchQueued(false), 1500);
  };

  const handleManualRefund = async (bookingId) => {
    try {
      const res = await axios.post(`${API_BASE_URL}/api/v1/admin/refund`, { bookingId }, { headers });
      setPayments((prev) => prev.map((p) => (p.bookingId === bookingId ? { ...p, status: "refunded" } : p)));
      showToast(`Refund ₹${res.data?.refundAmount || 0} for ${bookingId}`, "success");
    } catch (err) {
      showToast(err?.response?.data?.message || "Refund failed", "danger");
    }
  };

  const formatCurrency = (value) => (value === null || value === undefined ? "-" : `Rs ${Number(value).toLocaleString("en-IN")}`);

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h4 style={{ margin: 0 }}>Earnings</h4>
          <span className="muted">Commission and payouts by period</span>
        </div>
        <div className="filter-row">
          {["today", "7d", "30d"].map((opt) => (
            <button key={opt} className={range === opt ? "active" : ""} onClick={() => setRange(opt)}>
              {opt === "today" ? "Today" : opt === "7d" ? "Last 7 days" : "Last 30 days"}
            </button>
          ))}
          <button onClick={fetchData}>Refresh</button>
        </div>
      </div>

      <div className="admin-grid">
        <div className="admin-card">
          <p className="muted">Gross earnings ({range})</p>
          <h3>{formatCurrency(totals.earnings)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Commission ({Math.round(commissionRate * 100)}%)</p>
          <h3>{formatCurrency(totals.commission)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Payouts</p>
          <h3>{formatCurrency(totals.payout)}</h3>
        </div>
        <div className="admin-card">
          <p className="muted">Active drivers</p>
          <h3>{summary?.totals?.driversOnline ?? summary?.drivers?.online ?? 0}</h3>
        </div>
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Daily breakdown</h4>
          <span className="muted">Earnings vs payout</span>
        </div>
        {loading ? (
          <p className="muted">Loading earnings...</p>
        ) : revenueSeries.length === 0 ? (
          <p className="muted">No revenue in this range</p>
        ) : (
          <div className="table" style={{ gridTemplateColumns: "1fr" }}>
            <div className="table-head" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
              <span>Date</span>
              <span>Earnings</span>
              <span>Payout</span>
            </div>
            {revenueSeries.map((d) => {
              const commission = d.earnings * commissionRate;
              const payout = d.earnings - commission;
              return (
                <div key={d.date} className="table-row" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
                  <span>{d.date}</span>
                  <span>{formatCurrency(d.earnings)}</span>
                  <span>{formatCurrency(payout)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Settlement actions</h4>
          <span className="muted">Manual controls for finance</span>
        </div>
        <div className="actions" style={{ gap: 10 }}>
          <button className="btn primary" disabled={payoutBatchQueued || loading} onClick={handlePayoutBatch}>Trigger payout batch</button>
          <button className="btn ghost" onClick={fetchData}>Sync latest</button>
        </div>
        <div className="list" style={{ marginTop: 12 }}>
          {payments.slice(0, 6).map((p) => (
            <div key={p.bookingId} className="list-row">
              <div>
                <p>Booking {p.bookingId}</p>
                <small className="muted">Status: {p.status}</small>
              </div>
              <div className="actions" style={{ gap: 8 }}>
                <strong>{formatCurrency(p.amount)}</strong>
                <button className="pill-btn" disabled={p.status === "refunded"} onClick={() => handleManualRefund(p.bookingId)}>Refund</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {error && <div className="admin-card" style={{ border: "1px solid #c0392b" }}>{error}</div>}
      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminEarnings;
