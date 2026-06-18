import React, { useEffect, useState } from "react";
import "../css/Login.css";
import bg from "../assets/loginbg.jpg";
import { FaApple, FaEye, FaEyeSlash, FaGoogle } from "react-icons/fa";
import axios from "axios";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { appleSignInWithPopup, googleSignInWithPopup } from "../utils/socialAuth";
import { consumeSessionNotice, getDefaultPathForRole, persistSession } from "../utils/authStorage";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const Login = () => {
  const [searchParams] = useSearchParams();
  const [role, setRole] = useState(searchParams.get("role") === "vendor" ? "vendor" : "user");
  const [email, setEmail] = useState("");   // changed
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState({});
  const [showPassword, setShowPassword] = useState(false);
  const [socialLoading, setSocialLoading] = useState("");
  const [sessionMessage, setSessionMessage] = useState("");

  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    setSessionMessage(location.state?.message || consumeSessionNotice());
  }, [location.state]);

  const getPostLoginPath = (sessionRole) => {
    const fromPath = location.state?.from?.pathname;
    if (sessionRole === "vendor" && fromPath?.startsWith("/vendor")) return fromPath;
    if (sessionRole === "user" && fromPath && !fromPath.startsWith("/admin") && !fromPath.startsWith("/vendor")) return fromPath;
    return getDefaultPathForRole(sessionRole);
  };

  const applyAuthSession = (payload, sessionRole = "user") => {
    const currentUser = sessionRole === "vendor" ? payload?.vendor : payload?.user;

    const displayName = currentUser?.firstName
      ? `${currentUser.firstName} ${currentUser.lastName || ""}`.trim()
      : (currentUser?.email || "User");

    const authUser = {
      id: currentUser?._id || null,
      name: displayName,
      email: currentUser?.email || email.trim().toLowerCase(),
      mobile: currentUser?.mobile || "",
      role: sessionRole,
      avatarUrl: currentUser?.avatarUrl || "",
      emergencyContactName: currentUser?.emergencyContactName || "",
      emergencyContactPhone: currentUser?.emergencyContactPhone || "",
    };

    persistSession({
      role: sessionRole,
      token: payload?.token || "",
      authUser,
    });

    navigate(getPostLoginPath(sessionRole), { replace: true });
  };

  // API call
  const loginUser = async (email, password) => {
    try {
      console.log("Sending login request:", { email, role });

      const url = role === "user"
        ? `${API_BASE_URL}/api/v1/user/login`
        : `${API_BASE_URL}/api/v1/vendor/login`;

      const res = await axios.post(
        url,
        {
          email: email.trim(),
          password: password.trim(),
          role,
        },
        {
          headers:{
            "Content-Type":"application/json"
          }
        }
      )

      const payload = res.data;
      applyAuthSession(payload, role);


      /* const res = await axios.post(
        "http://localhost:3003/api/v1/user/login",
        {
          email: email.trim(),   // changed
          password: password.trim(),
          role,
        },
        {
          headers: {
            "Content-Type": "application/json",
          },
        }
      ); */

      /* console.log("SUCCESS:", res.data);
      alert("Login Successful!");
      navigate("/"); */

    } catch (err) {
      console.log("ERROR:", err.response?.data);
      const retryAfterSec = err.response?.data?.retryAfterSec;
      const retryHint = retryAfterSec ? ` Try again in ${retryAfterSec} seconds.` : "";
      alert((err.response?.data?.message || "Login Failed") + retryHint);
    }
  };

  const onGoogleContinue = async () => {
    try {
      setSocialLoading("google");
      const code = await googleSignInWithPopup();
      const endpoint = role === "vendor"
        ? `${API_BASE_URL}/api/v1/vendor/oauth/google`
        : `${API_BASE_URL}/api/v1/user/oauth/google`;

      const response = await axios.post(endpoint, { code }, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      applyAuthSession(response.data, role);
    } catch (error) {
      alert(error.response?.data?.message || error.message || "Google login failed");
    } finally {
      setSocialLoading("");
    }
  };

  const onAppleContinue = async () => {
    try {
      setSocialLoading("apple");
      const { idToken, fullName } = await appleSignInWithPopup();
      const endpoint = role === "vendor"
        ? `${API_BASE_URL}/api/v1/vendor/oauth/apple`
        : `${API_BASE_URL}/api/v1/user/oauth/apple`;

      const response = await axios.post(endpoint, {
        idToken,
        fullName,
      }, {
        headers: {
          "Content-Type": "application/json",
        },
      });

      applyAuthSession(response.data, role);
    } catch (error) {
      alert(error.response?.data?.message || error.message || "Apple login failed");
    } finally {
      setSocialLoading("");
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();

    let newErrors = {};

    // Email validation
    if (!email) {
      newErrors.email = "Email is required";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      newErrors.email = "Enter valid email address";
    }

    // Password validation
    if (!password) {
      newErrors.password = "Password is required";
    }

    setErrors(newErrors);

    if (Object.keys(newErrors).length === 0) {
      loginUser(email, password);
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

        <form onSubmit={handleSubmit}>
          {sessionMessage && <p className="error">{sessionMessage}</p>}
          {/* Email Field */}
          <label>Email</label>
          <input
            type="email"
            placeholder="Enter your email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.target.value)) {
                setErrors({ ...errors, email: "" });
              }
            }}
          />
          {errors.email && <p className="error">{errors.email}</p>}

          {/* Password Field */}
          <label>Password</label>
          <div className="password-field">
            <input
              type={showPassword ? "text" : "password"}
              placeholder="Enter your password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (e.target.value.length > 0) {
                  setErrors({ ...errors, password: "" });
                }
              }}
            />
            <span
              className="eye-icon"
              onClick={() => setShowPassword(!showPassword)}
            >
              {showPassword ? <FaEye /> : <FaEyeSlash />}
            </span>
          </div>
          {errors.password && <p className="error">{errors.password}</p>}

          <div className="forgot"><Link to="/forgot-password">Forgot Password?</Link></div>

          <button type="submit" className="login-btn">
            Login
          </button>

          <div className="auth-divider">
            <span>or</span>
          </div>

          <div className="social-auth">
            <button type="button" className="social-btn google-btn" onClick={onGoogleContinue} disabled={socialLoading === "google"}>
              <FaGoogle />
              <span>{socialLoading === "google" ? "Connecting Google..." : "Continue with Google"}</span>
            </button>

            <button type="button" className="social-btn apple-btn" onClick={onAppleContinue} disabled={socialLoading === "apple"}>
              <FaApple />
              <span>{socialLoading === "apple" ? "Connecting Apple..." : "Continue with Apple"}</span>
            </button>
          </div>
        </form>

        <p className="register">
          Don't have an account? <Link to="/register">Register</Link>
        </p>
      </div>
    </div>
  );
};

export default Login;
