import React, { useMemo, useState } from "react";
import { Link, useSearchParams, useNavigate } from "react-router-dom";
import axios from "axios";
import "../css/Login.css";
import bg from "../assets/loginbg.jpg";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const ResetPassword = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const role = useMemo(() => {
    const rawRole = searchParams.get("role");
    return rawRole === "vendor" ? "vendor" : "user";
  }, [searchParams]);

  const [email, setEmail] = useState(searchParams.get("email") || "");
  const [otp, setOtp] = useState("");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [status, setStatus] = useState({ type: "", message: "" });
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!email.trim() || !otp.trim()) {
      setStatus({ type: "error", message: "Email and OTP are required" });
      return;
    }

    if (!password.trim() || !confirmPassword.trim()) {
      setStatus({ type: "error", message: "Both password fields are required" });
      return;
    }

    if (password !== confirmPassword) {
      setStatus({ type: "error", message: "Passwords do not match" });
      return;
    }

    try {
      setSaving(true);
      setStatus({ type: "", message: "" });

      const endpoint = role === "vendor"
        ? `${API_BASE_URL}/api/v1/vendor/reset-password`
        : `${API_BASE_URL}/api/v1/user/reset-password`;

      const response = await axios.post(endpoint, {
        email: email.trim().toLowerCase(),
        otp: otp.trim(),
        password: password.trim(),
      });

      setStatus({
        type: "success",
        message: response.data?.message || "Password reset successful. Redirecting to login...",
      });

      setTimeout(() => {
        navigate(`/login?role=${role}`);
      }, 1200);
    } catch (error) {
      setStatus({
        type: "error",
        message: error.response?.data?.message || "Unable to reset password.",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="login-page">
      <img src={bg} alt="bg" className="login-bg" />

      <div className="login-card">
        <h3 className="auth-title">Reset Password</h3>

        <form onSubmit={handleSubmit}>
          <label>Email</label>
          <input
            type="email"
            value={email}
            placeholder="Enter your account email"
            onChange={(event) => setEmail(event.target.value)}
          />

          <label>OTP</label>
          <input
            type="text"
            value={otp}
            placeholder="Enter 6-digit OTP"
            onChange={(event) => setOtp(event.target.value)}
            maxLength={6}
          />

          <label>New Password</label>
          <input
            type="password"
            value={password}
            placeholder="Enter new password"
            onChange={(event) => setPassword(event.target.value)}
          />

          <label>Confirm Password</label>
          <input
            type="password"
            value={confirmPassword}
            placeholder="Confirm new password"
            onChange={(event) => setConfirmPassword(event.target.value)}
          />

          {status.message && <p className={`auth-status ${status.type}`}>{status.message}</p>}

          <button type="submit" className="login-btn" disabled={saving}>
            {saving ? "Resetting..." : "Reset Password"}
          </button>
        </form>

        <p className="register">
          Back to <Link to="/login">Login</Link>
        </p>
      </div>
    </div>
  );
};

export default ResetPassword;
