import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const BLOCKED_TABLE_COLUMNS = "1.1fr 1.4fr 1fr 0.7fr 0.8fr 1fr";

const AdminBlockedUsers = () => {
  const [users, setUsers] = useState([]);
  const [q, setQ] = useState("");
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioningUserId, setActioningUserId] = useState("");

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchBlockedUsers = async (query = "") => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/users/blocked`, {
        headers,
        params: query ? { q: query } : {},
      });
      setUsers(res.data?.users || []);
      setTotal(Number(res.data?.total) || 0);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load blocked users");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchBlockedUsers();
  }, [headers]);

  const unblockUser = async (userId) => {
    if (!userId) return;
    setActioningUserId(userId);
    setError("");
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/users/${userId}/status`, { status: "active" }, { headers });
      setUsers((prev) => prev.filter((u) => String(u._id || u.id || "") !== String(userId)));
      setTotal((prev) => Math.max(0, prev - 1));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to unblock user");
    } finally {
      setActioningUserId("");
    }
  };

  return (
    <div className="admin-dashboard">
      <div className="admin-card">
        <div className="card-head" style={{ gap: 12 }}>
          <div>
            <h4>Blocked Users</h4>
            <span className="muted">Total blocked users: {total}</span>
          </div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <input
              type="text"
              placeholder="Search blocked users"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") fetchBlockedUsers(e.target.value);
              }}
              style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid #1a2540", background: "#0f1a2e", color: "#e8edf5" }}
            />
            <button className="btn ghost" onClick={() => fetchBlockedUsers(q)}>Search</button>
          </div>
        </div>

        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}

        {loading ? (
          <p className="muted">Loading blocked users...</p>
        ) : users.length === 0 ? (
          <p className="muted">No blocked users found</p>
        ) : (
          <div className="table">
            <div className="table-head" style={{ gridTemplateColumns: BLOCKED_TABLE_COLUMNS }}>
              <span>Name</span>
              <span>Email</span>
              <span>Mobile</span>
              <span>Rides</span>
              <span>KYC</span>
              <span>Actions</span>
            </div>
            {users.map((u) => {
              const rowUserId = String(u._id || u.id || "").trim();
              return (
              <div key={u._id || u.id || u.email} className="table-row" style={{ gridTemplateColumns: BLOCKED_TABLE_COLUMNS }}>
                <span>{`${u.firstName || ""} ${u.lastName || ""}`.trim() || "-"}</span>
                <span>{u.email || "-"}</span>
                <span>{u.mobile || "-"}</span>
                <span>{Number.isFinite(Number(u.ridesCount)) ? Number(u.ridesCount) : 0}</span>
                <span>{u.kycStatus || "-"}</span>
                <span className="actions">
                  <button
                    className="pill-btn"
                    style={{ background: "#1f9d55", color: "#fff" }}
                    disabled={!rowUserId || actioningUserId === rowUserId}
                    onClick={() => unblockUser(rowUserId)}
                  >
                    Unblock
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

export default AdminBlockedUsers;
