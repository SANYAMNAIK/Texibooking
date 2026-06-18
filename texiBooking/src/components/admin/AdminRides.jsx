import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminRides = () => {
  const [rides, setRides] = useState([]);
  const [range, setRange] = useState("7d");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(new Set());

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);
  const { toasts, showToast, dismissToast } = useAdminToast();

  const fetchRides = async () => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/rides`, {
        headers,
        params: { range, ...(status ? { status } : {}) },
      });
      setRides(res.data?.rides || []);
    } catch (err) {
      const msg = err?.response?.data?.message || "Failed to load rides";
      setError(msg);
      showToast(msg, "danger");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchRides();
  }, [range, status, headers]);

  const markBusy = (bookingId, active = true) => {
    setBusy((prev) => {
      const next = new Set(prev);
      if (active) next.add(bookingId);
      else next.delete(bookingId);
      return next;
    });
  };

  const updateRideInState = (bookingId, ridePatch = {}) => {
    setRides((prev) => {
      const idx = prev.findIndex((r) => r.bookingId === bookingId);
      if (idx === -1) return prev;
      const next = [...prev];
      next[idx] = { ...prev[idx], ...ridePatch };
      return next;
    });
  };

  const cancelRide = async (bookingId) => {
    if (!window.confirm(`Cancel ride ${bookingId}?`)) return;
    markBusy(bookingId, true);
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/rides/${bookingId}/cancel`, {}, { headers });
      updateRideInState(bookingId, { status: "cancelled" });
      showToast(`Ride ${bookingId} cancelled`, "success");
    } catch (err) {
      const msg = err?.response?.data?.message || "Cancel failed";
      showToast(msg, "danger");
    } finally {
      markBusy(bookingId, false);
    }
  };

  const reassignRide = async (bookingId) => {
    const vendorId = window.prompt("Enter driver/vendor ID to assign:");
    if (!vendorId) {
      showToast("Vendor ID is required", "danger");
      return;
    }
    markBusy(bookingId, true);
    try {
      const res = await axios.post(`${API_BASE_URL}/api/v1/admin/rides/${bookingId}/reassign`, { vendorId }, { headers });
      const ride = res.data?.ride;
      if (ride) updateRideInState(bookingId, ride);
      showToast(`Ride ${bookingId} reassigned`, "success");
    } catch (err) {
      const msg = err?.response?.data?.message || "Reassign failed";
      showToast(msg, "danger");
    } finally {
      markBusy(bookingId, false);
    }
  };

  const endRide = async (bookingId) => {
    if (!window.confirm(`End ride ${bookingId}? This will mark it as completed.`)) return;
    markBusy(bookingId, true);
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/rides/${bookingId}/force-complete`, {}, { headers });
      updateRideInState(bookingId, { status: "completed" });
      showToast(`Ride ${bookingId} ended successfully`, "success");
    } catch (err) {
      const msg = err?.response?.data?.message || "End ride failed";
      showToast(msg, "danger");
    } finally {
      markBusy(bookingId, false);
    }
  };

  const formatCurrency = (value) => (value === null || value === undefined ? "-" : `Rs ${Number(value).toLocaleString("en-IN")}`);

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h4 style={{ margin: 0 }}>Rides</h4>
          <span className="muted">Filter by status and range</span>
        </div>
        <div className="filter-row">
          {["today", "7d", "30d"].map((opt) => (
            <button key={opt} className={range === opt ? "active" : ""} onClick={() => setRange(opt)}>
              {opt === "today" ? "Today" : opt === "7d" ? "Last 7 days" : "Last 30 days"}
            </button>
          ))}
          <button className={!status ? "active" : ""} onClick={() => setStatus("")}>All</button>
          <button className={status === "completed" ? "active" : ""} onClick={() => setStatus("completed")}>Completed</button>
          <button className={status === "active" ? "active" : ""} onClick={() => setStatus("active")}>Active</button>
        </div>
      </div>

      <div className="admin-card">
        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
        {loading ? (
          <p className="muted">Loading rides...</p>
        ) : rides.length === 0 ? (
          <p className="muted">No rides found</p>
        ) : (
          <div className="table" style={{ gridTemplateColumns: "1fr" }}>
            <div className="table-head" style={{ gridTemplateColumns: "1.2fr 1fr 1fr 0.8fr 1fr 1fr" }}>
              <span>Booking</span>
              <span>User</span>
              <span>Driver</span>
              <span>Status</span>
              <span>Fare</span>
              <span>Actions</span>
            </div>
            {rides.map((r) => (
              <div key={r.bookingId} className="table-row" style={{ gridTemplateColumns: "1.2fr 1fr 1fr 0.8fr 1fr 1fr" }}>
                <span>{r.bookingId}</span>
                <span>{r.userName || "-"}</span>
                <span>{r.driver?.name || r.driver?.driverName || "-"}</span>
                <span>{r.status}</span>
                <span>{formatCurrency(r.fare)}</span>
                <span style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="pill-btn" disabled={busy.has(r.bookingId)} onClick={() => reassignRide(r.bookingId)}>Reassign</button>
                  <button className="pill-btn" disabled={busy.has(r.bookingId) || r.status === "cancelled"} onClick={() => cancelRide(r.bookingId)}>Cancel</button>
                  {["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route", "pending"].includes(r.status) && (
                    <button className="pill-btn end-ride-btn" disabled={busy.has(r.bookingId)} onClick={() => endRide(r.bookingId)}>End Ride</button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminRides;
