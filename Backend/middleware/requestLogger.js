import { metrics } from "../utils/metrics.js";
import { logger } from "../utils/logger.js";

const LOG_SAMPLE_RATE = Math.max(0, Math.min(1, Number(process.env.LOG_SAMPLE_RATE || "0.1")));

const shouldSkipPath = (path) => {
    const normalized = String(path || "");
    return normalized === "/health" || normalized === "/metrics";
};

const shouldLogRequest = (statusCode) => {
    if (statusCode >= 500) return true;
    if (process.env.NODE_ENV !== "production") return true;
    return Math.random() < LOG_SAMPLE_RATE;
};

const stripQuery = (url = "") => String(url).split("?")[0] || "/";

const normalizePathSegment = (segment = "") => {
    if (!segment) return segment;
    if (/^[0-9]+$/.test(segment)) return ":id";
    if (/^[a-f\d]{24}$/i.test(segment)) return ":id";
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(segment)) return ":id";
    if (/^(book|ride|pay|tx|leg|tkt|wtx)_[\w-]+$/i.test(segment)) return ":id";
    return segment;
};

const normalizePath = (rawPath = "/") => {
    const path = stripQuery(rawPath);
    return path
        .split("/")
        .map((segment) => normalizePathSegment(segment))
        .join("/") || "/";
};

const resolveRoutePath = (req) => {
    if (req.baseUrl && req.route?.path) {
        const routePath = typeof req.route.path === "string" ? req.route.path : req.originalUrl || req.url;
        return normalizePath(`${req.baseUrl}${routePath}`);
    }
    return normalizePath(req.originalUrl || req.url || "/");
};

export function requestLogger(req, res, next) {
    if (shouldSkipPath(req.originalUrl || req.url)) {
        return next();
    }

    const start = process.hrtime.bigint();
    res.on("finish", () => {
        const end = process.hrtime.bigint();
        const durationMs = Number(end - start) / 1_000_000;
        const path = resolveRoutePath(req);
        metrics.observeRequest({
            method: req.method,
            path,
            statusCode: res.statusCode,
            durationMs,
        });
        if (!shouldLogRequest(res.statusCode)) {
            return;
        }
        logger.info({
            msg: "request",
            method: req.method,
            path,
            status: res.statusCode,
            durationMs: durationMs.toFixed(2),
        });
    });
    next();
}
