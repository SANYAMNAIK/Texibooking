const ROLE_SESSION_KEYS = {
  user: { token: "token_user", authUser: "authUser_user" },
  vendor: { token: "token_vendor", authUser: "authUser_vendor" },
  admin: { token: "token_admin", authUser: "authUser_admin" },
};

const SESSION_NOTICE_KEY = "authSessionNotice";
const SESSION_EXPIRES_AT_KEY = "sessionExpiresAt";
const EXPIRY_SKEW_SECONDS = 10;
const VALID_ROLES = ["user", "vendor", "admin"];

const parseJsonSafely = (raw) => {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const normalizeRole = (role) => {
  const value = String(role || "").trim().toLowerCase();
  return VALID_ROLES.includes(value) ? value : "user";
};

const getRoleKeys = (role) => ROLE_SESSION_KEYS[normalizeRole(role)] || ROLE_SESSION_KEYS.user;

const sanitizeAuthUser = (authUser = {}, role = "user") => {
  const normalizedRole = normalizeRole(authUser.role || role);
  const firstName = String(authUser.firstName || "").trim();
  const lastName = String(authUser.lastName || "").trim();
  const fallbackName = [firstName, lastName].filter(Boolean).join(" ").trim();
  const name = String(authUser.name || fallbackName || authUser.email || "User").trim();

  return {
    id: authUser.id || authUser._id || authUser.sub || null,
    name,
    email: String(authUser.email || "").trim().toLowerCase(),
    mobile: String(authUser.mobile || ""),
    role: normalizedRole,
    avatarUrl: String(authUser.avatarUrl || ""),
  };
};

const getTokenExpiryMs = (token) => {
  const payload = decodeJwtPayload(token);
  if (!payload?.exp) return null;
  const expiresMs = Number(payload.exp) * 1000;
  return Number.isFinite(expiresMs) ? expiresMs : null;
};

export const persistSession = ({ role = "user", token = "", authUser = null } = {}) => {
  const normalizedRole = normalizeRole(role);
  const keys = getRoleKeys(normalizedRole);
  const safeAuthUser = sanitizeAuthUser(authUser || {}, normalizedRole);
  const expiresAt = getTokenExpiryMs(token);

  if (token) {
    localStorage.setItem(keys.token, token);
    localStorage.setItem("token", token);
  }

  if (authUser) {
    localStorage.setItem(keys.authUser, JSON.stringify(safeAuthUser));
    localStorage.setItem("authUser", JSON.stringify(safeAuthUser));
    localStorage.setItem("user", safeAuthUser.name || safeAuthUser.email || "User");
  }

  localStorage.setItem("role", normalizedRole);
  if (expiresAt) {
    localStorage.setItem(SESSION_EXPIRES_AT_KEY, String(expiresAt));
  } else {
    localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
  }
  sessionStorage.removeItem(SESSION_NOTICE_KEY);
};

export const activateRoleSession = (role) => {
  const normalizedRole = normalizeRole(role);
  const keys = getRoleKeys(normalizedRole);
  const roleToken = localStorage.getItem(keys.token);
  const roleAuthUserRaw = localStorage.getItem(keys.authUser);
  const roleAuthUser = parseJsonSafely(roleAuthUserRaw);

  if (!roleToken || !roleAuthUser) return null;

  const safeAuthUser = sanitizeAuthUser(roleAuthUser, normalizedRole);
  const expiresAt = getTokenExpiryMs(roleToken);

  localStorage.setItem("token", roleToken);
  localStorage.setItem("authUser", JSON.stringify(safeAuthUser));
  localStorage.setItem("user", safeAuthUser.name || safeAuthUser.email || "User");
  localStorage.setItem("role", normalizedRole);
  if (expiresAt) localStorage.setItem(SESSION_EXPIRES_AT_KEY, String(expiresAt));

  return { token: roleToken, authUser: safeAuthUser, role: normalizedRole, expiresAt };
};

export const activateStoredSession = () => {
  const genericToken = localStorage.getItem("token");
  const genericAuthUser = parseJsonSafely(localStorage.getItem("authUser"));
  if (genericToken && genericAuthUser) {
    const role = normalizeRole(genericAuthUser.role || localStorage.getItem("role"));
    return { token: genericToken, authUser: sanitizeAuthUser(genericAuthUser, role), role, expiresAt: getTokenExpiryMs(genericToken) };
  }

  const hintedRole = normalizeRole(localStorage.getItem("role"));
  const byHint = activateRoleSession(hintedRole);
  if (byHint) return byHint;

  const roles = ["user", "vendor", "admin"];
  for (const role of roles) {
    const activated = activateRoleSession(role);
    if (activated) return activated;
  }

  return null;
};

export const safeParseAuthUser = () => {
  const session = activateStoredSession();
  return session?.authUser || null;
};

const decodeJwtPayload = (token) => {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3) return null;
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const normalized = payload.padEnd(Math.ceil(payload.length / 4) * 4, "=");
    return JSON.parse(atob(normalized));
  } catch {
    return null;
  }
};

export const isTokenExpired = (token) => {
  if (!token) return true;
  const payload = decodeJwtPayload(token);
  if (!payload?.exp) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  return nowSec >= Number(payload.exp) - EXPIRY_SKEW_SECONDS;
};

export const getLoginPathForRole = (role = "user") => (normalizeRole(role) === "admin" ? "/admin/login" : `/login?role=${normalizeRole(role) === "vendor" ? "vendor" : "user"}`);

export const getDefaultPathForRole = (role = "user") => {
  const normalizedRole = normalizeRole(role);
  if (normalizedRole === "admin") return "/admin";
  if (normalizedRole === "vendor") return "/vendor";
  return "/";
};

export const consumeSessionNotice = () => {
  const notice = sessionStorage.getItem(SESSION_NOTICE_KEY) || "";
  if (notice) sessionStorage.removeItem(SESSION_NOTICE_KEY);
  return notice;
};

export const clearSession = ({ reason = "", preserveNotice = false } = {}) => {
  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("authUser");
  localStorage.removeItem("user");
  localStorage.removeItem(SESSION_EXPIRES_AT_KEY);

  Object.values(ROLE_SESSION_KEYS).forEach((keys) => {
    localStorage.removeItem(keys.token);
    localStorage.removeItem(keys.authUser);
  });

  if (reason) {
    sessionStorage.setItem(SESSION_NOTICE_KEY, reason);
  } else if (!preserveNotice) {
    sessionStorage.removeItem(SESSION_NOTICE_KEY);
  }
};

export const getValidSession = ({ requiredRole = "", preferredRole = "" } = {}) => {
  const roleToActivate = requiredRole || preferredRole || localStorage.getItem("role");
  const session = roleToActivate ? activateRoleSession(roleToActivate) || activateStoredSession() : activateStoredSession();

  if (!session?.token || !session?.authUser) {
    return { ok: false, reason: "missing", role: normalizeRole(requiredRole || preferredRole || "user") };
  }

  if (isTokenExpired(session.token)) {
    return { ok: false, reason: "expired", role: session.role };
  }

  if (requiredRole && session.role !== normalizeRole(requiredRole)) {
    return { ok: false, reason: "role", role: session.role, requiredRole: normalizeRole(requiredRole) };
  }

  return { ok: true, ...session };
};
