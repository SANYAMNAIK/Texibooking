import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const USER_TABLE_COLUMNS = "1.1fr 1.4fr 1fr 0.7fr 0.8fr 0.8fr 1.6fr";

const AdminUsers = () => {
  const [users, setUsers] = useState([]);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioningUserId, setActioningUserId] = useState("");

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchUsers = async (query = "") => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/admin/users`, {
        headers,
        params: query ? { q: query } : {},
      });
      setUsers(res.data?.users || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load users");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchUsers();
  }, [headers]);

  const updateUserStatus = async (userId, status) => {
    if (!userId || !status) return;
    setActioningUserId(userId);
    setError("");
    try {
      await axios.post(`${API_BASE_URL}/api/v1/admin/users/${userId}/status`, { status }, { headers });
      setUsers((prev) => prev.map((u) => (String(u._id || u.id || "") === String(userId) ? { ...u, status } : u)));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to update user status");
    } finally {
      setActioningUserId("");
    }
  };

  const deleteUser = async (userId) => {
    if (!userId) return;
    const ok = window.confirm("Delete this user permanently?");
    if (!ok) return;
    setActioningUserId(userId);
    setError("");
    try {
      await axios.delete(`${API_BASE_URL}/api/v1/admin/users/${userId}`, { headers });
      setUsers((prev) => prev.filter((u) => String(u._id || u.id || "") !== String(userId)));
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to delete user");
    } finally {
      setActioningUserId("");
    }
  };

  return (
    <div className="admin-dashboard">
      <div className="admin-card">
        <div className="card-head" style={{ gap: 12 }}>
          <div>
            <h4>Users</h4>
            <span className="muted">Showing registered users</span>
          </div>
          <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
            <input
              type="text"
              placeholder="Search name/email/mobile"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") fetchUsers(e.target.value);
              }}
              style={{ padding: "8px 10px", borderRadius: 8, border: "1px solid #1a2540", background: "#0f1a2e", color: "#e8edf5" }}
            />
            <button className="btn ghost" onClick={() => fetchUsers(q)}>Search</button>
          </div>
        </div>
        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
        {loading ? (
          <p className="muted">Loading users...</p>
        ) : users.length === 0 ? (
          <p className="muted">No users found</p>
        ) : (
          <div className="table">
            <div className="table-head" style={{ gridTemplateColumns: USER_TABLE_COLUMNS }}>
              <span>Name</span>
              <span>Email</span>
              <span>Mobile</span>
              <span>Rides</span>
              <span>KYC</span>
              <span>Status</span>
              <span>Actions</span>
            </div>
            {users.map((u) => {
              const rowUserId = String(u._id || u.id || "").trim();
              return (
                <div key={u._id || u.id || u.email} className="table-row" style={{ gridTemplateColumns: USER_TABLE_COLUMNS }}>
                  <span>{`${u.firstName || ""} ${u.lastName || ""}`.trim() || "-"}</span>
                  <span>{u.email || "-"}</span>
                  <span>{u.mobile || "-"}</span>
                  <span>{Number.isFinite(Number(u.ridesCount)) ? Number(u.ridesCount) : (Array.isArray(u.rides) ? u.rides.length : 0)}</span>
                  <span>{u.kycStatus || "-"}</span>
                  <span>{u.status || "active"}</span>
                  <span className="actions" style={{ gap: 8 }}>
                    {String(u.status || "").toLowerCase() === "blocked" ? (
                      <button
                        className="pill-btn"
                        style={{ background: "#1f9d55", color: "#fff" }}
                        disabled={!rowUserId || actioningUserId === rowUserId}
                        onClick={() => updateUserStatus(rowUserId, "active")}
                      >
                        Unblock
                      </button>
                    ) : (
                      <button
                        className="pill-btn"
                        style={{ background: "#c0392b", color: "#fff" }}
                        disabled={!rowUserId || actioningUserId === rowUserId}
                        onClick={() => updateUserStatus(rowUserId, "blocked")}
                      >
                        Block
                      </button>
                    )}
                    <button
                      className="pill-btn"
                      style={{ background: "#7f8c8d", color: "#fff" }}
                      disabled={!rowUserId || actioningUserId === rowUserId}
                      onClick={() => deleteUser(rowUserId)}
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

export default AdminUsers;
