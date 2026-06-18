import React, { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import axios from "axios";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminProfile = () => {
  const [form, setForm] = useState({ firstName: "", lastName: "", email: "", avatarUrl: "" });
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => token ? { Authorization: `Bearer ${token}` } : {}, [token]);
  const navigate = useNavigate();

  useEffect(() => {
    const loadProfile = async () => {
      if (!token) {
        setError("Missing admin token. Please log in again.");
        setLoading(false);
        return;
      }
      try {
        const res = await axios.get(`${API_BASE_URL}/api/v1/admin/me`, { headers });
        const admin = res.data?.admin || {};
        setForm({
          firstName: admin.firstName || "",
          lastName: admin.lastName || "",
          email: admin.email || "",
          avatarUrl: admin.avatarUrl || "",
        });
        setError("");
      } catch (err) {
        setError(err?.response?.data?.message || "Failed to load profile");
      } finally {
        setLoading(false);
      }
    };

    loadProfile();
  }, [token, headers]);

  const onChange = (field, value) => {
    setForm((prev) => ({ ...prev, [field]: value }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!token) {
      setError("Missing admin token. Please log in again.");
      return;
    }
    setSaving(true);
    setMessage("");
    setError("");
    try {
      const payload = {
        firstName: form.firstName,
        lastName: form.lastName,
        avatarUrl: form.avatarUrl,
      };
      if (newPassword) {
        payload.currentPassword = currentPassword;
        payload.newPassword = newPassword;
      }
      const res = await axios.patch(`${API_BASE_URL}/api/v1/admin/me`, payload, { headers });
      const updated = res.data?.admin || {};
      setForm({
        firstName: updated.firstName || "",
        lastName: updated.lastName || "",
        email: updated.email || form.email,
        avatarUrl: updated.avatarUrl || "",
      });
      setCurrentPassword("");
      setNewPassword("");
      localStorage.setItem("authUser", JSON.stringify({ ...updated, name: `${updated.firstName || ""} ${updated.lastName || ""}`.trim(), role: "admin" }));
      setMessage("Profile updated");
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to update profile");
    } finally {
      setSaving(false);
    }
  };

  const initials = (form.firstName || form.email || "A").slice(0, 1).toUpperCase();
  const fullName = `${form.firstName || ""} ${form.lastName || ""}`.trim() || "Admin";

  const handleLogout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("role");
    localStorage.removeItem("authUser");
    navigate("/admin/login");
  };

  return (
    <div className="admin-dashboard profile-page">
      {loading ? (
        <div className="admin-card"><p className="muted">Loading...</p></div>
      ) : (
        <>
          <div className="admin-card profile-hero">
            <div className="hero-main">
              <div className="avatar-lg" aria-label="Admin avatar">
                {form.avatarUrl ? <img src={form.avatarUrl} alt={fullName} className="avatar-img" /> : initials}
              </div>
              <div className="hero-text">
                <div className="eyebrow">Account</div>
                <h3 style={{ margin: 0 }}>{fullName}</h3>
                <p className="muted" style={{ margin: 0 }}>{form.email}</p>
                <div className="badge-row">
                  <span className="badge">Admin</span>
                  <span className="badge badge-green">Active</span>
                  <span className="badge">Secure login</span>
                </div>
              </div>
            </div>
            <div className="hero-actions">
              <button className="pill-btn" type="button" onClick={handleLogout}>Logout</button>
              <button className="btn primary" type="submit" form="admin-profile-form" disabled={saving}>{saving ? "Saving..." : "Save"}</button>
            </div>
          </div>

          <form id="admin-profile-form" className="profile-grid" onSubmit={handleSubmit}>
            <div className="admin-card profile-card">
              <div className="card-head">
                <h4>Profile details</h4>
                <span className="muted">Your public admin identity</span>
              </div>
              <div className="form-grid">
                <div className="input-row">
                  <label>
                    <span>First Name</span>
                    <input type="text" value={form.firstName} onChange={(e) => onChange("firstName", e.target.value)} required />
                  </label>
                  <label>
                    <span>Last Name</span>
                    <input type="text" value={form.lastName} onChange={(e) => onChange("lastName", e.target.value)} />
                  </label>
                </div>
                <div className="input-row">
                  <label>
                    <span>Email</span>
                    <input type="email" value={form.email} disabled />
                  </label>
                  <label>
                    <span>Avatar URL</span>
                    <input type="text" value={form.avatarUrl} onChange={(e) => onChange("avatarUrl", e.target.value)} placeholder="https://..." />
                  </label>
                </div>
                <div className="chip-grid">
                  <div className="chip-card">
                    <p className="muted">Role</p>
                    <p style={{ margin: 0, fontWeight: 700 }}>Admin</p>
                  </div>
                  <div className="chip-card">
                    <p className="muted">Status</p>
                    <p style={{ margin: 0, fontWeight: 700, color: "#1f9d55" }}>Active</p>
                  </div>
                  <div className="chip-card">
                    <p className="muted">Security</p>
                    <p style={{ margin: 0, fontWeight: 700 }}>2FA ready</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="admin-card profile-card">
              <div className="card-head">
                <h4>Security</h4>
                <span className="muted">Change password (optional)</span>
              </div>
              <div className="form-grid">
                <div className="input-row">
                  <label>
                    <span>Current Password</span>
                    <input type="password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} placeholder="Current password" />
                  </label>
                  <label>
                    <span>New Password</span>
                    <input type="password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} placeholder="New password" />
                  </label>
                </div>
                <div className="info-stack">
                  <div className="pill">Password must be at least 8 characters.</div>
                  <div className="pill">We sign out other sessions on password change.</div>
                </div>
                {message && <div className="tag" style={{ background: "#1f9d55" }}>{message}</div>}
                {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
                <div style={{ display: "flex", justifyContent: "flex-end" }}>
                  <button className="btn primary" type="submit" disabled={saving}>{saving ? "Saving..." : "Save Changes"}</button>
                </div>
              </div>
            </div>

            <div className="admin-card profile-card subtle-card">
              <div className="card-head">
                <h4>Session</h4>
                <span className="muted">Control your access</span>
              </div>
              <div className="session-row">
                <div>
                  <p style={{ margin: 0, fontWeight: 700 }}>Sign out of admin</p>
                  <p className="muted" style={{ margin: 0 }}>Clears tokens on this device only.</p>
                </div>
                <button className="pill-btn" type="button" onClick={handleLogout}>Logout</button>
              </div>
            </div>
          </form>
        </>
      )}
    </div>
  );
};

export default AdminProfile;
