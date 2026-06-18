import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const BLOCKED_DRIVER_COLUMNS = "1.1fr 1.4fr 1fr 0.8fr 1.4fr";

const AdminBlockedDrivers = () => {
  const [drivers, setDrivers] = useState([]);
  const [q, setQ] = useState("");
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioningDriverId, setActioningDriverId] = useState("");

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchBlockedDrivers = async (query = "") => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/drivers/blocked`, {
        headers,
        params: query ? { q: query } : {},
      });
      setDrivers(res.data?.drivers || []);
      setTotal(Number(res.data?.total) || 0);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load blocked drivers");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBlockedDrivers();
  }, [headers]);

  const unblockDriver = async (driverId) => {
    if (!driverId) return;
    setActioningDriverId(driverId);
    setError("");
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/drivers/${driverId}/status`, { status: "active" }, { headers });
      setDrivers((prev) => prev.filter((d) => String(d._id || d.id || "") !== String(driverId)));
      setTotal((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to unblock driver");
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
      setTotal((prev) => Math.max(0, prev - 1));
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
            <h4>Blocked Drivers</h4>
            <span className="muted">Total blocked drivers: {total}</span>
          </div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <input
              type="text"
              placeholder="Search blocked drivers"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") fetchBlockedDrivers(e.target.value);
              }}
              style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid #1a2540", background: "#0f1a2e", color: "#e8edf5" }}
            />
            <button className="btn ghost" onClick={() => fetchBlockedDrivers(q)}>Search</button>
          </div>
        </div>

        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}

        {loading ? (
          <p className="muted">Loading blocked drivers...</p>
        ) : drivers.length === 0 ? (
          <p className="muted">No blocked drivers found</p>
        ) : (
          <div className="table">
            <div className="table-head" style={{ gridTemplateColumns: BLOCKED_DRIVER_COLUMNS }}>
              <span>Name</span>
              <span>Email</span>
              <span>Mobile</span>
              <span>KYC</span>
              <span>Actions</span>
            </div>
            {drivers.map((d) => {
              const rowDriverId = String(d._id || d.id || "").trim();
              return (
                <div key={d._id || d.id || d.email} className="table-row" style={{ gridTemplateColumns: BLOCKED_DRIVER_COLUMNS }}>
                  <span>{`${d.firstName || ""} ${d.lastName || ""}`.trim() || "-"}</span>
                  <span>{d.email || "-"}</span>
                  <span>{d.mobile || "-"}</span>
                  <span>{d.kycStatus || "-"}</span>
                  <span className="actions">
                    <button
                      className="pill-btn"
                      style={{ background: "#1f9d55", color: "#fff" }}
                      disabled={!rowDriverId || actioningDriverId === rowDriverId}
                      onClick={() => unblockDriver(rowDriverId)}
                    >
                      Unblock
                    </button>
                    <button
                      className="pill-btn"
                      style={{ background: "#7f8c8d", color: "#fff", marginLeft: 8 }}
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

export default AdminBlockedDrivers;
