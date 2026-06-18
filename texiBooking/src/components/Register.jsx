import React, { useState } from "react";
import "../css/Register.css";
import bg from "../assets/loginbg.jpg";
import { FaApple, FaEye, FaEyeSlash, FaGoogle } from "react-icons/fa";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";
import { appleSignInWithPopup, googleSignInWithPopup } from "../utils/socialAuth";
import { getDefaultPathForRole, persistSession } from "../utils/authStorage";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";


const Register = () => {

  const [role, setRole] = useState("user");

  const navigate = useNavigate();

  const [form, setForm] = useState({
    firstName: "",
    lastName: "",
    email: "",
    mobile: "",
    password: "",
    confirmPassword: ""
  });

  const [errors, setErrors] = useState({});
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [socialLoading, setSocialLoading] = useState("");

  const applyAuthSession = (payload, sessionRole = "user") => {
    const currentUser = sessionRole === "vendor" ? payload?.vendor : payload?.user;
    const displayName = currentUser?.firstName
      ? `${currentUser.firstName} ${currentUser.lastName || ""}`.trim()
      : (currentUser?.email || "User");

    const authUser = {
      id: currentUser?._id || null,
      name: displayName,
      email: currentUser?.email || "",
      mobile: currentUser?.mobile || "",
      role: sessionRole,
      avatarUrl: currentUser?.avatarUrl || "",
      emergencyContactName: currentUser?.emergencyContactName || "",
      emergencyContactPhone: currentUser?.emergencyContactPhone || "",
    };

    persistSession({ role: sessionRole, token: payload?.token || "", authUser });

    navigate(getDefaultPathForRole(sessionRole), { replace: true });
  };

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value });
  };

  const validate = () => {

    let newErrors = {};

    if (!form.firstName) newErrors.firstName = "First name required";
    if (!form.lastName) newErrors.lastName = "Last name required";

    if (!form.email) {
      newErrors.email = "Email required";
    } 
    else if (!/\S+@\S+\.\S+/.test(form.email)) {
      newErrors.email = "Invalid email";
    }

    if (!form.mobile) {
      newErrors.mobile = "Mobile required";
    }
    else if (!/^[0-9]{10}$/.test(form.mobile)) {
      newErrors.mobile = "Enter valid 10 digit number";
    }

    if (!form.password) {
      newErrors.password = "Password required";
    }

    if (form.password !== form.confirmPassword) {
      newErrors.confirmPassword = "Passwords do not match";
    }

    return newErrors;
  };

  const handleSubmit =  async (e) => {
    e.preventDefault();

    const validationErrors = validate();

    if (Object.keys(validationErrors).length > 0) {
      setErrors(validationErrors);
    } else {
      
      try {

        const url = 
        role === "user" ? `${API_BASE_URL}/api/v1/user/register` :  `${API_BASE_URL}/api/v1/vendor/register`;

        const res = await axios.post(url , {
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          email: form.email.trim(),
          mobile: form.mobile.trim(),
          password: form.password.trim(),
          role,
        }
        , {
          headers: {
            "Content-Type": "application/json",
          }
        });

        console.log("SUCCESS:", res.data);
        alert("Registration Successful!");
        navigate(`/login?role=${role}`);

      } catch (error) {
        console.log("ERROR:", error.response?.data);
        alert(error.response?.data?.message || "Registration Failed");
      }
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
      alert(error.response?.data?.message || error.message || "Google signup failed");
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
      alert(error.response?.data?.message || error.message || "Apple signup failed");
    } finally {
      setSocialLoading("");
    }
  };

  return (
    <div className="register-page">

      <img src={bg} alt="bg" className="register-bg"/>

      <div className="register-card">

        {/* Toggle */}

        <div className="register-toggle">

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

          {/* First Name */}

          <label>First Name</label>
          <input
            type="text"
            name="firstName"
            placeholder="First Name"
            onChange={handleChange}
          />
          {errors.firstName && <p className="error">{errors.firstName}</p>}

          {/* Last Name */}

          <label>Last Name</label>
          <input
            type="text"
            name="lastName"
            placeholder="Last Name"
            onChange={handleChange}
          />
          {errors.lastName && <p className="error">{errors.lastName}</p>}

          {/* Email */}

          <label>Email</label>
          <input
            type="email"
            name="email"
            placeholder="Enter email"
            onChange={handleChange}
          />
          {errors.email && <p className="error">{errors.email}</p>}

          {/* Mobile */}

          <label>Mobile No.</label>
          <input
            type="text"
            name="mobile"
            placeholder="Mobile No."
            onChange={handleChange}
          />
          {errors.mobile && <p className="error">{errors.mobile}</p>}

          {/* Password */}

          <label>Password</label>

          <div className="password-field">
            <input
              type={showPassword ? "text" : "password"}
              name="password"
              placeholder="Password"
              onChange={handleChange}
            />

            <span onClick={() => setShowPassword(!showPassword)}>
              {showPassword ? <FaEye /> : <FaEyeSlash />}
            </span>
          </div>

          {errors.password && <p className="error">{errors.password}</p>}

          {/* Confirm Password */}

          <label>Confirm Password</label>

          <div className="password-field">
            <input
              type={showConfirm ? "text" : "password"}
              name="confirmPassword"
              placeholder="Confirm Password"
              onChange={handleChange}
            />

            <span onClick={() => setShowConfirm(!showConfirm)}>
              {showConfirm ? <FaEye /> : <FaEyeSlash />}
            </span>
          </div>

          {errors.confirmPassword && (
            <p className="error">{errors.confirmPassword}</p>
          )}

          <button className="register-btn">Register</button>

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

        <p className="login-link">
          Already have an account? <Link to="/login">Login</Link>
        </p>

      </div>

    </div>
  );
};

export default Register;
