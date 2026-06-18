import React, { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { FaChevronDown } from 'react-icons/fa'
import axios from 'axios'
import logo from '../assets/logo.png'
import '../css/Nav.css'
import { clearSession } from '../utils/authStorage'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const Nav = () => {
  const navigate = useNavigate();
  const profileRef = useRef(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const readAuthUser = () => {
    const rawAuthUser = localStorage.getItem("authUser");

    if (rawAuthUser) {
      try {
        return JSON.parse(rawAuthUser);
      } catch {
        localStorage.removeItem("authUser");
      }
    }

    const legacyUser = localStorage.getItem("user");
    if (legacyUser) {
      return {
        name: legacyUser,
        role: localStorage.getItem("role") || "user",
        avatarUrl: `https://ui-avatars.com/api/?name=${encodeURIComponent(legacyUser)}&background=1f4b99&color=ffffff&bold=true`,
      };
    }

    return null;
  };

  const authUser = readAuthUser();

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  const initials = (() => {
    if (!authUser?.name) return "U";

    return authUser.name
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0].toUpperCase())
      .join("");
  })();

  const handleLogout = async () => {
    const token = localStorage.getItem("token");
    const role = localStorage.getItem("role") || "user";

    if (token) {
      try {
        const endpoint = role === "vendor"
          ? `${API_BASE_URL}/api/v1/vendor/logout`
          : `${API_BASE_URL}/api/v1/user/logout`;

        await axios.post(endpoint, {}, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });
      } catch {
        // Logout should still continue on the client even if API call fails.
      }
    }

    clearSession();
    setMenuOpen(false);
    navigate("/login");
  };

  return (
    <nav className="nav">

      <div className="nav-left">
        <img src={logo} alt="logo" className="nav-logo" />
      </div>

      {/* Desktop Navigation */}
      {authUser?.role !== "vendor" && (
        <div className="nav-center">
          <Link to="/">Home</Link>
          <Link to="/about">About us</Link>
          <Link to="/contact">Contact</Link>
        </div>
      )}

      {/* Mobile Hamburger Button */}
      {authUser?.role !== "vendor" && (
        <button
          className="nav-hamburger"
          onClick={() => setMobileMenuOpen(true)}
          aria-label="Open menu"
          type="button"
        >
          <span></span>
          <span></span>
          <span></span>
        </button>
      )}

      <div className="nav-right">

        {authUser ? (

          <div className="user-profile" ref={profileRef}>

            <button
              className="profile-trigger"
              onClick={() => setMenuOpen((prev) => !prev)}
              type="button"
            >
              {authUser.avatarUrl ? (
                <img src={authUser.avatarUrl} alt={authUser.name} className="profile-avatar" />
              ) : (
                <div className="profile-fallback">{initials}</div>
              )}

              <div className="profile-meta">
                <span className="profile-name">{authUser.name}</span>
                <span className="profile-role">{authUser.role}</span>
              </div>

              <FaChevronDown className={`profile-arrow ${menuOpen ? 'open' : ''}`} />
            </button>

            {menuOpen && (
              <div className="profile-dropdown">
                <p className="dropdown-user-name">{authUser.name}</p>
                {authUser.email && <p className="dropdown-user-email">{authUser.email}</p>}
                <button
                  className="profile-link-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/profile");
                  }}
                  type="button"
                >
                  My Profile
                </button>
                <button
                  className="profile-link-btn"
                  onClick={() => {
                    setMenuOpen(false);
                    navigate("/my-rides");
                  }}
                  type="button"
                >
                  My Rides
                </button>
                {authUser.role === "vendor" && (
                  <button
                    className="profile-link-btn"
                    onClick={() => {
                      setMenuOpen(false);
                      navigate("/vendor");
                    }}
                    type="button"
                  >
                    Vendor Panel
                  </button>
                )}
                <button className="logout-btn" onClick={handleLogout} type="button">
                  Logout
                </button>
              </div>
            )}

          </div>

        ) : (

          <>
            <Link to="/login">
              <button className="btn-login">Login</button>
            </Link>

            <Link to="/register">
              <button className="btn-register">Register</button>
            </Link>
          </>

        )}

      </div>

      {/* Mobile Menu Drawer */}
      {authUser?.role !== "vendor" && (
        <>
          <div
            className={`nav-backdrop ${mobileMenuOpen ? 'open' : ''}`}
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className={`nav-mobile-menu ${mobileMenuOpen ? 'open' : ''}`}>
            <div className="mobile-menu-header">
              <img src={logo} alt="logo" className="mobile-menu-logo" />
              <button
                className="mobile-menu-close"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close menu"
                type="button"
              >
                ✕
              </button>
            </div>
            <div className="mobile-menu-links">
              <Link to="/" onClick={() => setMobileMenuOpen(false)}>Home</Link>
              <Link to="/about" onClick={() => setMobileMenuOpen(false)}>About us</Link>
              <Link to="/contact" onClick={() => setMobileMenuOpen(false)}>Contact</Link>

              {authUser && (
                <>
                  <hr className="mobile-menu-divider" />
                  <Link to="/profile" onClick={() => setMobileMenuOpen(false)}>My Profile</Link>
                  <Link to="/my-rides" onClick={() => setMobileMenuOpen(false)}>My Rides</Link>
                </>
              )}
            </div>

            {!authUser && (
              <div className="mobile-menu-auth">
                <Link to="/login" onClick={() => setMobileMenuOpen(false)}>
                  <button className="btn-login">Login</button>
                </Link>
                <Link to="/register" onClick={() => setMobileMenuOpen(false)}>
                  <button className="btn-register">Register</button>
                </Link>
              </div>
            )}
          </div>
        </>
      )}

    </nav>
  )
}

export default Nav