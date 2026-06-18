import React, { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { FiHome, FiUsers, FiTruck, FiMap, FiCreditCard, FiBell, FiSettings, FiMessageCircle, FiDollarSign, FiActivity, FiUser, FiUserX, FiShield, FiLogOut, FiMenu, FiX, FiChevronLeft, FiChevronRight } from "react-icons/fi";
import "../../css/Admin.css";
import { clearSession, safeParseAuthUser } from "../../utils/authStorage";

const navItems = [
  { to: "/admin", exact: true, label: "Dashboard", icon: <FiHome /> },
  { to: "/admin/users", label: "Users", icon: <FiUsers /> },
  { to: "/admin/blocked-users", label: "Blocked Users", icon: <FiUserX /> },
  { to: "/admin/drivers", label: "Drivers", icon: <FiTruck /> },
  { to: "/admin/blocked-drivers", label: "Blocked Drivers", icon: <FiUserX /> },
  { to: "/admin/kyc", label: "KYC Review", icon: <FiShield /> },
  { to: "/admin/rides", label: "Rides", icon: <FiMap /> },
  { to: "/admin/payments", label: "Payments", icon: <FiCreditCard /> },
  { to: "/admin/earnings", label: "Earnings", icon: <FiDollarSign /> },
  { to: "/admin/notifications", label: "Notifications", icon: <FiBell /> },
  { to: "/admin/reviews", label: "Reviews", icon: <FiActivity /> },
  { to: "/admin/settings", label: "Settings", icon: <FiSettings /> },
  { to: "/admin/support", label: "Support", icon: <FiMessageCircle /> },
  { to: "/admin/profile", label: "Profile", icon: <FiUser /> },
];

const AdminLayout = () => {
  const authUser = typeof window !== "undefined" ? safeParseAuthUser() : null;
  const initials = authUser?.name ? authUser.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase() : "AD";
  const navigate = useNavigate();
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth < 1440;
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const handleLogout = () => {
    clearSession();
    navigate("/admin/login");
  };

  const closeMobileMenu = () => setMobileMenuOpen(false);

  return (
    <div className={`admin-shell ${sidebarCollapsed ? "admin-shell-collapsed" : ""} ${mobileMenuOpen ? "admin-shell-mobile-open" : ""}`}>
      <aside className="admin-sidebar">
        <button type="button" className="admin-sidebar-close" onClick={closeMobileMenu} aria-label="Close menu">
          <FiX />
        </button>

        <div className="admin-brand">
          <span role="img" aria-label="taxi">🚕</span>
          Admin Panel
        </div>
        <div className="admin-userchip">
          <div className="admin-avatar">{initials}</div>
          <div>
            <p className="admin-user-name">{authUser?.name || "Admin"}</p>
            <p className="admin-user-role" title={authUser?.email || authUser?.role || "admin"}>{authUser?.email || authUser?.role || "admin"}</p>
          </div>
        </div>
        <nav className="admin-nav">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.exact} onClick={closeMobileMenu}>
              <span className="icon">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <button type="button" className="logout-btn" onClick={handleLogout}>
          <span className="icon"><FiLogOut /></span>
          Logout
        </button>

        <button
          type="button"
          className="admin-sidebar-collapse"
          onClick={() => setSidebarCollapsed((prev) => !prev)}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {sidebarCollapsed ? <FiChevronRight /> : <FiChevronLeft />}
        </button>
      </aside>

      {mobileMenuOpen && <button type="button" className="admin-sidebar-overlay" onClick={closeMobileMenu} aria-label="Close menu overlay" />}

      <main className="admin-main">
        <div className="admin-topbar">
          <div className="admin-topbar-left">
            <button type="button" className="admin-topbar-icon" onClick={() => setMobileMenuOpen(true)} aria-label="Open menu">
              <FiMenu />
            </button>
            <button type="button" className="admin-topbar-icon admin-topbar-desktop-toggle" onClick={() => setSidebarCollapsed((prev) => !prev)} aria-label="Toggle sidebar">
              {sidebarCollapsed ? <FiChevronRight /> : <FiChevronLeft />}
            </button>
          </div>
          <div className="admin-topbar-right">
            <span className="badge">{authUser?.role || "admin"}</span>
            <button type="button" className="admin-topbar-icon" aria-label="Notifications">
              <FiBell />
            </button>
            <div className="admin-userchip admin-userchip-compact">
              <div className="admin-avatar">{initials}</div>
              <div>
                <p className="admin-user-name">{authUser?.name || "Admin"}</p>
              </div>
            </div>
          </div>
        </div>
        <Outlet />
      </main>
    </div>
  );
};

export default AdminLayout;
