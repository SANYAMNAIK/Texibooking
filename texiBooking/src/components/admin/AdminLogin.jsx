import React, { useEffect, useState } from "react";
import axios from "axios";
import "../../css/Login.css";
import { useLocation, useNavigate } from "react-router-dom";
import { consumeSessionNotice, getDefaultPathForRole, persistSession } from "../../utils/authStorage";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminLogin = () => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    setError(location.state?.message || consumeSessionNotice());
  }, [location.state]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await axios.post(`${API_BASE_URL}/api/v1/admin/login`, {
        email: email.trim(),
        password: password.trim(),
      });
      const payload = res.data;
      const admin = payload.admin || {};
      const displayName = admin.firstName ? `${admin.firstName} ${admin.lastName || ""}`.trim() : admin.email || "Admin";
      const authUser = { ...admin, name: displayName, role: "admin" };
      persistSession({ role: "admin", token: payload.token || "", authUser });
      const fromPath = location.state?.from?.pathname;
      navigate(fromPath?.startsWith("/admin") ? fromPath : getDefaultPathForRole("admin"), { replace: true });
    } catch (err) {
      setError(err?.response?.data?.message || "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-page">
      <div className="login-card">
        <h3 style={{ marginBottom: 12 }}>Admin Login</h3>
        <form onSubmit={handleSubmit}>
          <label>Email</label>
          <input
            type="email"
            placeholder="admin@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <label>Password</label>
          <input
            type="password"
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && <p className="error">{error}</p>}
          <button type="submit" className="login-btn" disabled={loading}>
            {loading ? "Signing in..." : "Login"}
          </button>
        </form>
      </div>
    </div>
  );
};

export default AdminLogin;
