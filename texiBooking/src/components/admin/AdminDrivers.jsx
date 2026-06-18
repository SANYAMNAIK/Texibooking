import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const DRIVER_TABLE_COLUMNS = "1.1fr 1.4fr 1fr 0.8fr 0.8fr 1.6fr";

const AdminDrivers = () => {
  const [drivers, setDrivers] = useState([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioningDriverId, setActioningDriverId] = useState("");

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchDrivers = async (query = "") => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/drivers`, {
        headers,
        params: query ? { q: query } : {},
      });
      setDrivers(res.data?.drivers || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load drivers");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDrivers();
  }, [headers]);

  const updateDriverStatus = async (driverId, status) => {
    if (!driverId || !status) return;
    setActioningDriverId(driverId);
    setError("");
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/drivers/${driverId}/status`, { status }, { headers });
      setDrivers((prev) => prev.map((d) => (String(d._id || d.id || "") === String(driverId) ? { ...d, status } : d)));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to update driver status");
    } finally {
      setActioningDriverId("");
    }
  };

  const deleteDriver = async (driverId) => {
    if (!driverId) return;
    const ok = window.confirm("Delete this driver permanently?");
    if (!ok) return;
    setActioningDriverId(driverId);
    setError("");
    try {
      await axios.delete(`${API_BASE_URL}/api/v1/admin/drivers/${driverId}`, { headers });
      setDrivers((prev) => prev.filter((d) => String(d._id || d.id || "") !== String(driverId)));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to delete driver");
    } finally {
      setActioningDriverId("");
    }
  };

  return (
    <div className="admin-dashboard">
      <div className="admin-card">
        <div className="card-head" style={{ gap: 12 }}>
          <div>
            <h4>Drivers</h4>
            <span className="muted">Registered vendors</span>
          </div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <input
              type="text"
              placeholder="Search name/email/mobile"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") fetchDrivers(e.target.value);
              }}
              style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid #1a2540", background: "#0f1a2e", color: "#e8edf5" }}
            />
            <button className="btn ghost" onClick={() => fetchDrivers(q)}>Search</button>
          </div>
        </div>
        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
        {loading ? (
          <p className="muted">Loading drivers...</p>
        ) : drivers.length === 0 ? (
          <p className="muted">No drivers found</p>
        ) : (
          <div className="table">
            <div className="table-head" style={{ gridTemplateColumns: DRIVER_TABLE_COLUMNS }}>
              <span>Name</span>
              <span>Email</span>
              <span>Mobile</span>
              <span>KYC</span>
              <span>Status</span>
              <span>Actions</span>
            </div>
            {drivers.map((d) => {
              const rowDriverId = String(d._id || d.id || "").trim();
              return (
              <div key={d._id || d.id || d.email} className="table-row" style={{ gridTemplateColumns: DRIVER_TABLE_COLUMNS }}>
                <span>{`${d.firstName || ""} ${d.lastName || ""}`.trim() || "-"}</span>
                <span>{d.email || "-"}</span>
                <span>{d.mobile || "-"}</span>
                <span>{d.kycStatus || "-"}</span>
                <span>{String(d.status || "active").toLowerCase() === "blocked" ? "Blocked" : (d.isOnline ? "Online" : "Offline")}</span>
                <span className="actions" style={{ gap: 8 }}>
                  {String(d.status || "").toLowerCase() === "blocked" ? (
                    <button
                      className="pill-btn"
                      style={{ background: "#1f9d55", color: "#fff" }}
                      disabled={!rowDriverId || actioningDriverId === rowDriverId}
                      onClick={() => updateDriverStatus(rowDriverId, "active")}
                    >
                      Unblock
                    </button>
                  ) : (
                    <button
                      className="pill-btn"
                      style={{ background: "#c0392b", color: "#fff" }}
                      disabled={!rowDriverId || actioningDriverId === rowDriverId}
                      onClick={() => updateDriverStatus(rowDriverId, "blocked")}
                    >
                      Block
                    </button>
                  )}
                  <button
                    className="pill-btn"
                    style={{ background: "#7f8c8d", color: "#fff" }}
                    disabled={!rowDriverId || actioningDriverId === rowDriverId}
                    onClick={() => deleteDriver(rowDriverId)}
                  >
                    Delete
                  </button>
                </span>
              </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default AdminDrivers;
