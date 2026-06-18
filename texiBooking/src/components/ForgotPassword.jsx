import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";
import "../css/Login.css";
import bg from "../assets/loginbg.jpg";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const ForgotPassword = () => {
  const navigate = useNavigate();
  const [role, setRole] = useState("user");
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState({ type: "", message: "" });
  const [sending, setSending] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!email.trim()) {
      setStatus({ type: "error", message: "Email is required" });
      return;
    }

    try {
      setSending(true);
      setStatus({ type: "", message: "" });

      const endpoint = role === "vendor"
        ? `${API_BASE_URL}/api/v1/vendor/forgot-password`
        : `${API_BASE_URL}/api/v1/user/forgot-password`;

      const response = await axios.post(endpoint, {
        email: email.trim().toLowerCase(),
      });

      setStatus({
        type: "success",
        message: response.data?.message || "OTP sent if account exists.",
      });

      setTimeout(() => {
        navigate(`/reset-password?role=${role}&email=${encodeURIComponent(email.trim().toLowerCase())}`);
      }, 900);
    } catch (error) {
      setStatus({
        type: "error",
        message: error.response?.data?.message || "Unable to process request right now.",
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="login-page">
      <img src={bg} alt="bg" className="login-bg" />

      <div className="login-card">
        <div className="login-toggle">
          <button
            className={role === "user" ? "active" : ""}
            onClick={() => setRole("user")}
            type="button"
          >
            User
          </button>
          <button
            className={role === "vendor" ? "active" : ""}
            onClick={() => setRole("vendor")}
            type="button"
          >
            Vendor
          </button>
        </div>

        <h3 className="auth-title">Forgot Password</h3>

        <form onSubmit={handleSubmit}>
          <label>Email</label>
          <input
            type="email"
            value={email}
            placeholder="Enter your account email"
            onChange={(event) => setEmail(event.target.value)}
          />

          {status.message && <p className={`auth-status ${status.type}`}>{status.message}</p>}

          <button type="submit" className="login-btn" disabled={sending}>
            {sending ? "Sending..." : "Send OTP"}
          </button>
        </form>

        <p className="register">
          Remember your password? <Link to="/login">Login</Link>
        </p>
      </div>
    </div>
  );
};

export default ForgotPassword;
