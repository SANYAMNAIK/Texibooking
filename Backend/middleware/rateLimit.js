const store = new Map();

const keyForReq = (req) => {
  const forwarded = req.headers["x-forwarded-for"];
  const ip = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : req.ip || "unknown";
  const routeKey = req.originalUrl || req.url || "route";
  const normalizedEmail = String(req.body?.email || "").trim().toLowerCase();
  const isAuthRoute = routeKey.includes("/login") || routeKey.includes("/forgot-password") || routeKey.includes("/reset-password");

  if (isAuthRoute && normalizedEmail) {
    return `${ip}:${routeKey}:${normalizedEmail}`;
  }

  return `${ip}:${routeKey}`;
};

export const createRateLimit = ({ windowMs = 15 * 60 * 1000, max = 20, message = "Too many requests" } = {}) => {
  return (req, res, next) => {
    const key = keyForReq(req);
    const now = Date.now();
    const entry = store.get(key);

    if (!entry || entry.expiresAt <= now) {
      store.set(key, { count: 1, expiresAt: now + windowMs });
      return next();
    }

    if (entry.count >= max) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.expiresAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      return res.status(429).json({ message, retryAfterSec });
    }

    entry.count += 1;
    store.set(key, entry);
    return next();
  };
};
