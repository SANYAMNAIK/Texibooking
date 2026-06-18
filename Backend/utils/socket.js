import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import User from "../module/registermodule.js";
import vendor from "../module/vendormodule.js";
import { listActiveDriverSnapshots, removeActiveDriver, upsertActiveDriver } from "./redisPresence.js";

let io = null;
const onlineDrivers = new Map(); // vendorId -> { socketId, vehicleId }
const vendorSocketIds = new Map(); // vendorId -> Set<socketId>
const driverLocations = new Map(); // vendorId -> { lat, lon, updatedAt }
const vendorDisconnectTimers = new Map(); // vendorId -> NodeJS.Timeout
const rideDispatches = new Map(); // bookingId -> { shortlist: string[], candidates: any[], index: number, timer: NodeJS.Timeout|null, sequential: boolean, acceptWindowSec: number, onTimeout?: Function, meta?: object }
const DEFAULT_DRIVER_SPEED_KMPH = 24; // coarse average for ETA scoring
const VENDOR_DISCONNECT_GRACE_MS = 15000;
const SOCKET_QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.SOCKET_QUERY_TIMEOUT_MS || 3500));
const VENDOR_SCORE_CACHE_TTL_MS = Math.max(3000, Number(process.env.VENDOR_SCORE_CACHE_TTL_MS || 15000));
const DISPATCH_REQUIRE_SOCKET = String(process.env.DISPATCH_REQUIRE_SOCKET || "").toLowerCase() === "true";
const vendorScoreCache = new Map(); // vendorId -> { rating, ratingCount, expiresAt }

const hasConnectedVendorSocket = (vendorId) => {
  const key = String(vendorId || "").trim();
  if (!key) return false;
  const sockets = vendorSocketIds.get(key);
  return !!(sockets && sockets.size > 0);
};

// Emit helpers to keep event naming consistent
export const emitUserEvent = (userId, eventName, payload) => {
  if (!io || !userId) return;
  io.to(`user:${userId}`).emit(eventName, payload);
};

export const emitVendorEvent = (vendorId, eventName, payload) => {
  if (!io || !vendorId) return;
  io.to(`vendor:${vendorId}`).emit(eventName, payload);
};
const ACTIVE_RIDE_STATUSES = new Set(["driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);

const toRad = (deg) => (deg * Math.PI) / 180;
const haversineKm = (a, b) => {
  if (!a || !b) return Number.POSITIVE_INFINITY;
  const R = 6371;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

const decodeToken = (token) => {
  if (!token) return null;
  try {
    return jwt.verify(token, process.env.JWT_SECRET || "");
  } catch (err) {
    return null;
  }
};

const etaMinutesForDistance = (distanceKm) => Math.max(1, Math.round((distanceKm / DEFAULT_DRIVER_SPEED_KMPH) * 60));

const pointDistanceKm = (a, b) => haversineKm({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });

const pointToSegmentDistanceKm = (p, a, b) => {
  // Equirectangular approximation for short distances; adequate for deviation alerts
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const φ1 = toRad(a.lat);
  const φ2 = toRad(b.lat);
  const λ1 = toRad(a.lon);
  const λ2 = toRad(b.lon);
  const φp = toRad(p.lat);
  const λp = toRad(p.lon);

  const x1 = (λ1 - λp) * Math.cos((φ1 + φp) / 2);
  const y1 = φ1 - φp;
  const x2 = (λ2 - λp) * Math.cos((φ2 + φp) / 2);
  const y2 = φ2 - φp;

  const dx = x2 - x1;
  const dy = y2 - y1;
  const t = Math.max(0, Math.min(1, - (x1 * dx + y1 * dy) / (dx * dx + dy * dy || 1)));
  const xClosest = x1 + t * dx;
  const yClosest = y1 + t * dy;
  const distance = Math.sqrt(xClosest * xClosest + yClosest * yClosest) * R;
  return distance;
};

const findActiveRideForVendor = async (vendorId) => {
  const user = await User.findOne({
    "rides.driver.vendorId": vendorId,
    "rides.status": { $in: Array.from(ACTIVE_RIDE_STATUSES) },
  }).select("rides _id").lean().maxTimeMS(SOCKET_QUERY_TIMEOUT_MS);
  if (!user) return null;

  const rides = (user.rides || []).filter((r) => r?.driver?.vendorId === vendorId && ACTIVE_RIDE_STATUSES.has(r.status));
  if (!rides.length) return null;
  rides.sort((a, b) => new Date(b.bookedAt || 0) - new Date(a.bookedAt || 0));
  return { userId: String(user._id), ride: rides[0] };
};

const getVendorScores = async (vendorIds = []) => {
  const uniqueIds = [...new Set((vendorIds || []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!uniqueIds.length) return new Map();

  const now = Date.now();
  const result = new Map();
  const missing = [];

  uniqueIds.forEach((id) => {
    const cached = vendorScoreCache.get(id);
    if (cached && cached.expiresAt > now) {
      result.set(id, { rating: cached.rating, ratingCount: cached.ratingCount });
    } else {
      missing.push(id);
    }
  });

  if (missing.length) {
    const docs = await vendor
      .find({ _id: { $in: missing } })
      .select("rating ratingCount")
      .lean()
      .maxTimeMS(SOCKET_QUERY_TIMEOUT_MS);

    docs.forEach((doc) => {
      const id = String(doc?._id || "").trim();
      if (!id) return;
      const rating = Number.isFinite(Number(doc?.rating)) ? Number(doc.rating) : 5;
      const ratingCount = Number.isFinite(Number(doc?.ratingCount)) ? Number(doc.ratingCount) : 0;
      vendorScoreCache.set(id, {
        rating,
        ratingCount,
        expiresAt: now + VENDOR_SCORE_CACHE_TTL_MS,
      });
      result.set(id, { rating, ratingCount });
    });
  }

  return result;
};

export const initSocket = (server) => {
  if (io) return io;

  const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  const isDevMode = String(process.env.NODE_ENV || "development").toLowerCase() !== "production";

  io = new Server(server, {
    cors: {
      origin: isDevMode ? true : allowedOrigins,
      methods: ["GET", "POST", "PATCH"],
      credentials: true,
    },
    transports: ["websocket", "polling"],
    allowEIO3: true,
  });

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    if (!token) {
      console.error("[socket auth] No token provided");
      return next(new Error("Unauthorized"));
    }
    const decoded = decodeToken(token);
    if (!decoded) {
      console.error("[socket auth] Token decode failed, token starts with:", String(token).substring(0, 20));
      return next(new Error("Unauthorized"));
    }
    socket.data.user = decoded;
    next();
  });

  io.on("connection", (socket) => {
    const user = socket.data.user || {};
    const vendorId = user.sub;

    if (user.role === "vendor") {
      const key = String(vendorId);
      const pendingTimer = vendorDisconnectTimers.get(key);
      if (pendingTimer) {
        clearTimeout(pendingTimer);
        vendorDisconnectTimers.delete(key);
      }

      const sockets = vendorSocketIds.get(key) || new Set();
      sockets.add(socket.id);
      vendorSocketIds.set(key, sockets);

      socket.join(`vendor:${vendorId}`);
      socket.emit("connected", { role: "vendor", vendorId });

      // Immediately replay pending requests to this socket so vendors do not wait for poll cycles.
      try {
        const pendingForVendor = getPendingRideRequestsForVendor(vendorId);
        if (Array.isArray(pendingForVendor) && pendingForVendor.length) {
          pendingForVendor.forEach((payload) => {
            socket.emit("ride_request", payload);
            socket.emit("new_ride_request", payload);
          });
        }
      } catch (err) {
        console.error("pending replay on vendor connect failed", err?.message || err);
      }

      // Do not infer availability from websocket presence; honor persisted online state.
      (async () => {
        try {
          const vendorDoc = await vendor.findById(vendorId).select("status isOnline activeVehicleId").lean().maxTimeMS(SOCKET_QUERY_TIMEOUT_MS);
          const isDispatchable = vendorDoc?.status === "active" && !!vendorDoc?.isOnline;
          if (!isDispatchable) {
            onlineDrivers.delete(key);
            driverLocations.delete(key);
            removeActiveDriver(key);
            return;
          }

          const vehicleId = String(vendorDoc?.activeVehicleId || onlineDrivers.get(key)?.vehicleId || "").trim() || null;
          onlineDrivers.set(key, {
            socketId: socket.id,
            vehicleId,
          });
          upsertActiveDriver(key, { vehicleId, socketId: socket.id, status: "active", isOnline: true });
        } catch (err) {
          console.error("vendor presence sync failed", err?.message || err);
        }
      })();
    }

    if (user.role === "user") {
      socket.join(`user:${user.sub}`);
      socket.emit("connected", { role: "user", userId: user.sub });
    }

    if (user.role === "admin") {
      socket.join("admins");
      socket.emit("connected", { role: "admin" });
    }

    socket.on("location_update", (payload = {}) => {
      if (user.role !== "vendor") return;
      // REMOVED: if (!onlineDrivers.has(String(vendorId))) return;
      // Allow location updates even if vendor not yet in onlineDrivers Map
      // This fixes race condition where location sent before online status synced
      const { lat, lon } = payload;
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        driverLocations.set(vendorId, {
          lat: Number(lat),
          lon: Number(lon),
          updatedAt: new Date(),
        });
        upsertActiveDriver(vendorId, {
          lat: Number(lat),
          lon: Number(lon),
          socketId: String(socket.id || ""),
          vehicleId: onlineDrivers.get(String(vendorId))?.vehicleId || null,
          status: "active",
          isOnline: true,
        });
        const locationPayload = { vendorId, ...driverLocations.get(vendorId), vehicleId: onlineDrivers.get(vendorId)?.vehicleId || null };
        io.to(`vendor:${vendorId}`).emit("location_updated", locationPayload);
        io.to("admins").emit("driver_location", locationPayload);

        // Live tracking: update active ride ETA and route deviation alerts
        (async () => {
          try {
            const active = await findActiveRideForVendor(vendorId);
            if (!active) return;

            const { userId, ride } = active;
            const target = ride.status === "ongoing"
              ? { lat: ride.toLat, lon: ride.toLon }
              : { lat: ride.fromLat, lon: ride.fromLon };

            const distanceToTarget = pointDistanceKm({ lat, lon }, target);
            const etaMinutes = etaMinutesForDistance(distanceToTarget);

            const updates = {
              "rides.$.currentPosition": { lat: Number(lat), lon: Number(lon), updatedAt: new Date() },
              "rides.$.etaMinutes": etaMinutes,
            };

            let deviationFlag = null;
            if (ride.status === "ongoing" && ride.fromLat !== null && ride.toLat !== null) {
              const deviationKm = pointToSegmentDistanceKm({ lat, lon }, { lat: ride.fromLat, lon: ride.fromLon }, { lat: ride.toLat, lon: ride.toLon });
              if (deviationKm > 1) {
                deviationFlag = { at: new Date(), distanceKm: deviationKm, note: "Route deviation detected", lat, lon };
                updates.$push = { "rides.$.routeDeviationFlags": deviationFlag };
              }
            }

            await User.updateOne(
              { _id: userId, "rides.bookingId": ride.bookingId },
              updates
            );

            const eventPayload = {
              type: "location_update",
              bookingId: ride.bookingId,
              currentPosition: { lat, lon },
              etaMinutes,
              deviation: deviationFlag,
            };

            io?.to(`user:${userId}`)?.emit?.("ride_location", eventPayload);
            // Also push to SSE subscribers
            try {
              // Lazy import to avoid cycle
              const { publishRideEvent } = await import("./rideEvents.js");
              publishRideEvent(userId, eventPayload);
            } catch (err) {
              console.error("publishRideEvent from socket failed", err?.message || err);
            }
          } catch (err) {
            console.error("live tracking update failed", err?.message || err);
          }
        })();
      }
    });

    socket.on("disconnect", () => {
      if (user.role === "vendor") {
        const key = String(vendorId);
        const sockets = vendorSocketIds.get(key);
        if (sockets) {
          sockets.delete(socket.id);
          if (sockets.size === 0) {
            vendorSocketIds.delete(key);
            const timer = setTimeout(() => {
              const latestSockets = vendorSocketIds.get(key);
              if (latestSockets && latestSockets.size > 0) {
                return;
              }
              onlineDrivers.delete(key);
              driverLocations.delete(key);
              removeActiveDriver(key);
              vendorDisconnectTimers.delete(key);
            }, VENDOR_DISCONNECT_GRACE_MS);
            vendorDisconnectTimers.set(key, timer);
          } else {
            vendorSocketIds.set(key, sockets);
          }
        }
      }
    });
  });

  return io;
};

export const getIo = () => io;

export const broadcastRideUpdate = (payload) => {
  io?.to("admins").emit("ride_status", payload);
};

export const setDriverOnline = (vendorId, vehicleId = null) => {
  const key = String(vendorId);
  const current = onlineDrivers.get(key);
  const socketIds = vendorSocketIds.get(key);
  const latestSocketId = socketIds?.size ? Array.from(socketIds)[socketIds.size - 1] : current?.socketId || null;
  onlineDrivers.set(key, {
    socketId: latestSocketId,
    vehicleId: vehicleId || current?.vehicleId || null,
  });
  upsertActiveDriver(key, {
    vehicleId: vehicleId || current?.vehicleId || null,
    socketId: latestSocketId,
    status: "active",
    isOnline: true,
  });
};

export const setDriverOffline = (vendorId) => {
  const key = String(vendorId);
  const timer = vendorDisconnectTimers.get(key);
  if (timer) {
    clearTimeout(timer);
    vendorDisconnectTimers.delete(key);
  }
  onlineDrivers.delete(key);
  driverLocations.delete(key);
  removeActiveDriver(key);
};

export const setDriverLocation = (vendorId, { lat, lon }) => {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) return null;
  const location = {
    lat: Number(lat),
    lon: Number(lon),
    updatedAt: new Date(),
  };
  driverLocations.set(String(vendorId), location);
  upsertActiveDriver(String(vendorId), {
    lat: Number(lat),
    lon: Number(lon),
    socketId: onlineDrivers.get(String(vendorId))?.socketId || null,
    vehicleId: onlineDrivers.get(String(vendorId))?.vehicleId || null,
    status: "active",
    isOnline: true,
  });
  return location;
};

const computeDriverScore = ({ etaMinutes, distance, rating = 5, ratingCount = 0, idleMinutes = 0 }) => {
  const etaScore = etaMinutes * 1.2;
  const distanceScore = distance * 0.4;
  const ratingBoost = (rating - 4.5) * -2; // better rating lowers score
  const volumeBoost = ratingCount > 50 ? -1 : 0;
  const idleBoost = Math.min(idleMinutes, 45) * -0.05; // prioritize more idle (lower score)
  const lowRatingPenalty = rating < 4 ? 1 : 0;
  return etaScore + distanceScore + ratingBoost + volumeBoost + idleBoost + lowRatingPenalty;
};

const getNearbyDrivers = async ({ pickup, radiusKm, limit = 5 }) => {
  const redisSnapshots = await listActiveDriverSnapshots(Math.max(50, limit * 8));

  const redisCandidates = [];
  if (Array.isArray(redisSnapshots) && redisSnapshots.length) {
    const pickupLat = Number(pickup?.lat);
    const pickupLon = Number(pickup?.lon);
    const hasValidPickup = Number.isFinite(pickupLat) && Number.isFinite(pickupLon);

    redisSnapshots.forEach((row) => {
      if (!row?.vendorId || row?.isOnline === false || String(row?.status || "active") !== "active") return;
      if (DISPATCH_REQUIRE_SOCKET && !hasConnectedVendorSocket(row.vendorId)) return;
      const hasCoords = Number.isFinite(Number(row.lat)) && Number.isFinite(Number(row.lon));
      const distance = (hasValidPickup && hasCoords)
        ? haversineKm({ lat: pickupLat, lon: pickupLon }, { lat: Number(row.lat), lon: Number(row.lon) })
        : Number.POSITIVE_INFINITY;

      if (Number.isFinite(distance) && distance > radiusKm) return;

      const etaMinutes = Number.isFinite(distance)
        ? Math.max(1, Math.round((distance / DEFAULT_DRIVER_SPEED_KMPH) * 60))
        : 15;

      const idleMinutes = Math.max(0, (Date.now() - Number(row.updatedAt || Date.now())) / 60000);
      redisCandidates.push({
        vendorId: String(row.vendorId),
        distance,
        etaMinutes,
        vehicleId: row.vehicleId || null,
        idleMinutes,
      });
    });
  }

  if (redisCandidates.length) {
    const vendorMap = await getVendorScores(redisCandidates.map((d) => d.vendorId));

    const scored = redisCandidates.map((d) => {
      const v = vendorMap.get(d.vendorId);
      const rating = v?.rating ?? 5;
      const ratingCount = v?.ratingCount ?? 0;
      const score = computeDriverScore({ etaMinutes: d.etaMinutes, distance: d.distance, rating, ratingCount, idleMinutes: d.idleMinutes });
      return { ...d, rating, ratingCount, score };
    });

    return scored.sort((a, b) => a.score - b.score).slice(0, limit);
  }

  const fallbackOnline = async () => {
    const rows = [];
    const seen = new Set();
    let connectedCount = 0;

    onlineDrivers.forEach((meta, vendorId) => {
      const key = String(vendorId);
      const connected = hasConnectedVendorSocket(key);
      if (DISPATCH_REQUIRE_SOCKET && !connected) return;
      if (connected) connectedCount += 1;
      seen.add(key);
      rows.push({
        vendorId: key,
        distance: Number.POSITIVE_INFINITY,
        etaMinutes: 15,
        vehicleId: meta?.vehicleId || null,
        idleMinutes: 0,
        connected,
      });
    });

    // Fallback to persisted online vendors to survive process restarts or short socket gaps.
    try {
      const onlineDocs = await vendor
        .find({
          status: "active",
          isOnline: true,
        })
        .select("_id activeVehicleId")
        .limit(Math.max(10, limit * 2))
        .lean()
        .maxTimeMS(SOCKET_QUERY_TIMEOUT_MS);

      console.log(`[dispatch] fallbackOnline: DB found ${onlineDocs.length} online vendors`, onlineDocs.map(d => String(d._id)));
      onlineDocs.forEach((doc) => {
        const key = String(doc?._id || "").trim();
        if (!key || seen.has(key)) return;
        const connected = hasConnectedVendorSocket(key);
        if (DISPATCH_REQUIRE_SOCKET && !connected) return;
        if (!connected && connectedCount > 0) return;
        rows.push({
          vendorId: key,
          distance: Number.POSITIVE_INFINITY,
          etaMinutes: 15,
          vehicleId: doc?.activeVehicleId ? String(doc.activeVehicleId) : null,
          idleMinutes: 0,
          connected,
        });
      });
    } catch (err) {
      console.error("fallback online vendor lookup failed", err?.message || err);
    }

    rows.sort((a, b) => Number(Boolean(b.connected)) - Number(Boolean(a.connected)));
    console.log(`[dispatch] fallbackOnline returning ${rows.length} vendors`, rows.map(r => r.vendorId));
    return rows.slice(0, Math.max(1, limit));
  };

  const pickupLat = Number(pickup?.lat);
  const pickupLon = Number(pickup?.lon);
  const hasValidPickup = Number.isFinite(pickupLat) && Number.isFinite(pickupLon);
  if (!hasValidPickup) {
    return await fallbackOnline();
  }

  const base = [];
  onlineDrivers.forEach((meta, vendorId) => {
    if (DISPATCH_REQUIRE_SOCKET && !hasConnectedVendorSocket(vendorId)) return;
    const loc = driverLocations.get(String(vendorId));
    if (!loc) return;
    const distance = haversineKm({ lat: pickupLat, lon: pickupLon }, loc);
    if (distance <= radiusKm) {
      const etaMinutes = Math.max(1, Math.round((distance / DEFAULT_DRIVER_SPEED_KMPH) * 60));
      const idleMinutes = Math.max(0, (Date.now() - new Date(loc.updatedAt || Date.now()).getTime()) / 60000);
      base.push({ vendorId: String(vendorId), distance, etaMinutes, vehicleId: meta.vehicleId || null, idleMinutes });
    }
  });

  if (!base.length) {
    return await fallbackOnline();
  }

  const vendorMap = await getVendorScores(base.map((d) => d.vendorId));

  const scored = base.map((d) => {
    const v = vendorMap.get(d.vendorId);
    const rating = v?.rating ?? 5;
    const ratingCount = v?.ratingCount ?? 0;
    const score = computeDriverScore({ etaMinutes: d.etaMinutes, distance: d.distance, rating, ratingCount, idleMinutes: d.idleMinutes });
    return { ...d, rating, ratingCount, score };
  });

  return scored.sort((a, b) => a.score - b.score).slice(0, limit);
};

export const dispatchRideRequest = async ({
  bookingId,
  userId,
  pickup,
  drop,
  fare,
  distanceKm,
  etaMinutes,
  surgeMultiplier = 1,
  radiusKm = 3,
  limit = 5,
  acceptWindowSec = 10,
  onTimeout,
  sequential = true,
}) => {
  console.log(`[dispatch] bookingId=${bookingId} radiusKm=${radiusKm} limit=${limit} sequential=${sequential}`);
  if (!io) { console.log("[dispatch] no io instance"); return { shortlisted: [], radiusKm }; }

  const nearby = await getNearbyDrivers({ pickup, radiusKm, limit });
  console.log(`[dispatch] nearby drivers found: ${nearby.length}`, nearby.map(d => d.vendorId));
  if (nearby.length === 0) return { shortlisted: [], radiusKm, candidates: [] };

  const shortlist = nearby.map((d) => d.vendorId);

  const sendToIndex = (idx) => {
    const driver = nearby[idx];
    if (!driver) {
      (async () => {
        try {
          if (typeof onTimeout === "function") await onTimeout();
        } catch (err) {
          console.error("dispatch timeout handler failed", err?.message || err);
        }
        markRideUnavailable(bookingId);
      })();
      return;
    }

    const payload = {
      bookingId,
      userId,
      pickup,
      drop,
      fare,
      distanceKm,
      etaMinutes,
      surgeMultiplier,
      etaToPickupMinutes: driver.etaMinutes,
      distanceToPickupKm: driver.distance,
      vehicleId: driver.vehicleId,
      expiresInSec: acceptWindowSec,
      serverTs: Date.now(),
    };
    io.to(`vendor:${driver.vendorId}`).emit("ride_request", payload);
    io.to(`vendor:${driver.vendorId}`).emit("new_ride_request", payload);

    const timer = setTimeout(() => {
      advanceRideDispatch(bookingId);
    }, Math.max(5, acceptWindowSec) * 1000);

    rideDispatches.set(bookingId, {
      shortlist,
      candidates: nearby,
      index: idx,
      timer,
      sequential,
      acceptWindowSec,
      dispatchedAt: Date.now(),
      onTimeout,
      meta: { bookingId, userId, pickup, drop, fare, distanceKm, etaMinutes, surgeMultiplier },
    });
  };

  if (sequential) {
    sendToIndex(0);
  } else {
    nearby.forEach((driver) => {
      const payload = {
        bookingId,
        userId,
        pickup,
        drop,
        fare,
        distanceKm,
        etaMinutes,
        surgeMultiplier,
        etaToPickupMinutes: driver.etaMinutes,
        distanceToPickupKm: driver.distance,
        vehicleId: driver.vehicleId,
        expiresInSec: acceptWindowSec,
        serverTs: Date.now(),
      };
      io.to(`vendor:${driver.vendorId}`).emit("ride_request", payload);
      io.to(`vendor:${driver.vendorId}`).emit("new_ride_request", payload);
    });
    const timer = setTimeout(async () => {
      try {
        if (typeof onTimeout === "function") {
          await onTimeout();
        }
      } catch (err) {
        console.error("dispatch timeout handler failed", err?.message || err);
      }
      markRideUnavailable(bookingId);
    }, Math.max(5, acceptWindowSec) * 1000);

    rideDispatches.set(bookingId, {
      shortlist,
      candidates: nearby,
      index: 0,
      timer,
      sequential: false,
      acceptWindowSec,
      dispatchedAt: Date.now(),
      onTimeout,
      meta: { bookingId, userId, pickup, drop, fare, distanceKm, etaMinutes, surgeMultiplier },
    });
  }

  return { shortlisted: shortlist, radiusKm, acceptWindowSec, candidates: nearby };
};

export const advanceRideDispatch = (bookingId) => {
  const state = rideDispatches.get(bookingId);
  if (!state) return;
  if (state.timer) clearTimeout(state.timer);

  const nextIndex = (state.index || 0) + 1;
  if (nextIndex >= state.shortlist.length) {
    (async () => {
      try {
        if (typeof state.onTimeout === "function") await state.onTimeout();
      } catch (err) {
        console.error("dispatch timeout handler failed", err?.message || err);
      }
      markRideUnavailable(bookingId);
    })();
    return;
  }

  const driver = state.candidates[nextIndex];
  if (!driver) {
    rideDispatches.set(bookingId, { ...state, index: nextIndex });
    advanceRideDispatch(bookingId);
    return;
  }

  const payload = {
    bookingId,
    userId: state?.meta?.userId,
    pickup: state?.meta?.pickup,
    drop: state?.meta?.drop,
    fare: state?.meta?.fare,
    distanceKm: state?.meta?.distanceKm,
    etaMinutes: state?.meta?.etaMinutes,
    surgeMultiplier: state?.meta?.surgeMultiplier,
    etaToPickupMinutes: driver.etaMinutes,
    distanceToPickupKm: driver.distance,
    vehicleId: driver.vehicleId,
    expiresInSec: state.acceptWindowSec || 10,
    serverTs: Date.now(),
  };
  io.to(`vendor:${driver.vendorId}`).emit("ride_request", payload);
  io.to(`vendor:${driver.vendorId}`).emit("new_ride_request", payload);

  const timer = setTimeout(() => advanceRideDispatch(bookingId), Math.max(5, state.acceptWindowSec || 10) * 1000);
  rideDispatches.set(bookingId, { ...state, index: nextIndex, timer, dispatchedAt: Date.now() });
};

export const getPendingRideRequestsForVendor = (vendorId) => {
  const key = String(vendorId || "").trim();
  if (!key) return [];

  const now = Date.now();
  const pending = [];

  rideDispatches.forEach((state) => {
    if (!state?.meta?.bookingId || !Array.isArray(state?.shortlist) || !Array.isArray(state?.candidates)) return;

    const acceptWindowSec = Math.max(5, Number(state.acceptWindowSec || 10));
    const elapsedMs = Math.max(0, now - Number(state.dispatchedAt || now));
    const remainingSec = Math.max(0, Math.ceil(acceptWindowSec - elapsedMs / 1000));
    if (remainingSec <= 0) return;

    if (state.sequential) {
      const activeVendorId = String(state.shortlist?.[state.index] || "");
      if (activeVendorId !== key) return;
    } else if (!state.shortlist.map(String).includes(key)) {
      return;
    }

    const candidate = state.candidates.find((c) => String(c.vendorId) === key) || {};

    pending.push({
      bookingId: String(state.meta.bookingId),
      userId: state.meta.userId,
      pickup: state.meta.pickup,
      drop: state.meta.drop,
      fare: Number(state.meta.fare || 0),
      distanceKm: Number(state.meta.distanceKm || 0),
      etaMinutes: Number(state.meta.etaMinutes || 0),
      surgeMultiplier: Number(state.meta.surgeMultiplier || 1),
      etaToPickupMinutes: Number(candidate.etaMinutes || 0),
      distanceToPickupKm: Number(candidate.distance || 0),
      vehicleId: candidate.vehicleId || null,
      expiresInSec: remainingSec,
    });
  });

  return pending.sort((a, b) => a.expiresInSec - b.expiresInSec);
};

export const isVendorSocketConnected = (vendorId) => {
  const key = String(vendorId || "").trim();
  if (!key) return false;
  const sockets = vendorSocketIds.get(key);
  return !!(sockets && sockets.size > 0);
};

export const markRideAssigned = (bookingId, acceptedVendorId) => {
  const state = rideDispatches.get(bookingId);
  if (state?.timer) {
    clearTimeout(state.timer);
  }
  if (state?.shortlist) {
    state.shortlist.forEach((vendorId) => {
      if (vendorId !== String(acceptedVendorId)) {
        io?.to(`vendor:${vendorId}`).emit("ride_unavailable", { bookingId });
      }
    });
  }
  rideDispatches.delete(bookingId);
};

export const markRideUnavailable = (bookingId) => {
  const state = rideDispatches.get(bookingId);
  if (state?.timer) {
    clearTimeout(state.timer);
  }
  if (state?.shortlist) {
    state.shortlist.forEach((vendorId) => {
      io?.to(`vendor:${vendorId}`).emit("ride_unavailable", { bookingId });
    });
  }
  rideDispatches.delete(bookingId);
};

export const getDriverLocations = () => {
  const locations = [];
  driverLocations.forEach((loc, vendorId) => {
    locations.push({
      vendorId,
      lat: loc.lat,
      lon: loc.lon,
      updatedAt: loc.updatedAt,
      vehicleId: onlineDrivers.get(vendorId)?.vehicleId || null,
    });
  });

  return locations.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
};
