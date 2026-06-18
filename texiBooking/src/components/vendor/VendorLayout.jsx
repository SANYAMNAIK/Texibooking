import React, { useEffect, useRef, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { FiHome, FiFileText, FiTruck, FiWifi, FiBell, FiSettings, FiMap, FiClock, FiDollarSign, FiMenu, FiX, FiChevronLeft, FiChevronRight, FiChevronDown, FiMoon, FiSun, FiUser, FiLogOut } from "react-icons/fi";
import axios from "axios";
import "../../css/Vendor.css";
import { clearSession, safeParseAuthUser } from "../../utils/authStorage";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const VendorLayout = () => {
  const authUser = typeof window !== "undefined" ? safeParseAuthUser() : null;
  const initials = authUser?.name ? authUser.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase() : "VN";
  const navigate = useNavigate();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    if (typeof window === "undefined") return "light";
    const saved = localStorage.getItem("vendorTheme");
    return saved === "dark" ? "dark" : "light";
  });
  const profileMenuRef = useRef(null);

  const closeMobileMenu = () => setMobileMenuOpen(false);

  const toggleTheme = () => {
    setTheme((prev) => {
      const next = prev === "dark" ? "light" : "dark";
      localStorage.setItem("vendorTheme", next);
      return next;
    });
    setProfileMenuOpen(false);
  };

  useEffect(() => {
    const closeOnOutsideClick = (event) => {
      if (profileMenuRef.current && !profileMenuRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", closeOnOutsideClick);
    return () => document.removeEventListener("mousedown", closeOnOutsideClick);
  }, []);

  const handleLogout = async () => {
    const token = localStorage.getItem("token");
    if (token) {
      try {
        await axios.post(
          `${API_BASE_URL}/api/v1/vendor/logout`,
          {},
          { headers: { Authorization: `Bearer ${token}` } }
        );
      } catch {
        // Continue client-side logout even if the API call fails.
      }
    }

    clearSession();
    setProfileMenuOpen(false);
    navigate("/login?role=vendor");
  };

  return (
    <div className={`vendor-shell ${sidebarCollapsed ? "vendor-shell-collapsed" : ""} ${mobileMenuOpen ? "vendor-shell-mobile-open" : ""}`}>
      <aside className="vendor-sidebar">
        <button
          type="button"
          className="vendor-sidebar-close"
          onClick={closeMobileMenu}
          aria-label="Close menu"
        >
          <FiX />
        </button>

        <div className="vendor-brand">
          <span role="img" aria-label="taxi">🚕</span>
          Sam Cab
        </div>

        <div className="vendor-userchip">
          {authUser?.avatarUrl ? (
            <img src={authUser.avatarUrl} alt={authUser.name} className="vendor-avatar" />
          ) : (
            <div className="vendor-avatar">{initials}</div>
          )}
          <div className="vendor-user-meta">
            <span className="name">{authUser?.name || "Vendor"}</span>
            <span className="id" title={authUser?.email || "vendor"}>{authUser?.email || "vendor"}</span>
          </div>
        </div>

        <nav className="vendor-nav">
          <NavLink to="/vendor" end onClick={closeMobileMenu}>
            <span className="icon"><FiHome /></span> Dashboard
          </NavLink>
          <NavLink to="/vendor/vehicles" onClick={closeMobileMenu}>
            <span className="icon"><FiTruck /></span> Vehicles
          </NavLink>
          <NavLink to="/vendor/kyc" onClick={closeMobileMenu}>
            <span className="icon"><FiFileText /></span> KYC & Documents
          </NavLink>
          <NavLink to="/vendor/availability" onClick={closeMobileMenu}>
            <span className="icon"><FiWifi /></span> Availability
          </NavLink>
          <NavLink to="/vendor/requests" onClick={closeMobileMenu}>
            <span className="icon"><FiBell /></span> Live Requests
          </NavLink>
          <NavLink to="/vendor/active" onClick={closeMobileMenu}>
            <span className="icon"><FiMap /></span> Active Ride
          </NavLink>
          <NavLink to="/vendor/earnings" onClick={closeMobileMenu}>
            <span className="icon"><FiDollarSign /></span> Earnings
          </NavLink>
          <NavLink to="/vendor/history" onClick={closeMobileMenu}>
            <span className="icon"><FiClock /></span> Ride History
          </NavLink>
          <NavLink to="/vendor/notifications" onClick={closeMobileMenu}>
            <span className="icon"><FiBell /></span> Notifications
          </NavLink>
          <NavLink to="/vendor/settings" onClick={closeMobileMenu}>
            <span className="icon"><FiSettings /></span> Settings
          </NavLink>
        </nav>

        <button
          type="button"
          className="vendor-sidebar-collapse"
          onClick={() => setSidebarCollapsed((prev) => !prev)}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {sidebarCollapsed ? <FiChevronRight /> : <FiChevronLeft />}
        </button>
      </aside>

      {mobileMenuOpen && <button type="button" className="vendor-sidebar-overlay" onClick={closeMobileMenu} aria-label="Close menu overlay" />}

      <main className={`vendor-main vendor-theme vendor-theme-${theme}`}>
        <div className="vendor-topbar">
          <div className="vendor-topbar-left">
            <button type="button" className="vendor-topbar-icon" onClick={() => setMobileMenuOpen(true)} aria-label="Open menu">
              <FiMenu />
            </button>
            <button type="button" className="vendor-topbar-icon vendor-topbar-desktop-toggle" onClick={() => setSidebarCollapsed((prev) => !prev)} aria-label="Toggle sidebar">
              {sidebarCollapsed ? <FiChevronRight /> : <FiChevronLeft />}
            </button>
          </div>
          <div className="vendor-topbar-right">
            <span className="vendor-badge">{authUser?.role || "vendor"}</span>
            <button type="button" className="vendor-topbar-icon" aria-label="Notifications">
              <FiBell />
            </button>
            <div className="vendor-profile-menu" ref={profileMenuRef}>
              <button
                type="button"
                className="vendor-profile-trigger"
                onClick={() => setProfileMenuOpen((prev) => !prev)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
              >
                <div className="vendor-userchip vendor-userchip-compact">
                  <div className="vendor-avatar">{initials}</div>
                  <span className="vendor-topbar-name">{authUser?.name || "Vendor"}</span>
                </div>
                <FiChevronDown className={`vendor-profile-caret ${profileMenuOpen ? "open" : ""}`} />
              </button>

              {profileMenuOpen && (
                <div className="vendor-profile-dropdown" role="menu">
                  <button
                    type="button"
                    className="vendor-profile-link-btn"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      navigate("/profile");
                    }}
                  >
                    <span className="vendor-profile-item-icon"><FiUser /></span>
                    <span>My Profile</span>
                  </button>
                  <button
                    type="button"
                    className="vendor-profile-link-btn"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      navigate("/vendor/history");
                    }}
                  >
                    <span className="vendor-profile-item-icon"><FiClock /></span>
                    <span>My Rides</span>
                  </button>
                  <button
                    type="button"
                    className="vendor-profile-link-btn"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      navigate("/vendor");
                    }}
                  >
                    <span className="vendor-profile-item-icon"><FiHome /></span>
                    <span>Vendor Panel</span>
                  </button>
                  <button
                    type="button"
                    className="vendor-profile-link-btn vendor-profile-theme-btn"
                    onClick={toggleTheme}
                  >
                    <span className="vendor-profile-item-icon">{theme === "dark" ? <FiSun /> : <FiMoon />}</span>
                    <span>{theme === "dark" ? "Light theme" : "Dark theme"}</span>
                  </button>
                  <div className="vendor-profile-divider" />
                  <button type="button" className="vendor-profile-logout" onClick={handleLogout}>
                    <span className="vendor-profile-item-icon"><FiLogOut /></span>
                    <span>Logout</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="vendor-header">
          <div>
            <div className="vendor-title">Welcome back{authUser?.name ? `, ${authUser.name}` : ""}</div>
            <div className="vendor-header-subtitle">You are in the vendor workspace.</div>
          </div>
        </div>
        <Outlet />
      </main>
    </div>
  );
};

export default VendorLayout;
