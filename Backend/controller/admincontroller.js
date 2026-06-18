import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import Admin from "../module/adminmodule.js";
import User from "../module/registermodule.js";
import vendor from "../module/vendormodule.js";
import AdminSettings from "../module/adminsettings.js";
import PricingConfig from "../module/pricingmodule.js";
import AdminAudit from "../module/adminauditmodule.js";
import { getDriverLocations, markRideAssigned, emitVendorEvent, emitUserEvent, setDriverOffline } from "../utils/socket.js";
import vehicle from "../module/vehiclemodule.js";
import vendorDocument from "../module/vendordocumentmodule.js";
import mongoose from "mongoose";

const createToken = (admin) => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured");
  }
  return jwt.sign({ sub: admin._id.toString(), role: "admin", adminRole: admin.role, email: admin.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
};

const COMMISSION_RATE = Number(process.env.ADMIN_COMMISSION_RATE || 0.2);
const ADMIN_CACHE_TTL_MS = Math.max(1000, Number(process.env.ADMIN_CACHE_TTL_MS || 15000));
const ADMIN_CACHE_STALE_MS = Math.max(5000, Number(process.env.ADMIN_CACHE_STALE_MS || 60000));
const ADMIN_QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.ADMIN_QUERY_TIMEOUT_MS || 4500));
const SEARCHING_HEAL_COOLDOWN_MS = Math.max(5000, Number(process.env.SEARCHING_HEAL_COOLDOWN_MS || 20000));
const SEARCHING_STALE_MS = Math.max(60000, Number(process.env.SEARCHING_STALE_MS || 5 * 60 * 1000));
const PRESTART_STALE_MS = Math.max(120000, Number(process.env.PRESTART_STALE_MS || 20 * 60 * 1000));
const adminCache = new Map();
const cacheRefreshLocks = new Map();
let lastSearchingHealAt = 0;

const healSearchingRides = async () => {
  const now = Date.now();
  if ((now - lastSearchingHealAt) < SEARCHING_HEAL_COOLDOWN_MS) return;
  lastSearchingHealAt = now;

  const docs = await User.find({ "rides.status": { $in: ["searching", "driver_assigned", "arriving", "confirmed", "en_route"] } })
    .select("_id rides")
    .limit(200)
    .lean()
    .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS);

  for (const doc of docs) {
    const rides = Array.isArray(doc?.rides) ? doc.rides : [];
    const searching = rides
      .filter((r) => String(r?.status || "").toLowerCase() === "searching")
      .sort((a, b) => new Date(b?.bookedAt || 0).getTime() - new Date(a?.bookedAt || 0).getTime());

    if (!searching.length) continue;

    const toClose = new Set();
    // Keep only the newest searching ride per user.
    searching.slice(1).forEach((r) => {
      if (r?.bookingId) toClose.add(String(r.bookingId));
    });

    // Also close stale searching ride even if it is the only one.
    const newest = searching[0];
    const newestBookedAtMs = new Date(newest?.bookedAt || 0).getTime();
    if (newest?.bookingId && Number.isFinite(newestBookedAtMs) && (now - newestBookedAtMs) > SEARCHING_STALE_MS) {
      toClose.add(String(newest.bookingId));
    }

    for (const bookingId of toClose) {
      await User.updateOne(
        { _id: doc._id, "rides.bookingId": bookingId, "rides.status": "searching" },
        { $set: { "rides.$.status": "no_driver" } }
      );
    }

    // Auto-close stale pre-start rides that never progressed to ongoing.
    const preStart = rides.filter((r) => {
      const status = String(r?.status || "").toLowerCase();
      if (!["driver_assigned", "arriving", "confirmed", "en_route"].includes(status)) return false;
      if (r?.pinVerifiedAt) return false;
      const bookedAtMs = new Date(r?.bookedAt || 0).getTime();
      if (!Number.isFinite(bookedAtMs)) return false;
      return (now - bookedAtMs) > PRESTART_STALE_MS;
    });

    for (const r of preStart) {
      const bookingId = String(r?.bookingId || "").trim();
      if (!bookingId) continue;
      await User.updateOne(
        { _id: doc._id, "rides.bookingId": bookingId, "rides.status": { $in: ["driver_assigned", "arriving", "confirmed", "en_route"] } },
        { $set: { "rides.$.status": "no_driver" } }
      );
    }
  }
};

const getCache = (key, { allowStale = false } = {}) => {
  const row = adminCache.get(key);
  if (!row) return null;
  const now = Date.now();
  if (row.expiresAt > now) {
    return row.value;
  }
  if (allowStale && row.staleUntil > now) {
    return row.value;
  }
  if (row.staleUntil <= now) {
    adminCache.delete(key);
  }
  return null;
};

const setCache = (key, value, ttlMs = ADMIN_CACHE_TTL_MS, staleMs = Math.max((Number(ttlMs) || ADMIN_CACHE_TTL_MS) * 4, ADMIN_CACHE_STALE_MS)) => {
  const safeTtl = Math.max(1000, Number(ttlMs) || ADMIN_CACHE_TTL_MS);
  const safeStale = Math.max(safeTtl, Number(staleMs) || ADMIN_CACHE_STALE_MS);
  const now = Date.now();
  adminCache.set(key, {
    value,
    expiresAt: now + safeTtl,
    staleUntil: now + safeStale,
  });
};

const refreshCacheInBackground = (key, refreshFn) => {
  if (cacheRefreshLocks.has(key)) return;
  const task = (async () => {
    try {
      await refreshFn();
    } catch (err) {
      console.error(`cache refresh failed for ${key}`, err?.message || err);
    } finally {
      cacheRefreshLocks.delete(key);
    }
  })();
  cacheRefreshLocks.set(key, task);
};

const getOrBuildCachedPayload = async ({ key, ttlMs = ADMIN_CACHE_TTL_MS, staleMs, build }) => {
  const cached = getCache(key);
  if (cached) return cached;

  const stale = getCache(key, { allowStale: true });
  if (stale) {
    refreshCacheInBackground(key, async () => {
      const fresh = await build();
      setCache(key, fresh, ttlMs, staleMs);
    });
    return stale;
  }

  const fresh = await build();
  setCache(key, fresh, ttlMs, staleMs);
  return fresh;
};

const clearCacheByPrefix = (...prefixes) => {
  const validPrefixes = prefixes.filter(Boolean);
  if (!validPrefixes.length) {
    adminCache.clear();
    return;
  }
  for (const key of adminCache.keys()) {
    if (validPrefixes.some((prefix) => key.startsWith(prefix))) {
      adminCache.delete(key);
    }
  }
};

const ensureAdmin = (req, res) => {
  if (!req.auth?.sub || req.auth.role !== "admin") {
    res.status(401).json({ message: "Unauthorized" });
    return false;
  }
  return true;
};

const writeAdminAudit = async (req, { action, targetType = "", targetId = "", note = "", meta = {} }) => {
  try {
    if (!req?.auth?.sub || !action) return;
    const forwarded = req.headers["x-forwarded-for"];
    const ip = typeof forwarded === "string" ? forwarded.split(",")[0].trim() : req.ip || "";
    await AdminAudit.create({
      adminId: req.auth.sub,
      action,
      targetType,
      targetId: String(targetId || ""),
      note,
      meta,
      ip,
    });
  } catch (err) {
    console.error("admin audit write failed", err?.message || err);
  }
};

const bucketHotspots = (points = []) => {
  const buckets = new Map();
  points.forEach((pt) => {
    if (!Number.isFinite(pt.lat) || !Number.isFinite(pt.lon)) return;
    const key = `${pt.lat.toFixed(2)}_${pt.lon.toFixed(2)}`;
    const entry = buckets.get(key) || { lat: Number(pt.lat.toFixed(2)), lon: Number(pt.lon.toFixed(2)), count: 0 };
    entry.count += 1;
    buckets.set(key, entry);
  });
  return Array.from(buckets.values()).sort((a, b) => b.count - a.count).slice(0, 30);
};

const computeEarningFromRide = (ride, commissionRate) => {
  const grossFare = Number(ride?.receipt?.total ?? ride?.fare ?? 0) || 0;
  const commission = Math.max(0, Number((grossFare * commissionRate).toFixed(2)));
  const incentive = Number(ride?.driverIncentive || 0) || 0;
  const tip = Number(ride?.driverTip || 0) || 0;
  const netEarning = Math.max(0, Number((grossFare - commission + incentive + tip).toFixed(2)));
  return { grossFare, commission, incentive, tip, netEarning };
};

const findRideForBooking = async (bookingId) => {
  if (!bookingId) return null;
  const user = await User.findOne({ "rides.bookingId": bookingId });
  if (!user) return null;
  const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
  if (rideIndex === -1) return null;
  return { user, rideIndex };
};

export const adminLogin = async (req, res) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail || !password) {
      return res.status(400).json({ message: "Email and password are required" });
    }
    const admin = await Admin.findOne({ email: normalizedEmail, isActive: true }).select("+password");
    if (!admin) {
      return res.status(401).json({ message: "Invalid credentials" });
    }
    const match = await bcrypt.compare(password, admin.password);
    if (!match) {
      return res.status(401).json({ message: "Invalid credentials" });
    }
    const token = createToken(admin);
    const safeAdmin = admin.toObject();
    delete safeAdmin.password;
    return res.json({ message: "Login successful", admin: safeAdmin, token });
  } catch (err) {
    console.error("adminLogin error", err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const adminMe = async (req, res) => {
  try {
    if (!req.auth?.sub || req.auth.role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }
    const admin = await Admin.findById(req.auth.sub).select("-password");
    if (!admin) return res.status(404).json({ message: "Admin not found" });
    return res.json({ admin });
  } catch (err) {
    return res.status(500).json({ message: "Server error" });
  }
};

export const updateAdminProfile = async (req, res) => {
  try {
    if (!req.auth?.sub || req.auth.role !== "admin") {
      return res.status(401).json({ message: "Unauthorized" });
    }

    const { firstName, lastName, avatarUrl, currentPassword, newPassword } = req.body;

    const admin = await Admin.findById(req.auth.sub).select("+password");
    if (!admin) return res.status(404).json({ message: "Admin not found" });

    if (newPassword) {
      if (!currentPassword) {
        return res.status(400).json({ message: "Current password required to set a new password" });
      }
      const matches = await bcrypt.compare(currentPassword, admin.password || "");
      if (!matches) {
        return res.status(401).json({ message: "Current password is incorrect" });
      }
      admin.password = await bcrypt.hash(newPassword, 10);
    }

    if (firstName) admin.firstName = firstName;
    if (lastName !== undefined) admin.lastName = lastName;
    if (avatarUrl !== undefined) admin.avatarUrl = avatarUrl;

    await admin.save();

    const safe = admin.toObject();
    delete safe.password;
    return res.json({ message: "Profile updated", admin: safe });
  } catch (err) {
    console.error("updateAdminProfile error", err);
    return res.status(500).json({ message: "Unable to update profile" });
  }
};

const dateFloor = (daysBack = 0) => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysBack);
  return d;
};

const parseRange = (range) => {
  const end = new Date();
  end.setHours(23, 59, 59, 999);

  if (!range) return { label: "7d", start: dateFloor(7), end };
  const key = String(range).toLowerCase();

  if (["today", "day", "1d"].includes(key)) return { label: "today", start: dateFloor(0), end };
  if (["week", "7d"].includes(key)) return { label: "7d", start: dateFloor(7), end };
  if (["month", "30d"].includes(key)) return { label: "30d", start: dateFloor(30), end };

  return { label: "7d", start: dateFloor(7), end };
};

export const dashboardSummary = async (req, res) => {
  try {
    const { range } = req.query;
    const { start, end, label } = parseRange(range);
    const cacheKey = `admin:dashboardSummary:${label}`;
    const activeStatuses = ["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"];

    const buildPayload = async () => {
      const [totalUsers, totalDrivers, onlineDrivers, kycAgg] = await Promise.all([
        User.countDocuments().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
        vendor.countDocuments().maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
        vendor.countDocuments({ isOnline: true }).maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
        vendor.aggregate([
          { $group: { _id: "$kycStatus", count: { $sum: 1 } } },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS }),
      ]);

      const [overallAgg, periodAgg, perDayAgg] = await Promise.all([
        User.aggregate([
          { $unwind: "$rides" },
          {
            $group: {
              _id: null,
              active: { $sum: { $cond: [{ $in: ["$rides.status", activeStatuses] }, 1, 0] } },
              completed: { $sum: { $cond: [{ $eq: ["$rides.status", "completed"] }, 1, 0] } },
              totalFare: { $sum: { $ifNull: ["$rides.receipt.total", "$rides.fare"] } },
              todayFare: {
                $sum: {
                  $cond: [
                    { $gte: ["$rides.bookedAt", dateFloor(0)] },
                    { $ifNull: ["$rides.receipt.total", "$rides.fare"] },
                    0,
                  ],
                },
              },
              weekFare: {
                $sum: {
                  $cond: [
                    { $gte: ["$rides.bookedAt", dateFloor(7)] },
                    { $ifNull: ["$rides.receipt.total", "$rides.fare"] },
                    0,
                  ],
                },
              },
              monthFare: {
                $sum: {
                  $cond: [
                    { $gte: ["$rides.bookedAt", dateFloor(30)] },
                    { $ifNull: ["$rides.receipt.total", "$rides.fare"] },
                    0,
                  ],
                },
              },
            },
          },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS }),
        User.aggregate([
          { $unwind: "$rides" },
          { $match: { "rides.bookedAt": { $gte: start, $lte: end } } },
          {
            $group: {
              _id: null,
              active: { $sum: { $cond: [{ $in: ["$rides.status", activeStatuses] }, 1, 0] } },
              completed: { $sum: { $cond: [{ $eq: ["$rides.status", "completed"] }, 1, 0] } },
              earnings: { $sum: { $ifNull: ["$rides.receipt.total", "$rides.fare"] } },
            },
          },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS }),
        User.aggregate([
          { $unwind: "$rides" },
          { $match: { "rides.bookedAt": { $gte: start, $lte: end } } },
          {
            $group: {
              _id: { $dateToString: { format: "%Y-%m-%d", date: "$rides.bookedAt" } },
              rides: { $sum: 1 },
              completed: { $sum: { $cond: [{ $eq: ["$rides.status", "completed"] }, 1, 0] } },
              earnings: { $sum: { $ifNull: ["$rides.receipt.total", "$rides.fare"] } },
            },
          },
          { $sort: { _id: 1 } },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS }),
      ]);

      const rideStats = overallAgg[0] || { active: 0, completed: 0, totalFare: 0, todayFare: 0, weekFare: 0, monthFare: 0 };
      const periodStats = periodAgg[0] || { active: 0, completed: 0, earnings: 0 };
      const perDay = perDayAgg.map((d) => ({ date: d._id, rides: d.rides, completed: d.completed, earnings: d.earnings }));
      const activeDrivers = getDriverLocations();

      return {
        totals: {
          totalUsers,
          totalDrivers,
          driversOnline: onlineDrivers,
          activeRides: rideStats.active,
          completedRides: rideStats.completed,
        },
        drivers: {
          kyc: kycAgg.reduce((acc, item) => {
            acc[item._id || "unknown"] = item.count;
            return acc;
          }, {}),
          online: onlineDrivers,
        },
        earnings: {
          today: rideStats.todayFare,
          week: rideStats.weekFare,
          month: rideStats.monthFare,
          lifetime: rideStats.totalFare,
          commissionRate: COMMISSION_RATE,
          commission: rideStats.totalFare * COMMISSION_RATE,
          payout: rideStats.totalFare * (1 - COMMISSION_RATE),
        },
        period: {
          range: label,
          start,
          end,
          active: periodStats.active,
          completed: periodStats.completed,
          earnings: periodStats.earnings,
          commission: periodStats.earnings * COMMISSION_RATE,
          payout: periodStats.earnings * (1 - COMMISSION_RATE),
        },
        charts: {
          ridesPerDay: perDay,
          revenuePerDay: perDay,
        },
        activeDrivers,
      };
    };

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: Math.max(30000, ADMIN_CACHE_TTL_MS),
      staleMs: Math.max(180000, ADMIN_CACHE_STALE_MS),
      build: buildPayload,
    });
    return res.json(payload);
  } catch (err) {
    console.error("dashboardSummary error", err);
    return res.status(500).json({ message: "Unable to fetch summary" });
  }
};

export const listUsers = async (req, res) => {
  try {
    const { q = "", limit = 20, skip = 0 } = req.query;
    const regex = q ? new RegExp(String(q), "i") : null;
    const filter = regex ? { $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { mobile: regex }] } : {};
    const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
    const parsedSkip = Math.max(0, Number(skip) || 0);
    const cacheKey = `admin:listUsers:${String(q).trim().toLowerCase()}:${parsedLimit}:${parsedSkip}`;

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 30000,
      staleMs: 120000,
      build: async () => {
        const users = await User.aggregate([
          { $match: filter },
          { $sort: { createdAt: -1 } },
          { $skip: parsedSkip },
          { $limit: parsedLimit },
          {
            $project: {
              firstName: 1,
              lastName: 1,
              email: 1,
              mobile: 1,
              status: 1,
              kycStatus: 1,
              ridesCount: { $size: { $ifNull: ["$rides", []] } },
            },
          },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
        return {
          users: users.map((u) => ({
            ...u,
            id: String(u?._id || ""),
          })),
          limit: parsedLimit,
          skip: parsedSkip,
        };
      },
    });

    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ message: "Unable to fetch users" });
  }
};

export const listDrivers = async (req, res) => {
  try {
    const { q = "", limit = 100, skip = 0 } = req.query;
    const regex = q ? new RegExp(String(q), "i") : null;
    const filter = regex ? { $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { mobile: regex }] } : {};
    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 100));
    const parsedSkip = Math.max(0, Number(skip) || 0);
    const cacheKey = `admin:listDrivers:${String(q).trim().toLowerCase()}:${parsedLimit}:${parsedSkip}`;
    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 30000,
      staleMs: 120000,
      build: async () => {
        const drivers = await vendor
          .find(filter, "firstName lastName email mobile kycStatus status isOnline activeVehicleId")
          .sort({ updatedAt: -1, createdAt: -1 })
          .skip(parsedSkip)
          .limit(parsedLimit)
          .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
          .lean();
        return {
          drivers: drivers.map((d) => ({
            ...d,
            id: String(d?._id || ""),
          })),
          limit: parsedLimit,
          skip: parsedSkip,
        };
      },
    });
    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ message: "Unable to fetch drivers" });
  }
};

export const listBlockedDrivers = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;

    const { q = "", limit = 50, skip = 0 } = req.query;
    const regex = q ? new RegExp(String(q), "i") : null;
    const baseFilter = { status: "blocked" };
    const filter = regex
      ? {
          ...baseFilter,
          $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { mobile: regex }],
        }
      : baseFilter;

    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const parsedSkip = Math.max(0, Number(skip) || 0);
    const cacheKey = `admin:listBlockedDrivers:${String(q).trim().toLowerCase()}:${parsedLimit}:${parsedSkip}`;

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 30000,
      staleMs: 120000,
      build: async () => {
        const [drivers, total] = await Promise.all([
          vendor
            .find(filter)
            .select("firstName lastName email mobile kycStatus status isOnline activeVehicleId")
            .sort({ updatedAt: -1, createdAt: -1 })
            .skip(parsedSkip)
            .limit(parsedLimit)
            .lean()
            .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
          vendor.countDocuments(filter).maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
        ]);

        return {
          drivers: drivers.map((d) => ({
            ...d,
            id: String(d?._id || ""),
          })),
          total,
          limit: parsedLimit,
          skip: parsedSkip,
        };
      },
    });

    return res.json(payload);
  } catch (err) {
    console.error("listBlockedDrivers error", err);
    return res.status(500).json({ message: "Unable to fetch blocked drivers" });
  }
};

export const listLiveRides = async (_req, res) => {
  try {
    await healSearchingRides();
    const activeStatuses = ["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"];
    const cacheKey = "admin:listLiveRides";

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 15000,
      staleMs: 60000,
      build: async () => {
        const rows = await User.aggregate([
          { $match: { "rides.status": { $in: activeStatuses } } },
          { $unwind: "$rides" },
          { $match: { "rides.status": { $in: activeStatuses } } },
          { $sort: { "rides.bookedAt": -1 } },
          { $limit: 200 },
          {
            $project: {
              user: {
                id: { $toString: "$_id" },
                name: {
                  $trim: {
                    input: {
                      $concat: [
                        { $ifNull: ["$firstName", ""] },
                        " ",
                        { $ifNull: ["$lastName", ""] },
                      ],
                    },
                  },
                },
                email: "$email",
                mobile: "$mobile",
              },
              ride: "$rides",
            },
          },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });

        const driverLocations = getDriverLocations();
        const hotspotPoints = [
          ...driverLocations,
          ...rows.map((row) => ({ lat: row.ride.fromLat, lon: row.ride.fromLon })),
          ...rows.map((row) => ({ lat: row.ride.toLat, lon: row.ride.toLon })),
        ];
        const hotspots = bucketHotspots(hotspotPoints);
        return { rides: rows, driverLocations, hotspots };
      },
    });

    return res.json(payload);
  } catch (err) {
    console.error("listLiveRides error", err);
    return res.status(500).json({ message: "Unable to fetch live rides" });
  }
};

export const adminCancelRide = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { bookingId } = req.params;
    const { reason } = req.body || {};
    const match = await findRideForBooking(bookingId);
    if (!match) return res.status(404).json({ message: "Ride not found" });
    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];

    if (["completed", "cancelled"].includes(ride.status)) {
      return res.status(400).json({ message: "Ride already closed" });
    }

    ride.status = "cancelled";
    ride.cancellationReason = reason || "Admin cancelled";
    ride.cancellationFee = 0;
    ride.cancelledAt = new Date();
    user.rides[rideIndex] = ride;
    await user.save();

    publishRideEvent(user._id, { type: "ride_cancelled", bookingId, ride });
    emitUserEvent(user._id, "ride_cancelled", { bookingId, ride });
    if (ride?.driver?.vendorId) {
      emitVendorEvent(ride.driver.vendorId, "ride_cancelled", { bookingId, ride });
    }
    await writeAdminAudit(req, {
      action: "ride_cancelled",
      targetType: "ride",
      targetId: bookingId,
      note: String(reason || "Admin cancelled"),
      meta: { userId: String(user._id), driverVendorId: String(ride?.driver?.vendorId || "") },
    });
    clearCacheByPrefix("admin:dashboardSummary", "admin:listLiveRides", "admin:listRides", "admin:listPayments");
    return res.json({ message: "Ride cancelled", ride });
  } catch (err) {
    console.error("adminCancelRide error", err);
    return res.status(500).json({ message: "Unable to cancel ride" });
  }
};

export const adminForceCompleteRide = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { bookingId } = req.params;
    const match = await findRideForBooking(bookingId);
    if (!match) return res.status(404).json({ message: "Ride not found" });
    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];

    if (ride.status === "completed") {
      return res.status(400).json({ message: "Ride already completed" });
    }

    ride.status = "completed";
    ride.completedAt = new Date();
    ride.paymentStatus = "paid";
    ride.receipt = ride.receipt || {};
    ride.receipt.paidAt = ride.receipt.paidAt || new Date();
    user.rides[rideIndex] = ride;
    await user.save();

    const settings = await AdminSettings.findOne();
    const commissionRate = settings?.commissionRate ?? COMMISSION_RATE;

    if (ride?.driver?.vendorId) {
      const vendorDoc = await vendor.findById(ride.driver.vendorId);
      if (vendorDoc) {
        const earning = computeEarningFromRide(ride, commissionRate);
        vendorDoc.earningsLedger = vendorDoc.earningsLedger || [];
        vendorDoc.earningsLedger.unshift({
          id: `leg_${Date.now()}`,
          bookingId,
          grossFare: earning.grossFare,
          commission: earning.commission,
          incentive: earning.incentive,
          tip: earning.tip,
          netEarning: earning.netEarning,
          note: "Admin forced completion",
          createdAt: new Date(),
        });
        vendorDoc.earningsLedger = vendorDoc.earningsLedger.slice(0, 200);
        vendorDoc.payoutBalance = Number(vendorDoc.payoutBalance || 0) + earning.netEarning;
        vendorDoc.walletBalance = Number(vendorDoc.walletBalance || 0) + earning.netEarning;
        vendorDoc.walletTransactions = vendorDoc.walletTransactions || [];
        vendorDoc.walletTransactions.unshift({
          id: `wtx_${Date.now()}`,
          type: "credit",
          amount: earning.netEarning,
          note: `Admin credit ${bookingId}`,
          createdAt: new Date(),
          balanceAfter: vendorDoc.walletBalance,
          ref: bookingId,
        });
        vendorDoc.walletTransactions = vendorDoc.walletTransactions.slice(0, 200);
        await vendorDoc.save();
      }
    }

    publishRideEvent(user._id, { type: "ride_status", bookingId, status: "completed", ride, note: "Admin force completed" });
    emitUserEvent(user._id, "ride_completed", { bookingId, ride });
    if (ride?.driver?.vendorId) emitVendorEvent(ride.driver.vendorId, "ride_completed", { bookingId, ride });

    await writeAdminAudit(req, {
      action: "ride_force_completed",
      targetType: "ride",
      targetId: bookingId,
      note: "Admin force completed",
      meta: { userId: String(user._id), driverVendorId: String(ride?.driver?.vendorId || "") },
    });

    clearCacheByPrefix("admin:dashboardSummary", "admin:listLiveRides", "admin:listRides", "admin:listPayments", "admin:listDrivers");

    return res.json({ message: "Ride marked completed", ride });
  } catch (err) {
    console.error("adminForceCompleteRide error", err);
    return res.status(500).json({ message: "Unable to force complete ride" });
  }
};

export const setUserStatus = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { userId } = req.params;
    const { status } = req.body || {};
    if (!userId || !status || !["active", "suspended", "blocked"].includes(status)) {
      return res.status(400).json({ message: "Valid status is required" });
    }
    const updated = await User.findByIdAndUpdate(userId, { status }, { new: true });
    if (!updated) return res.status(404).json({ message: "User not found" });
    await writeAdminAudit(req, {
      action: "user_status_updated",
      targetType: "user",
      targetId: userId,
      note: `Status set to ${status}`,
    });
    clearCacheByPrefix("admin:listUsers", "admin:listBlockedUsers", "admin:dashboardSummary");
    return res.json({ message: "User status updated", status: updated.status });
  } catch (err) {
    console.error("setUserStatus error", err);
    return res.status(500).json({ message: "Unable to update user status" });
  }
};

export const listBlockedUsers = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;

    const { q = "", limit = 50, skip = 0 } = req.query;
    const regex = q ? new RegExp(String(q), "i") : null;
    const baseFilter = { status: "blocked" };
    const filter = regex
      ? {
          ...baseFilter,
          $or: [{ firstName: regex }, { lastName: regex }, { email: regex }, { mobile: regex }],
        }
      : baseFilter;

    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const parsedSkip = Math.max(0, Number(skip) || 0);
    const cacheKey = `admin:listBlockedUsers:${String(q).trim().toLowerCase()}:${parsedLimit}:${parsedSkip}`;

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 30000,
      staleMs: 120000,
      build: async () => {
        const [users, total] = await Promise.all([
          User.find(filter)
            .select("firstName lastName email mobile status kycStatus rides")
            .sort({ updatedAt: -1, createdAt: -1 })
            .skip(parsedSkip)
            .limit(parsedLimit)
            .lean()
            .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
          User.countDocuments(filter).maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
        ]);

        return {
          users: users.map((u) => ({
            ...u,
            id: String(u?._id || ""),
            ridesCount: Array.isArray(u.rides) ? u.rides.length : 0,
          })),
          total,
          limit: parsedLimit,
          skip: parsedSkip,
        };
      },
    });

    return res.json(payload);
  } catch (err) {
    console.error("listBlockedUsers error", err);
    return res.status(500).json({ message: "Unable to fetch blocked users" });
  }
};

export const deleteUserByAdmin = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;

    const { userId } = req.params;
    if (!userId) {
      return res.status(400).json({ message: "userId is required" });
    }

    if (!mongoose.isValidObjectId(String(userId))) {
      return res.status(400).json({ message: "Invalid userId" });
    }

    const existing = await User.findById(userId).select("firstName lastName email mobile").lean();
    if (!existing) {
      return res.status(404).json({ message: "User not found" });
    }

    await User.findByIdAndDelete(userId);

    const normalizedEmail = String(existing.email || "").trim().toLowerCase();
    const normalizedMobile = String(existing.mobile || "").trim();
    const vendorMatchClauses = [];
    if (normalizedEmail) vendorMatchClauses.push({ email: normalizedEmail });
    if (normalizedMobile) vendorMatchClauses.push({ mobile: normalizedMobile });

    let deletedDriverCount = 0;
    if (vendorMatchClauses.length) {
      const matchedVendors = await vendor.find({ $or: vendorMatchClauses }).select("_id").lean();
      const vendorIds = matchedVendors.map((item) => String(item?._id || "")).filter(Boolean);

      if (vendorIds.length) {
        vendorIds.forEach((id) => setDriverOffline(id));
        await Promise.all([
          vendorDocument.deleteMany({ vendorId: { $in: vendorIds } }),
          vehicle.deleteMany({ vendorId: { $in: vendorIds } }),
          vendor.deleteMany({ _id: { $in: vendorIds } }),
        ]);
        deletedDriverCount = vendorIds.length;
      }
    }

    await writeAdminAudit(req, {
      action: "user_deleted",
      targetType: "user",
      targetId: userId,
      note: `Deleted user ${existing.email || userId}${deletedDriverCount ? ` and ${deletedDriverCount} linked driver(s)` : ""}`,
    });

    clearCacheByPrefix("admin:listUsers", "admin:listBlockedUsers", "admin:listDrivers", "admin:dashboardSummary", "admin:listRides", "admin:listPayments", "admin:listLiveRides");
    return res.json({
      message: deletedDriverCount ? "User and linked driver removed" : "User deleted",
      deletedDriverCount,
    });
  } catch (err) {
    console.error("deleteUserByAdmin error", err);
    return res.status(500).json({
      message: err?.message ? `Unable to delete user: ${err.message}` : "Unable to delete user",
    });
  }
};

export const setDriverStatus = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { driverId } = req.params;
    const { status } = req.body || {};
    if (!driverId || !status || !["active", "suspended", "blocked"].includes(status)) {
      return res.status(400).json({ message: "Valid status is required" });
    }
    const updated = await vendor.findByIdAndUpdate(driverId, { status, isOnline: false }, { new: true });
    if (!updated) return res.status(404).json({ message: "Driver not found" });
    setDriverOffline(driverId);
    await writeAdminAudit(req, {
      action: "driver_status_updated",
      targetType: "vendor",
      targetId: driverId,
      note: `Status set to ${status}`,
    });
    clearCacheByPrefix("admin:listDrivers", "admin:listLiveRides", "admin:dashboardSummary");
    return res.json({ message: "Driver status updated", status: updated.status });
  } catch (err) {
    console.error("setDriverStatus error", err);
    return res.status(500).json({ message: "Unable to update driver status" });
  }
};

export const deleteDriverByAdmin = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;

    const { driverId } = req.params;
    if (!driverId) {
      return res.status(400).json({ message: "driverId is required" });
    }

    if (!mongoose.isValidObjectId(String(driverId))) {
      return res.status(400).json({ message: "Invalid driverId" });
    }

    const existing = await vendor.findById(driverId).select("firstName lastName email").lean();
    if (!existing) {
      return res.status(404).json({ message: "Driver not found" });
    }

    setDriverOffline(String(driverId));
    await Promise.all([
      vendorDocument.deleteMany({ vendorId: driverId }),
      vehicle.deleteMany({ vendorId: driverId }),
      vendor.findByIdAndDelete(driverId),
    ]);

    await writeAdminAudit(req, {
      action: "driver_deleted",
      targetType: "vendor",
      targetId: driverId,
      note: `Deleted driver ${existing.email || driverId}`,
    });

    clearCacheByPrefix("admin:listDrivers", "admin:listBlockedDrivers", "admin:listLiveRides", "admin:dashboardSummary");
    return res.json({ message: "Driver deleted" });
  } catch (err) {
    console.error("deleteDriverByAdmin error", err);
    return res.status(500).json({
      message: err?.message ? `Unable to delete driver: ${err.message}` : "Unable to delete driver",
    });
  }
};

export const getSurgeSettings = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const settings = await AdminSettings.findOne();
    return res.json({
      surgeMultiplier: settings?.surgeMultiplier ?? 1,
      fareMultiplier: settings?.fareMultiplier ?? 1,
      incentiveRidesTarget: settings?.incentiveRidesTarget ?? 10,
      incentiveBonusAmount: settings?.incentiveBonusAmount ?? 500,
      peakHourBonusAmount: settings?.peakHourBonusAmount ?? 50,
      peakHourWindows: settings?.peakHourWindows || [],
    });
  } catch (err) {
    console.error("getSurgeSettings error", err);
    return res.status(500).json({ message: "Unable to fetch settings" });
  }
};

export const updateSurgeSettings = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const payload = {};
    const allowed = ["surgeMultiplier", "fareMultiplier", "incentiveRidesTarget", "incentiveBonusAmount", "peakHourBonusAmount", "peakHourWindows"];
    allowed.forEach((field) => {
      if (req.body[field] !== undefined) payload[field] = req.body[field];
    });
    payload.updatedAt = new Date();
    const settings = await AdminSettings.findOneAndUpdate({}, payload, { new: true, upsert: true });
    await writeAdminAudit(req, {
      action: "surge_settings_updated",
      targetType: "admin_settings",
      targetId: String(settings?._id || ""),
      note: "Surge and incentives updated",
      meta: payload,
    });
    clearCacheByPrefix("admin:dashboardSummary", "admin:listRides", "admin:listPayments");
    return res.json({ message: "Settings updated", settings });
  } catch (err) {
    console.error("updateSurgeSettings error", err);
    return res.status(500).json({ message: "Unable to save settings" });
  }
};

export const adminReassignRide = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { bookingId } = req.params;
    const { vendorId, vehicleId } = req.body || {};
    const match = await findRideForBooking(bookingId);
    if (!match) return res.status(404).json({ message: "Ride not found" });
    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];

    const vendorUser = await vendor.findById(vendorId);
    if (!vendorUser) return res.status(404).json({ message: "Vendor not found" });

    let chosenVehicle = null;
    if (vehicleId) {
      chosenVehicle = await vehicle.findOne({ _id: vehicleId, vendorId, isActive: true });
    }
    if (!chosenVehicle && vendorUser.activeVehicleId) {
      chosenVehicle = await vehicle.findOne({ _id: vendorUser.activeVehicleId, vendorId, isActive: true });
    }

    ride.status = "driver_assigned";
    ride.driver = {
      name: `${vendorUser.firstName} ${vendorUser.lastName}`.trim(),
      phone: vendorUser.mobile || "",
      vehicle: chosenVehicle?.model || ride.driver?.vehicle || "",
      plate: chosenVehicle?.numberPlate || ride.driver?.plate || "",
      photoUrl: vendorUser.avatarUrl || "",
      rating: vendorUser.rating || null,
      vendorId: String(vendorId),
      verified: true,
      verifiedAt: new Date(),
    };

    user.rides[rideIndex] = ride;
    await user.save();

    markRideAssigned(bookingId, vendorId);
    publishRideEvent(user._id, { type: "ride_status", bookingId, status: "driver_assigned", ride, note: "Admin reassigned" });
    emitUserEvent(user._id, "driver_assigned", { bookingId, ride });
    emitVendorEvent(vendorId, "driver_assigned", { bookingId, ride });
    await writeAdminAudit(req, {
      action: "ride_reassigned",
      targetType: "ride",
      targetId: bookingId,
      note: "Ride reassigned by admin",
      meta: { userId: String(user._id), vendorId: String(vendorId), vehicleId: String(vehicleId || "") },
    });
    clearCacheByPrefix("admin:dashboardSummary", "admin:listLiveRides", "admin:listRides", "admin:listDrivers");
    return res.json({ message: "Ride reassigned", ride });
  } catch (err) {
    console.error("adminReassignRide error", err);
    return res.status(500).json({ message: "Unable to reassign ride" });
  }
};

export const getPricingConfigs = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const configs = await PricingConfig.find().sort({ city: 1, vehicleType: 1, updatedAt: -1 }).lean();
    return res.json({ configs });
  } catch (err) {
    console.error("getPricingConfigs error", err);
    return res.status(500).json({ message: "Unable to fetch pricing" });
  }
};

export const upsertPricingConfig = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { id } = req.params;
    const payload = {
      city: (req.body.city || "global").toLowerCase(),
      vehicleType: (req.body.vehicleType || "car").toLowerCase(),
      base: Number(req.body.base) || 0,
      perKm: Number(req.body.perKm) || 0,
      perMin: Number(req.body.perMin) || 0,
      surgeFloor: Number(req.body.surgeFloor) || 1,
      surgeCap: Number(req.body.surgeCap) || 3,
      active: req.body.active !== undefined ? Boolean(req.body.active) : true,
      label: req.body.label || "",
    };

    const doc = id
      ? await PricingConfig.findByIdAndUpdate(id, payload, { new: true, upsert: true })
      : await PricingConfig.create(payload);

    await writeAdminAudit(req, {
      action: id ? "pricing_updated" : "pricing_created",
      targetType: "pricing",
      targetId: String(doc?._id || id || ""),
      note: `${payload.city}/${payload.vehicleType}`,
      meta: payload,
    });
    clearCacheByPrefix("admin:dashboardSummary");

    return res.json({ message: "Pricing saved", pricing: doc });
  } catch (err) {
    console.error("upsertPricingConfig error", err);
    return res.status(500).json({ message: "Unable to save pricing" });
  }
};

export const deletePricingConfig = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { id } = req.params;
    if (!id) return res.status(400).json({ message: "id is required" });
    await PricingConfig.findByIdAndDelete(id);
    await writeAdminAudit(req, {
      action: "pricing_deleted",
      targetType: "pricing",
      targetId: id,
      note: "Pricing config deleted",
    });
    clearCacheByPrefix("admin:dashboardSummary");
    return res.json({ message: "Pricing deleted" });
  } catch (err) {
    console.error("deletePricingConfig error", err);
    return res.status(500).json({ message: "Unable to delete pricing" });
  }
};

export const getCommissionSettings = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const settings = await AdminSettings.findOne();
    return res.json({ commissionRate: settings?.commissionRate ?? COMMISSION_RATE });
  } catch (err) {
    console.error("getCommissionSettings error", err);
    return res.status(500).json({ message: "Unable to fetch commission" });
  }
};

export const setCommissionSettings = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const rate = Number(req.body.commissionRate);
    if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
      return res.status(400).json({ message: "commissionRate must be between 0 and 1" });
    }
    const settings = await AdminSettings.findOneAndUpdate({}, { commissionRate: rate, updatedAt: new Date() }, { new: true, upsert: true });
    await writeAdminAudit(req, {
      action: "commission_updated",
      targetType: "admin_settings",
      targetId: String(settings?._id || ""),
      note: `Commission set to ${settings.commissionRate}`,
      meta: { commissionRate: settings.commissionRate },
    });
    clearCacheByPrefix("admin:dashboardSummary", "admin:listPayments");
    return res.json({ message: "Commission updated", commissionRate: settings.commissionRate });
  } catch (err) {
    console.error("setCommissionSettings error", err);
    return res.status(500).json({ message: "Unable to save commission" });
  }
};

export const listRides = async (req, res) => {
  try {
    await healSearchingRides();
    const { range, status } = req.query;
    const { start, end } = parseRange(range);
    const normalizedStatus = String(status || "all").trim().toLowerCase();
    const cacheKey = `admin:listRides:${String(range || "7d")}:${normalizedStatus}`;
    const match = { "rides.bookedAt": { $gte: start, $lte: end } };
    if (normalizedStatus === "active") {
      match["rides.status"] = { $in: ["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route", "pending"] };
    } else if (normalizedStatus && normalizedStatus !== "all") {
      match["rides.status"] = normalizedStatus;
    }

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 30000,
      staleMs: 120000,
      build: async () => {
        const rides = await User.aggregate([
          { $unwind: "$rides" },
          { $match: match },
          { $sort: { "rides.bookedAt": -1 } },
          { $limit: 100 },
          {
            $project: {
              userId: "$_id",
              userName: { $concat: ["$firstName", " ", "$lastName"] },
              bookingId: "$rides.bookingId",
              status: "$rides.status",
              pickup: "$rides.fromAddress",
              drop: "$rides.toAddress",
              fare: "$rides.fare",
              driver: "$rides.driver",
              bookedAt: "$rides.bookedAt",
            },
          },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
        return { rides };
      },
    });

    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ message: "Unable to fetch rides" });
  }
};

export const listPayments = async (_req, res) => {
  try {
    const cacheKey = "admin:listPayments";

    const payload = await getOrBuildCachedPayload({
      key: cacheKey,
      ttlMs: 10000,
      staleMs: 45000,
      build: async () => {
        const payments = await User.aggregate([
          { $unwind: "$rides" },
          {
            $match: { "rides.paymentStatus": { $in: ["paid", "pending", "failed"] } },
          },
          {
            $project: {
              bookingId: "$rides.bookingId",
              userId: "$_id",
              amount: { $ifNull: ["$rides.receipt.total", "$rides.fare"] },
              status: "$rides.paymentStatus",
              method: "$rides.paymentType",
              paidAt: "$rides.receipt.paidAt",
            },
          },
          { $sort: { paidAt: -1 } },
          { $limit: 100 },
        ]).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
        return { payments };
      },
    });

    return res.json(payload);
  } catch (err) {
    return res.status(500).json({ message: "Unable to fetch payments" });
  }
};

export const listAuditLogs = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { action = "", adminEmail = "", from = "", to = "", limit = 50, skip = 0 } = req.query;
    const filter = {};
    if (String(action || "").trim()) {
      filter.action = String(action).trim();
    }

    const normalizedEmail = String(adminEmail || "").trim().toLowerCase();
    let adminIds = null;
    if (normalizedEmail) {
      const admins = await Admin.find({ email: new RegExp(normalizedEmail, "i") }).select("_id").lean();
      adminIds = admins.map((a) => a._id);
      if (!adminIds.length) {
        return res.json({ logs: [], total: 0, limit: Number(limit) || 50, skip: Number(skip) || 0 });
      }
      filter.adminId = { $in: adminIds };
    }

    const createdAt = {};
    if (from) {
      const fromDate = new Date(from);
      if (!Number.isNaN(fromDate.getTime())) {
        createdAt.$gte = fromDate;
      }
    }
    if (to) {
      const toDate = new Date(to);
      if (!Number.isNaN(toDate.getTime())) {
        toDate.setHours(23, 59, 59, 999);
        createdAt.$lte = toDate;
      }
    }
    if (Object.keys(createdAt).length) {
      filter.createdAt = createdAt;
    }

    const parsedSkip = Math.max(0, Number(skip) || 0);
    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 50));

    const [total, logs] = await Promise.all([
      AdminAudit.countDocuments(filter).maxTimeMS(ADMIN_QUERY_TIMEOUT_MS),
      AdminAudit.find(filter)
        .sort({ createdAt: -1 })
        .skip(parsedSkip)
        .limit(parsedLimit)
        .populate("adminId", "firstName lastName email role")
        .maxTimeMS(ADMIN_QUERY_TIMEOUT_MS)
        .lean(),
    ]);

    return res.json({ logs, total, limit: parsedLimit, skip: parsedSkip });
  } catch (err) {
    console.error("listAuditLogs error", err);
    return res.status(500).json({ message: "Unable to fetch audit logs" });
  }
};

export const listReviews = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { status = "all", limit = 50, skip = 0 } = req.query;
    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const parsedSkip = Math.max(0, Number(skip) || 0);

    const matchStage = { "rides.riderRating": { $ne: null } };
    const pipeline = [
      { $unwind: "$rides" },
      { $match: matchStage },
      { $sort: { "rides.bookedAt": -1 } },
      { $skip: parsedSkip },
      { $limit: parsedLimit },
      {
        $project: {
          id: { $toString: "$rides._id" },
          bookingId: "$rides.bookingId",
          user: { $concat: [{ $ifNull: ["$firstName", ""] }, " ", { $ifNull: ["$lastName", ""] }] },
          driver: { $ifNull: ["$rides.driver.name", "Unknown"] },
          rating: "$rides.riderRating",
          note: { $ifNull: ["$rides.riderFeedback", ""] },
          issueReported: { $ifNull: ["$rides.issueReported", false] },
          issueCategory: { $ifNull: ["$rides.issueCategory", ""] },
          issueNote: { $ifNull: ["$rides.issueNote", ""] },
          issueTags: { $ifNull: ["$rides.issueTags", []] },
          status: {
            $cond: {
              if: { $eq: ["$rides.issueReported", true] },
              then: "flagged",
              else: "published",
            },
          },
          bookedAt: "$rides.bookedAt",
        },
      },
    ];

    const reviews = await User.aggregate(pipeline).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
    const totalPipeline = [
      { $unwind: "$rides" },
      { $match: matchStage },
      { $count: "total" },
    ];
    const totalResult = await User.aggregate(totalPipeline).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
    const total = totalResult[0]?.total || 0;

    let filtered = reviews;
    if (status === "flagged") filtered = reviews.filter((r) => r.status === "flagged");
    else if (status === "published") filtered = reviews.filter((r) => r.status === "published");

    return res.json({ reviews: filtered, total, limit: parsedLimit, skip: parsedSkip });
  } catch (err) {
    console.error("listReviews error", err);
    return res.status(500).json({ message: "Unable to fetch reviews" });
  }
};

export const resolveReview = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { bookingId } = req.params;
    if (!bookingId) return res.status(400).json({ message: "bookingId required" });

    const user = await User.findOne({ "rides.bookingId": bookingId });
    if (!user) return res.status(404).json({ message: "Ride not found" });
    const ride = user.rides.find((r) => r.bookingId === bookingId);
    if (!ride) return res.status(404).json({ message: "Ride not found" });

    ride.issueReported = false;
    ride.issueCategory = "";
    ride.issueNote = "";
    ride.issueTags = [];
    await user.save();

    await writeAdminAudit(req, { action: "review_resolved", targetType: "ride", targetId: bookingId, note: "Issue resolved by admin" });
    return res.json({ message: "Review resolved" });
  } catch (err) {
    console.error("resolveReview error", err);
    return res.status(500).json({ message: "Unable to resolve review" });
  }
};

export const listSupportTickets = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { status = "all", limit = 50, skip = 0 } = req.query;
    const parsedLimit = Math.min(200, Math.max(1, Number(limit) || 50));
    const parsedSkip = Math.max(0, Number(skip) || 0);

    const matchStage = { "supportTickets.0": { $exists: true } };
    const pipeline = [
      { $match: matchStage },
      { $unwind: "$supportTickets" },
      ...(status !== "all" ? [{ $match: { "supportTickets.status": status } }] : []),
      { $sort: { "supportTickets.createdAt": -1 } },
      { $skip: parsedSkip },
      { $limit: parsedLimit },
      {
        $project: {
          id: { $toString: "$supportTickets._id" },
          ticketId: "$supportTickets.id",
          userId: { $toString: "$_id" },
          userName: { $concat: [{ $ifNull: ["$firstName", ""] }, " ", { $ifNull: ["$lastName", ""] }] },
          userEmail: "$email",
          bookingId: { $ifNull: ["$supportTickets.bookingId", ""] },
          category: { $ifNull: ["$supportTickets.category", "general"] },
          description: { $ifNull: ["$supportTickets.description", ""] },
          status: { $ifNull: ["$supportTickets.status", "open"] },
          messages: { $ifNull: ["$supportTickets.messages", []] },
          createdAt: "$supportTickets.createdAt",
        },
      },
    ];

    const tickets = await User.aggregate(pipeline).option({ maxTimeMS: ADMIN_QUERY_TIMEOUT_MS });
    return res.json({ tickets, limit: parsedLimit, skip: parsedSkip });
  } catch (err) {
    console.error("listSupportTickets error", err);
    return res.status(500).json({ message: "Unable to fetch support tickets" });
  }
};

export const updateSupportTicketStatus = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { ticketId } = req.params;
    const { status, reply } = req.body || {};

    if (!ticketId) return res.status(400).json({ message: "ticketId required" });

    const user = await User.findOne({ "supportTickets.id": ticketId });
    if (!user) return res.status(404).json({ message: "Ticket not found" });

    const ticket = user.supportTickets.find((t) => t.id === ticketId);
    if (!ticket) return res.status(404).json({ message: "Ticket not found" });

    if (status && ["open", "in_progress", "resolved", "closed"].includes(status)) {
      ticket.status = status;
    }
    if (reply) {
      ticket.messages = ticket.messages || [];
      ticket.messages.push({ from: "admin", text: reply, sentAt: new Date() });
    }
    await user.save();

    await writeAdminAudit(req, { action: "support_ticket_updated", targetType: "support", targetId: ticketId, note: status ? `Status: ${status}` : "Admin replied" });
    return res.json({ message: "Ticket updated", ticket });
  } catch (err) {
    console.error("updateSupportTicketStatus error", err);
    return res.status(500).json({ message: "Unable to update ticket" });
  }
};

export const sendAdminNotification = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { title, body, audience = "all" } = req.body || {};
    if (!title || !body) return res.status(400).json({ message: "title and body required" });

    const notification = { title, body, audience, sentAt: new Date(), sentBy: req.auth?.email || "admin" };

    await writeAdminAudit(req, {
      action: "notification_sent",
      targetType: "notification",
      targetId: `notif_${Date.now()}`,
      note: `${audience}: ${title}`,
      meta: notification,
    });

    return res.json({ message: "Notification sent", notification });
  } catch (err) {
    console.error("sendAdminNotification error", err);
    return res.status(500).json({ message: "Unable to send notification" });
  }
};

export const adminBatchPayout = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;

    const vendors = await vendor.find({ payoutBalance: { $gt: 0 } }).select("_id firstName lastName email payoutBalance walletBalance walletTransactions payoutHistory").limit(100);

    let processed = 0;
    let totalAmount = 0;

    for (const v of vendors) {
      const amount = v.payoutBalance;
      if (amount <= 0) continue;

      v.payoutHistory = v.payoutHistory || [];
      v.payoutHistory.unshift({
        id: `po_${Date.now()}_${v._id}`,
        amount,
        method: "batch",
        ref: `batch_${Date.now()}`,
        status: "processing",
        requestedAt: new Date(),
      });
      v.payoutHistory = v.payoutHistory.slice(0, 100);

      v.walletTransactions = v.walletTransactions || [];
      v.walletTransactions.unshift({
        id: `wtx_${Date.now()}_${v._id}`,
        type: "debit",
        amount,
        note: "Batch payout",
        createdAt: new Date(),
        balanceAfter: v.walletBalance - amount,
        ref: `batch_${Date.now()}`,
      });
      v.walletTransactions = v.walletTransactions.slice(0, 200);

      v.walletBalance = Math.max(0, v.walletBalance - amount);
      v.payoutBalance = 0;
      totalAmount += amount;
      processed++;
      await v.save();
    }

    await writeAdminAudit(req, {
      action: "batch_payout",
      targetType: "payout",
      targetId: `batch_${Date.now()}`,
      note: `Processed ${processed} payouts totaling ₹${totalAmount}`,
      meta: { processed, totalAmount },
    });

    clearCacheByPrefix("admin:dashboardSummary", "admin:listDrivers");
    return res.json({ message: `Batch payout initiated`, processed, totalAmount });
  } catch (err) {
    console.error("adminBatchPayout error", err);
    return res.status(500).json({ message: "Unable to process batch payout" });
  }
};

export const adminRefund = async (req, res) => {
  try {
    if (!ensureAdmin(req, res)) return;
    const { bookingId, amount } = req.body || {};
    if (!bookingId) return res.status(400).json({ message: "bookingId required" });

    const user = await User.findOne({ "rides.bookingId": bookingId });
    if (!user) return res.status(404).json({ message: "Ride not found" });

    const ride = user.rides.find((r) => r.bookingId === bookingId);
    if (!ride) return res.status(404).json({ message: "Ride not found" });

    const refundAmount = Number(amount) || ride.fare || 0;

    ride.receipt = ride.receipt || {};
    ride.receipt.refundAmount = refundAmount;
    ride.receipt.refundedAt = new Date();
    ride.receipt.refundReason = "Admin refund";
    ride.paymentStatus = "refunded";

    user.walletBalance = (user.walletBalance || 0) + refundAmount;
    user.walletTransactions = user.walletTransactions || [];
    user.walletTransactions.unshift({
      id: `wtx_refund_${Date.now()}`,
      type: "refund",
      amount: refundAmount,
      method: "wallet",
      ref: bookingId,
      createdAt: new Date(),
    });
    user.walletTransactions = user.walletTransactions.slice(0, 200);

    await user.save();

    await writeAdminAudit(req, {
      action: "refund_issued",
      targetType: "ride",
      targetId: bookingId,
      note: `Refund ₹${refundAmount}`,
      meta: { userId: String(user._id), refundAmount },
    });

    clearCacheByPrefix("admin:listPayments", "admin:dashboardSummary");
    return res.json({ message: "Refund processed", refundAmount, bookingId });
  } catch (err) {
    console.error("adminRefund error", err);
    return res.status(500).json({ message: "Unable to process refund" });
  }
};
