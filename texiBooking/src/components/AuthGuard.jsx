import React from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";
import { clearSession, getLoginPathForRole, getValidSession } from "../utils/authStorage";

const SESSION_EXPIRED_MESSAGE = "Session expired, please log in again.";

const AuthGuard = ({ role = "", preferRole = "" }) => {
  const location = useLocation();
  const result = getValidSession({ requiredRole: role, preferredRole: preferRole });
  const targetRole = role || preferRole || result.role || "user";

  if (result.reason === "expired") {
    clearSession({ reason: SESSION_EXPIRED_MESSAGE });
    return <Navigate to={getLoginPathForRole(targetRole)} state={{ from: location, message: SESSION_EXPIRED_MESSAGE }} replace />;
  }

  if (!result.ok) {
    return <Navigate to={getLoginPathForRole(targetRole)} state={{ from: location }} replace />;
  }

  return <Outlet />;
};

export default AuthGuard;
