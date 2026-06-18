import React, { useEffect, useRef, useState } from "react";
import axios from "axios";
import { io } from "socket.io-client";
import { useNavigate } from "react-router-dom";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const ONLINE_PREF_KEY = "vendor_online_preferred";
const waitMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const getWithRetry = async (url, config = {}, attempts = 3) => {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      return await axios.get(url, config);
    } catch (err) {
      lastError = err;
      // Retry only network-level failures (no HTTP response available).
      if (err?.response) {
        throw err;
      }
      if (i < attempts - 1) {
        await waitMs(300 * (i + 1));
      }
    }
  }
  throw lastError;
};

const toText = (value, fallback = "-") => {
  if (typeof value === "string") {
    const text = value.trim();
    return text || fallback;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return fallback;
};

const toLocationText = (value, fallback = "-") => {
  if (typeof value === "string" || typeof value === "number") {
    return toText(value, fallback);
  }
  if (value && typeof value === "object") {
    const named = toText(value.address || value.displayName || value.name || value.label, "");
    if (named) return named;
    const lat = Number(value.lat);
    const lon = Number(value.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    }
  }
  return fallback;
};

const toNumber = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const resolveId = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object") return String(value?._id || value?.id || "").trim();
  return String(value).trim();
};

const normalizeRequest = (payload = {}) => {
  const bookingId = toText(payload.bookingId || payload.id || payload.rideId, "");
  return {
    bookingId,
    pickup: toLocationText(payload.pickup || payload.fromAddress || payload.from || payload.pickupAddress),
    drop: toLocationText(payload.drop || payload.toAddress || payload.to || payload.dropAddress),
    fare: toNumber(payload.fare, 0),
    distanceKm: toNumber(payload.distanceKm ?? payload.distanceToPickupKm, 0),
    etaMinutes: toNumber(payload.etaMinutes ?? payload.etaToPickupMinutes, 0),
    expiresInSec: Math.max(5, toNumber(payload.expiresInSec, 30)),
  };
};

const ONLINE_GATE_MESSAGE = /KYC must be approved before going online\.|Select a vehicle first\.|Account .*Contact admin\./i;

const mergeRequests = (incoming = [], previous = [], ignoredMap = new Map()) => {
  const byId = new Map();
  const now = Date.now();

  previous.forEach((item) => {
    if (item?.bookingId) byId.set(String(item.bookingId), item);
  });

  incoming.forEach((item) => {
    if (!item?.bookingId) return;
    const normalized = normalizeRequest(item);
    if (!normalized.bookingId) return;
    const existing = byId.get(normalized.bookingId);
    const ignoredUntil = Number(ignoredMap.get(normalized.bookingId) || 0);
    if (ignoredUntil > now) return;

    const expiresAt = existing?.expiresAt && existing.expiresAt > now
      ? existing.expiresAt
      : now + Math.max(5, normalized.expiresInSec || 30) * 1000;

    byId.set(normalized.bookingId, {
      ...existing,
      ...normalized,
      expiresAt,
    });
  });

  return Array.from(byId.values()).slice(0, 10);
};

const VendorRequests = ({ compact = false, onAvailabilityChange, onAvailabilityStateChange, externalVendorOnline = null }) => {
  const navigate = useNavigate();
  const [requests, setRequests] = useState([]);
  const [vehicles, setVehicles] = useState([]);
  const [activeVehicleId, setActiveVehicleId] = useState("");
  const [vendorOnline, setVendorOnline] = useState(false);
  const [availabilityPhase, setAvailabilityPhase] = useState("offline");
  const [kycStatus, setKycStatus] = useState("not_submitted");
  const [accountStatus, setAccountStatus] = useState("active");
  const [socketError, setSocketError] = useState("");
  const [statusMessage, setStatusMessage] = useState("");
  const [onlineSyncing, setOnlineSyncing] = useState(false);
  const [locationState, setLocationState] = useState("idle");
  const [autoAccept, setAutoAccept] = useState(false);
  const [autoAcceptAllowed, setAutoAcceptAllowed] = useState(false);
  const [actioningById, setActioningById] = useState({});
  const socketRef = useRef(null);
  const autoAcceptRef = useRef(false);
  const restoreAttemptedRef = useRef(false);
  const ignoredBookingIdsRef = useRef(new Map());
  const pendingErrorNotifiedRef = useRef(false);
  const pendingPollTimerRef = useRef(null);
  const pendingPollInFlightRef = useRef(false);

  const token = localStorage.getItem("token");

  const emitAvailabilityState = (phase) => {
    setAvailabilityPhase(phase);
    if (typeof onAvailabilityStateChange === "function") {
      onAvailabilityStateChange(phase);
    }
  };

  useEffect(() => {
    const loadVehicles = async () => {
      if (!token) return;
      try {
        const [vehiclesRes, meRes, kycRes] = await Promise.allSettled([
          getWithRetry(`${API_BASE_URL}/api/v1/vendor/vehicles`, { headers: { Authorization: `Bearer ${token}` } }),
          getWithRetry(`${API_BASE_URL}/api/v1/vendor/me`, { headers: { Authorization: `Bearer ${token}` } }),
          getWithRetry(`${API_BASE_URL}/api/v1/vendor/kyc/status`, { headers: { Authorization: `Bearer ${token}` } }),
        ]);
        const loadedVehicles = vehiclesRes.status === "fulfilled" && Array.isArray(vehiclesRes.value?.data?.vehicles)
          ? vehiclesRes.value.data.vehicles
          : [];
        setVehicles(loadedVehicles);
        const vendor = meRes.status === "fulfilled" ? meRes.value?.data?.vendor || {} : {};
        const persistedOnlinePref = localStorage.getItem(ONLINE_PREF_KEY) === "1";
        const serverOnline = !!vendor.isOnline;
        setVendorOnline(serverOnline);
        emitAvailabilityState(serverOnline ? "online" : "offline");
        const resolvedActiveVehicleId = resolveId(vendor.activeVehicleId);
        if (typeof onAvailabilityChange === "function") {
          onAvailabilityChange(serverOnline, resolvedActiveVehicleId);
        }
        setActiveVehicleId(resolvedActiveVehicleId);
        const freshKycStatus =
          kycRes.status === "fulfilled"
            ? String(kycRes.value?.data?.kycStatus || vendor.kycStatus || "not_submitted")
            : String(vendor.kycStatus || "not_submitted");
        setKycStatus(freshKycStatus);
        setAccountStatus(String(vendor.status || "active"));
        const allowed = !!vendor.autoAcceptAllowed;
        setAutoAcceptAllowed(allowed);
        setAutoAccept(!!vendor.autoAcceptEnabled && allowed);
        autoAcceptRef.current = !!vendor.autoAcceptEnabled && allowed;
        if (serverOnline) {
          localStorage.setItem(ONLINE_PREF_KEY, "1");
        } else if (!persistedOnlinePref) {
          localStorage.setItem(ONLINE_PREF_KEY, "0");
        }

        // Do not fail entire setup when one endpoint is temporarily failing.
        const failures = [vehiclesRes, meRes, kycRes].filter((r) => r.status === "rejected");
        const meFailed = meRes.status === "rejected";
        const kycFailed = kycRes.status === "rejected";
        if (meFailed || kycFailed) {
          const err = (meFailed ? meRes.reason : kycRes.reason);
          const detail = err?.response?.data?.message || err?.message || "Network issue";
          setStatusMessage(`Live setup partially loaded: ${detail}`);
        } else if (failures.length === 0) {
          setStatusMessage("");
        } else {
          // Non-critical setup failure (typically vehicles) should not block UX banners.
          setStatusMessage("");
        }
      } catch (err) {
        setStatusMessage(err?.response?.data?.message || err?.message || "Unable to load vendor request setup.");
        console.error("vehicles fetch fail", err?.response?.data || err.message);
      }
    };
    loadVehicles();
  }, []);

  useEffect(() => {
    if (!token) return;
    let stopped = false;
    const headers = { Authorization: `Bearer ${token}` };
    const refreshKyc = async () => {
      try {
        const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/kyc/status`, { headers });
        if (stopped) return;
        setKycStatus(String(res.data?.kycStatus || "not_submitted"));
      } catch {
        // Ignore transient status sync errors; initial load and backend guards still apply.
      }
    };

    const onFocus = () => refreshKyc();
    const onVisible = () => {
      if (!document.hidden) refreshKyc();
    };
    const timer = setInterval(refreshKyc, 8000);
    refreshKyc();

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token]);

  // Try to send location once on mount so dispatch can shortlist this vendor.
  useEffect(() => {
    // Try to push location once component mounts; if socket isn't ready yet, it will send once connected below.
    sendLocation(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!token) return;

    const fetchPendingNow = async () => {
      try {
        const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/requests/pending?ts=${Date.now()}`, {
          headers: {
            Authorization: `Bearer ${token}`,
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
        });
        const list = Array.isArray(res.data?.requests) ? res.data.requests : [];
        if (!list.length) return;
        setRequests((prev) => mergeRequests(list, prev, ignoredBookingIdsRef.current));
      } catch {
        // Keep socket flow uninterrupted; polling effect will retry.
      }
    };

    const socket = io(API_BASE_URL, {
      auth: { token },
      transports: ["polling", "websocket"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
      timeout: 20000,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setSocketError("");
      // Send initial location after socket auth so dispatch can shortlist this vendor.
      sendLocation(true);
      fetchPendingNow();
    });

    socket.on("reconnect", () => {
      setSocketError("");
      sendLocation(true);
      fetchPendingNow();
    });

    socket.on("connect_error", (err) => {
      setSocketError(err?.message || "Socket connection failed");
    });

    const onRideRequest = (payload) => {
      const req = normalizeRequest(payload);
      if (!req.bookingId) return;
      const ignoredUntil = Number(ignoredBookingIdsRef.current.get(req.bookingId) || 0);
      if (ignoredUntil > Date.now()) return;
      const expiresInSec = req.expiresInSec;
      const expiresAt = Date.now() + Math.max(5, expiresInSec) * 1000;
      setRequests((prev) => {
        const exists = prev.some((r) => r.bookingId === req.bookingId);
        if (exists) return prev;
        return [{ ...req, expiresAt, expiresInSec }, ...prev].slice(0, 10);
      });

      setStatusMessage(`New ride request received: ${req.pickup} -> ${req.drop}`);
      if (typeof window !== "undefined" && document.hidden && "Notification" in window && Notification.permission === "granted") {
        try {
          new Notification("New ride request", {
            body: `${req.pickup} -> ${req.drop}`,
          });
        } catch {
          // Ignore browser notification errors.
        }
      }

      if (autoAcceptRef.current) {
        acceptRide(req.bookingId, true);
      }
    };

    // Support both legacy and new event names to avoid missed requests.
    socket.on("ride_request", onRideRequest);
    socket.on("new_ride_request", onRideRequest);

    socket.on("ride_cancelled", (payload) => {
      const bookingId = String(payload?.bookingId || "").trim();
      if (bookingId) {
        ignoredBookingIdsRef.current.set(bookingId, Date.now() + 2 * 60 * 1000);
      }
      setRequests((prev) => prev.filter((r) => r.bookingId !== payload?.bookingId));
    });

    socket.on("ride_unavailable", (payload = {}) => {
      const bookingId = String(payload?.bookingId || "").trim();
      if (bookingId) {
        ignoredBookingIdsRef.current.set(bookingId, Date.now() + 2 * 60 * 1000);
      }
      setRequests((prev) => prev.filter((r) => r.bookingId !== payload.bookingId));
    });

    return () => {
      socket.off("ride_request", onRideRequest);
      socket.off("new_ride_request", onRideRequest);
      socket.disconnect();
    };
  }, [token]);

  const setAvailability = async (nextOnline, options = {}) => {
    const { silent = false } = options;
    if (!token) return;
    if (accountStatus !== "active" && nextOnline) {
      setStatusMessage(`Account ${accountStatus}. Contact admin.`);
      return;
    }
    // Do not block on cached frontend KYC state; backend performs authoritative KYC validation.
    const hasActiveVehicle = vehicles.some((v) => v?.isActive !== false);
    if (nextOnline && !hasActiveVehicle) {
      setStatusMessage("Add at least one active vehicle first.");
      return;
    }

    try {
      setOnlineSyncing(true);
      emitAvailabilityState(nextOnline ? "going-online" : "going-offline");
      setStatusMessage("");
      const body = { isOnline: !!nextOnline };
      const res = await axios.patch(`${API_BASE_URL}/api/v1/vendor/availability`, body, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const effectiveOnline = !!res.data?.isOnline;
      setVendorOnline(effectiveOnline);
      emitAvailabilityState(effectiveOnline ? "online" : "offline");
      const resolvedActiveVehicleId = resolveId(res.data?.activeVehicleId);
      if (typeof onAvailabilityChange === "function") {
        onAvailabilityChange(effectiveOnline, resolvedActiveVehicleId);
      }
      setActiveVehicleId(resolvedActiveVehicleId);
      if (effectiveOnline) {
        localStorage.setItem(ONLINE_PREF_KEY, "1");
        sendLocation(true);
        if (!silent) setStatusMessage("You are online now. Waiting for incoming ride requests.");
      } else {
        localStorage.setItem(ONLINE_PREF_KEY, "0");
        if (!silent) setStatusMessage("You are offline now.");
      }
    } catch (err) {
      setStatusMessage(err?.response?.data?.message || "Unable to set online status.");
      emitAvailabilityState(vendorOnline ? "online" : "offline");
    } finally {
      setOnlineSyncing(false);
    }
  };

  const goOnline = async () => setAvailability(true);
  const goOffline = async () => setAvailability(false);

  useEffect(() => {
    if (restoreAttemptedRef.current) return;
    if (!token || accountStatus !== "active" || kycStatus !== "approved") return;
    if (vendorOnline) return;

    const preferredOnline = localStorage.getItem(ONLINE_PREF_KEY) === "1";
    if (!preferredOnline) return;

    restoreAttemptedRef.current = true;
    setAvailability(true, { silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, accountStatus, kycStatus, vendorOnline]);

  useEffect(() => {
    const timer = setInterval(() => {
      const now = Date.now();
      setRequests((prev) => prev.filter((r) => {
        const isActioning = !!actioningById[r?.bookingId];
        const expired = !isActioning && !!r.expiresAt && r.expiresAt <= now;
        if (expired && r?.bookingId) {
          ignoredBookingIdsRef.current.set(String(r.bookingId), now + 2 * 60 * 1000);
        }
        return !expired;
      }));

      // Prune expired suppression entries.
      ignoredBookingIdsRef.current.forEach((until, bookingId) => {
        if (Number(until || 0) <= now) {
          ignoredBookingIdsRef.current.delete(bookingId);
        }
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [actioningById]);

  useEffect(() => {
    if (!token) return;

    let stopped = false;
    const headers = { Authorization: `Bearer ${token}` };

    const getPollDelayMs = () => {
      return 5000;
    };

    const clearPendingPollTimer = () => {
      if (pendingPollTimerRef.current) {
        clearTimeout(pendingPollTimerRef.current);
        pendingPollTimerRef.current = null;
      }
    };

    const fetchPending = async () => {
      try {
        const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/requests/pending?ts=${Date.now()}`, {
          headers: {
            ...headers,
            "Cache-Control": "no-cache",
            Pragma: "no-cache",
          },
        });
        const list = Array.isArray(res.data?.requests) ? res.data.requests : [];
        pendingErrorNotifiedRef.current = false;
        setSocketError("");
        if (stopped || !list.length) return;
        setRequests((prev) => mergeRequests(list, prev, ignoredBookingIdsRef.current));
      } catch (err) {
        // Keep polling, but surface persistent auth/network failures in UI.
        if (!pendingErrorNotifiedRef.current) {
          const status = Number(err?.response?.status || 0);
          if (status === 401 || status === 403) {
            setStatusMessage("Session expired or invalid vendor login. Please login again.");
          } else {
            setSocketError("Live request sync delayed. Retrying...");
          }
          pendingErrorNotifiedRef.current = true;
        }
      }
    };

    const runPoll = async () => {
      if (stopped) return;
      if (pendingPollInFlightRef.current) {
        clearPendingPollTimer();
        pendingPollTimerRef.current = setTimeout(runPoll, getPollDelayMs());
        return;
      }

      pendingPollInFlightRef.current = true;
      await fetchPending();
      pendingPollInFlightRef.current = false;

      clearPendingPollTimer();
      pendingPollTimerRef.current = setTimeout(runPoll, getPollDelayMs());
    };

    const refreshNow = () => {
      if (stopped) return;
      clearPendingPollTimer();
      runPoll();
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        refreshNow();
      }
    };

    runPoll();
    window.addEventListener("focus", refreshNow);
    window.addEventListener("online", refreshNow);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stopped = true;
      clearPendingPollTimer();
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("online", refreshNow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [token, vendorOnline]);

  const acceptRide = async (bookingId, silent = false) => {
    if (!bookingId) return;
    ignoredBookingIdsRef.current.set(String(bookingId), Date.now() + 2 * 60 * 1000);
    setActioningById((prev) => ({ ...prev, [bookingId]: true }));
    try {
      const fallbackVehicle = vehicles.find((v) => v?.isActive !== false && (v?._id || v?.id));
      const vehicleIdForAccept = String(activeVehicleId || fallbackVehicle?._id || fallbackVehicle?.id || "").trim();
      const body = vehicleIdForAccept ? { vehicleId: vehicleIdForAccept } : {};
      await axios.post(`${API_BASE_URL}/api/v1/vendor/rides/${bookingId}/accept`, body, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
      if (!compact) {
        navigate("/vendor/active");
      }
      if (!silent) alert("Ride accepted");
    } catch (err) {
      // In occasional race/network cases, accept can succeed server-side but response fails client-side.
      try {
        const probe = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/active`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const activeBookingId = String(probe.data?.ride?.bookingId || "");
        if (activeBookingId && activeBookingId === String(bookingId)) {
          setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
          if (!compact) {
            navigate("/vendor/active");
          }
          if (!silent) alert("Ride accepted");
          return;
        }
      } catch {
        // Fall back to original error handling.
      }

      const message = err?.response?.data?.message || "Unable to accept ride";
      const status = Number(err?.response?.status || 0);
      if (status === 404 || status === 409) {
        setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
        return;
      }
      if (String(message).toLowerCase().includes("already assigned")) {
        setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
        if (!silent) alert("Ride was already accepted by another driver.");
      } else {
        alert(message);
      }
    } finally {
      setActioningById((prev) => {
        const next = { ...prev };
        delete next[bookingId];
        return next;
      });
    }
  };

  const rejectRide = async (bookingId) => {
    if (!bookingId) return;
    ignoredBookingIdsRef.current.set(String(bookingId), Date.now() + 2 * 60 * 1000);
    setActioningById((prev) => ({ ...prev, [bookingId]: true }));
    try {
      await axios.post(`${API_BASE_URL}/api/v1/vendor/rides/${bookingId}/reject`, {}, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
    } catch (err) {
      const status = Number(err?.response?.status || 0);
      if (status === 404 || status === 409 || status === 400) {
        setRequests((prev) => prev.filter((r) => r.bookingId !== bookingId));
      } else {
        alert(err?.response?.data?.message || "Unable to reject ride");
      }
    } finally {
      setActioningById((prev) => {
        const next = { ...prev };
        delete next[bookingId];
        return next;
      });
    }
  };

  const sendLocation = (silent = false) => {
    if (!socketRef.current) return;
    if (!navigator.geolocation) {
      setLocationState("error");
      if (!silent) {
        alert("Geolocation not supported");
      }
      return;
    }
    setLocationState("sending");
    navigator.geolocation.getCurrentPosition((pos) => {
      const coords = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      socketRef.current.emit("location_update", coords);
      // Also persist via REST to keep server-side lookup in sync.
      axios.patch(`${API_BASE_URL}/api/v1/vendor/location`, coords, {
        headers: { Authorization: `Bearer ${token}` },
      }).then(() => {
        setLocationState("sent");
        setTimeout(() => setLocationState("idle"), 3000);
      }).catch(() => {
        setLocationState("error");
      });
    }, (err) => {
      setLocationState("error");
      if (!silent) {
        alert(err?.message || "Unable to fetch location");
      }
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  };

  useEffect(() => {
    if (!vendorOnline) return;
    const timer = setInterval(() => {
      sendLocation(true);
    }, 20000);
    return () => clearInterval(timer);
  }, [vendorOnline]);

  useEffect(() => {
    if (typeof externalVendorOnline === "boolean") {
      setVendorOnline(externalVendorOnline);
      emitAvailabilityState(externalVendorOnline ? "online" : "offline");
    }
  }, [externalVendorOnline]);

  const isGoingOnline = onlineSyncing && availabilityPhase === "going-online";
  const isGoingOffline = onlineSyncing && availabilityPhase === "going-offline";
  const onlineButtonLabel = isGoingOnline ? "Going online..." : vendorOnline ? "Online" : "Go Online";
  const offlineButtonLabel = isGoingOffline ? "Going offline..." : "Go Offline";

  useEffect(() => {
    // Clear stale validation banners after online state recovers/restores.
    if (vendorOnline && ONLINE_GATE_MESSAGE.test(String(statusMessage || ""))) {
      setStatusMessage("");
    }
  }, [vendorOnline, statusMessage]);

  const shouldShowStatusMessage = statusMessage && (!vendorOnline || !ONLINE_GATE_MESSAGE.test(String(statusMessage || "")));

  const requestList = (
    <div className="vendor-list" style={{ marginTop: 12 }}>
      {requests.length === 0 && (
        <div className="vendor-list-item">
          <div>
            <strong>No requests yet</strong>
            <div className="vendor-muted">Stay online and share location to get nearby rides.</div>
          </div>
        </div>
      )}

      {requests.map((req) => {
        const expiresIn = req.expiresAt ? Math.max(0, Math.ceil((req.expiresAt - Date.now()) / 1000)) : 0;
        const totalMs = Math.max(1000, (req.expiresInSec || 30) * 1000);
        const remainingMs = req.expiresAt ? Math.max(0, req.expiresAt - Date.now()) : totalMs;
        const percent = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
        return (
          <div key={req.bookingId} className="vendor-list-item request-card">
            <div>
              <strong>{req.pickup}</strong>
              <div className="vendor-muted">→ {req.drop}</div>
              <div className="vendor-muted">Fare: ₹{req.fare} · Distance: {req.distanceKm} km · ETA: {req.etaMinutes} min</div>
              <div className="timer-row">
                <div className="timer-bar"><div className="timer-fill" style={{ width: `${percent}%` }} /></div>
                <span className="vendor-muted">{expiresIn}s left</span>
              </div>
            </div>
            <div className="vendor-actions">
              <button
                className="vendor-button"
                type="button"
                onClick={() => acceptRide(req.bookingId)}
                disabled={(req.expiresAt && req.expiresAt <= Date.now()) || !!actioningById[req.bookingId]}
              >
                {actioningById[req.bookingId] ? "Accepting..." : "Accept"}
              </button>
              <button
                className="vendor-button secondary"
                type="button"
                onClick={() => rejectRide(req.bookingId)}
                disabled={!!actioningById[req.bookingId]}
              >
                {actioningById[req.bookingId] ? "Working..." : "Reject"}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );

  if (compact) {
    return (
      <div className="vendor-card">
        <div className="vendor-flex between">
          <div>
            <h4 style={{ margin: 0 }}>Live requests</h4>
            <p className="vendor-muted">Accept/reject incoming rides.</p>
          </div>
          <button
            className={`vendor-button secondary ${locationState === "sending" ? "state-location-sending" : ""} ${locationState === "sent" ? "state-location-sent" : ""} ${locationState === "error" ? "state-location-error" : ""}`}
            type="button"
            onClick={() => sendLocation(false)}
          >
            {locationState === "sending" ? "Sending..." : locationState === "sent" ? "Location sent" : "Send location"}
          </button>
        </div>

        {!vendorOnline && (
          <div className="vendor-alert">
            You are offline. Turn online to receive ride requests.
          </div>
        )}
        {shouldShowStatusMessage && <div className="vendor-alert">{statusMessage}</div>}
        {socketError && <div className="vendor-alert">{socketError}</div>}

        <label className="vendor-toggle" style={{ marginTop: 10, opacity: autoAcceptAllowed ? 1 : 0.5 }}>
          <input
            type="checkbox"
            checked={autoAccept}
            disabled={!autoAcceptAllowed}
            onChange={(e) => {
              if (!autoAcceptAllowed) return;
              setAutoAccept(e.target.checked);
              autoAcceptRef.current = e.target.checked;
            }}
          />
          <span>{autoAcceptAllowed ? "Auto-accept nearest rides" : "Auto-accept disabled by admin"}</span>
        </label>

        <div className="vendor-actions" style={{ marginTop: 10 }}>
          <button
            className={`vendor-button ${vendorOnline ? "state-online-active" : ""} ${isGoingOnline ? "state-online-syncing" : ""}`}
            type="button"
            onClick={goOnline}
            disabled={vendorOnline || onlineSyncing}
          >
            {isGoingOnline && <span className="availability-spinner" aria-hidden="true" />}
            <span>{onlineButtonLabel}</span>
          </button>
          <button
            className={`vendor-button secondary ${!vendorOnline ? "state-offline-active" : ""} ${isGoingOffline ? "state-offline-syncing" : ""}`}
            type="button"
            onClick={goOffline}
            disabled={!vendorOnline || onlineSyncing}
          >
            {isGoingOffline && <span className="availability-spinner" aria-hidden="true" />}
            <span>{offlineButtonLabel}</span>
          </button>
        </div>

        {requestList}
      </div>
    );
  }

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <h3>Live ride requests</h3>
        <p className="vendor-muted">Accept or reject incoming rides.</p>

        {!vendorOnline && (
          <div className="vendor-alert">
            You are offline. Turn online to receive ride requests.
          </div>
        )}
        {shouldShowStatusMessage && <div className="vendor-alert">{statusMessage}</div>}
        {socketError && <div className="vendor-alert">{socketError}</div>}

        <label className="vendor-toggle" style={{ marginTop: 10, opacity: autoAcceptAllowed ? 1 : 0.5 }}>
          <input
            type="checkbox"
            checked={autoAccept}
            disabled={!autoAcceptAllowed}
            onChange={(e) => {
              if (!autoAcceptAllowed) return;
              setAutoAccept(e.target.checked);
              autoAcceptRef.current = e.target.checked;
            }}
          />
          <span>{autoAcceptAllowed ? "Auto-accept nearest rides" : "Auto-accept disabled by admin"}</span>
        </label>

        <div className="vendor-actions" style={{ marginTop: 10 }}>
          <button
            className={`vendor-button ${vendorOnline ? "state-online-active" : ""} ${isGoingOnline ? "state-online-syncing" : ""}`}
            type="button"
            onClick={goOnline}
            disabled={vendorOnline || onlineSyncing}
          >
            {isGoingOnline && <span className="availability-spinner" aria-hidden="true" />}
            <span>{onlineButtonLabel}</span>
          </button>
          <button
            className={`vendor-button secondary ${!vendorOnline ? "state-offline-active" : ""} ${isGoingOffline ? "state-offline-syncing" : ""}`}
            type="button"
            onClick={goOffline}
            disabled={!vendorOnline || onlineSyncing}
          >
            {isGoingOffline && <span className="availability-spinner" aria-hidden="true" />}
            <span>{offlineButtonLabel}</span>
          </button>
          <button
            className={`vendor-button secondary ${locationState === "sending" ? "state-location-sending" : ""} ${locationState === "sent" ? "state-location-sent" : ""} ${locationState === "error" ? "state-location-error" : ""}`}
            type="button"
            onClick={() => sendLocation(false)}
          >
            {locationState === "sending" ? "Sending location..." : locationState === "sent" ? "Location sent" : "Send current location"}
          </button>
        </div>

        {requestList}
      </div>

        <div className="vendor-card">
          <h3>How this works</h3>
          <p className="vendor-muted">Requests are pushed via Socket.IO. Send your location so dispatch can find you for nearest-driver logic.</p>
          <div className="vendor-list">
            <div className="vendor-list-item">
              <div>
                <strong>driver_online</strong>
                <div className="vendor-muted">Set via availability toggle</div>
              </div>
              <span className="vendor-badge">status</span>
            </div>
            <div className="vendor-list-item">
              <div>
                <strong>location_update</strong>
                <div className="vendor-muted">Sent when you share location</div>
              </div>
              <span className="vendor-badge">live</span>
            </div>
            <div className="vendor-list-item">
              <div>
                <strong>ride_request</strong>
                <div className="vendor-muted">Accept or reject from here</div>
              </div>
              <span className="vendor-badge success">ready</span>
            </div>
          </div>
        </div>
    </div>
  );
};

export default VendorRequests;
