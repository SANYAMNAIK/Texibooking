import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { io } from "socket.io-client";
import { useNavigate } from "react-router-dom";
import { MapContainer, TileLayer, Marker, Popup, CircleMarker } from "react-leaflet";
import L from "leaflet";
import { FiMapPin, FiUsers, FiTruck, FiActivity, FiDollarSign } from "react-icons/fi";
import "leaflet/dist/leaflet.css";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const DASHBOARD_LIST_LIMIT = 20;
const LIVE_POLL_VISIBLE_MS = 15000;
const LIVE_POLL_HIDDEN_MS = 30000;

const AdminDashboard = () => {
  const [summary, setSummary] = useState(null);
  const [rides, setRides] = useState([]);
  const [payments, setPayments] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [range, setRange] = useState("7d");
  const [liveDrivers, setLiveDrivers] = useState([]);
  const [liveRides, setLiveRides] = useState([]);
  const [hotspots, setHotspots] = useState([]);
  const [socketError, setSocketError] = useState("");
  const driverBehavior = useMemo(() => {
    const completedRides = rides.filter((r) => r.status === "completed");
    const totalRides = rides.length || 1;
    const completionRate = Math.round((completedRides.length / totalRides) * 100);
    const avgRating = drivers.length ? (drivers.reduce((sum, d) => sum + (d.rating || 0), 0) / drivers.length).toFixed(1) : "N/A";
    const onlineDrivers = liveDrivers.length;
    const cancelledRides = rides.filter((r) => r.status === "cancelled").length;
    return { completionRate, avgRating, onlineDrivers, cancelledRides };
  }, [rides, drivers, liveDrivers]);

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const navigate = useNavigate();

  const headers = useMemo(() => token ? { Authorization: `Bearer ${token}` } : {}, [token]);

  useEffect(() => {
    const fetchData = async () => {
      if (!token) {
        setError("Missing admin token. Please log in again.");
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const [summaryRes, ridesRes, paymentsRes, driversRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/v1/admin/dashboard/summary`, { headers, params: { range } }),
          axios.get(`${API_BASE_URL}/api/v1/admin/rides`, { headers, params: { page: 1, limit: DASHBOARD_LIST_LIMIT } }),
          axios.get(`${API_BASE_URL}/api/v1/admin/payments`, { headers, params: { page: 1, limit: DASHBOARD_LIST_LIMIT } }),
          axios.get(`${API_BASE_URL}/api/v1/admin/drivers`, { headers, params: { page: 1, limit: DASHBOARD_LIST_LIMIT } }),
        ]);

        setSummary(summaryRes.data);
        setRides(ridesRes.data?.rides || []);
        setPayments(paymentsRes.data?.payments || []);
        setDrivers(driversRes.data?.drivers || []);
        setError("");
      } catch (err) {
        setError(err?.response?.data?.message || "Failed to load dashboard");
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [token, headers, range]);

  useEffect(() => {
    if (!token) return;

    let timerId = null;
    let stopped = false;

    const getPollMs = () => {
      if (typeof document !== "undefined" && document.hidden) return LIVE_POLL_HIDDEN_MS;
      return LIVE_POLL_VISIBLE_MS;
    };

    const fetchLive = async () => {
      try {
        const res = await axios.get(`${API_BASE_URL}/api/v1/admin/rides/live`, { headers });
        const driverLocations = res.data?.driverLocations || [];
        const liveHotspots = res.data?.hotspots || [];
        setHotspots(liveHotspots);
        if (Array.isArray(driverLocations) && driverLocations.length) {
          setLiveDrivers(driverLocations.map((d) => ({ ...d, lat: Number(d.lat), lon: Number(d.lon) })));
        }
        const activeStatuses = new Set(["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);
        const ridePoints = (res.data?.rides || [])
          .filter((row) => row?.ride && activeStatuses.has(row.ride.status))
          .map((row) => ({ bookingId: row.ride.bookingId, lat: row.ride.fromLat, lon: row.ride.fromLon, status: row.ride.status, updatedAt: row.ride.bookedAt }));
        if (ridePoints.length) setLiveRides(ridePoints);
      } catch {
        // ignore transient errors
      }
    };

    const scheduleNext = () => {
      if (stopped) return;
      if (timerId) clearTimeout(timerId);
      timerId = setTimeout(runFetch, getPollMs());
    };

    const runFetch = async () => {
      if (stopped) return;
      await fetchLive();
      scheduleNext();
    };

    const refreshNow = () => {
      if (stopped) return;
      if (timerId) clearTimeout(timerId);
      runFetch();
    };

    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        refreshNow();
      }
    };

    runFetch();
    window.addEventListener("focus", refreshNow);
    window.addEventListener("online", refreshNow);
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      stopped = true;
      if (timerId) clearTimeout(timerId);
      window.removeEventListener("focus", refreshNow);
      window.removeEventListener("online", refreshNow);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [token, headers]);

  useEffect(() => {
    if (!token) return;

    // Fix default marker icons for Leaflet when bundled
    const DefaultIcon = L.icon({
      iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
      shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
      iconAnchor: [12, 41],
    });
    L.Marker.prototype.options.icon = DefaultIcon;

    const socket = io(API_BASE_URL, {
      auth: { token },
      transports: ["websocket"],
    });

    socket.on("connect_error", (err) => setSocketError(err.message || "Socket error"));
    socket.on("driver_location", (payload) => {
      setLiveDrivers((prev) => {
        const map = new Map(prev.map((d) => [d.vendorId, d]));
        map.set(payload.vendorId, { ...payload });
        return Array.from(map.values());
      });
    });

    socket.on("ride_status", (payload = {}) => {
      const { bookingId } = payload;
      if (!bookingId) return;

      setRides((prev) => {
        const index = prev.findIndex((r) => r.bookingId === bookingId);
        const merged = index >= 0 ? { ...prev[index], ...payload } : { ...payload };
        const next = [...prev];
        if (index >= 0) {
          next[index] = merged;
        } else {
          next.unshift(merged);
        }
        return next.slice(0, 200);
      });

      setLiveRides((prev) => {
        const activeStatuses = ["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"];
        const isActive = activeStatuses.includes(payload.status);
        const point = payload.currentPosition || payload.from || null;

        if (!isActive) {
          return prev.filter((ride) => ride.bookingId !== bookingId);
        }

        if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon)) {
          return prev;
        }

        const map = new Map(prev.map((r) => [r.bookingId, r]));
        map.set(bookingId, {
          bookingId,
          lat: Number(point.lat),
          lon: Number(point.lon),
          status: payload.status,
          updatedAt: new Date().toISOString(),
        });
        return Array.from(map.values());
      });
    });

    return () => {
      socket.disconnect();
    };
  }, [token]);

  const formatNumber = (value) => (value === null || value === undefined ? "-" : Number(value).toLocaleString());
  const formatCurrency = (value) => (value === null || value === undefined ? "-" : `Rs ${Number(value).toLocaleString("en-IN")}`);

  const rideStatusCounts = useMemo(() => {
    const counts = { active: 0, completed: 0, other: 0 };
    rides.forEach((ride) => {
      if (ride.status === "completed") counts.completed += 1;
      else if (["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"].includes(ride.status)) counts.active += 1;
      else counts.other += 1;
    });
    return counts;
  }, [rides]);

  const rangeLabel = summary?.period?.range || range;

  const kpis = [
    { label: "Total Users", value: formatNumber(summary?.totals?.totalUsers), icon: <FiUsers />, route: "/admin/users" },
    { label: "Total Drivers", value: formatNumber(summary?.totals?.totalDrivers), icon: <FiTruck />, route: "/admin/drivers" },
    { label: "Active Rides", value: formatNumber(summary?.totals?.activeRides), icon: <FiActivity />, route: "/admin/rides" },
    { label: `${rangeLabel.toUpperCase()} Earnings`, value: formatCurrency(summary?.period?.earnings ?? summary?.earnings?.today), icon: <FiDollarSign />, route: "/admin/payments" },
  ];

  const activeDrivers = liveDrivers.length > 0 ? liveDrivers : (summary?.activeDrivers || []);
  const pendingDrivers = drivers.filter((d) => (d.kycStatus || "").toLowerCase() !== "approved").slice(0, 4);
  const latestPayments = payments.slice(0, 4);

  const driverKyc = summary?.drivers?.kyc || {};
  const onlineCount = summary?.drivers?.online || summary?.totals?.driversOnline || 0;
  const commissionRate = summary?.earnings?.commissionRate || 0;

  const ridesSeries = summary?.charts?.ridesPerDay || [];
  const revenueSeries = summary?.charts?.revenuePerDay || [];
  const maxRides = Math.max(1, ...ridesSeries.map((d) => d.rides));
  const maxRevenue = Math.max(1, ...revenueSeries.map((d) => d.earnings));
  const hasMapData = activeDrivers.length > 0 || liveRides.length > 0 || hotspots.length > 0;
  const mapCenterSource = activeDrivers[0] || liveRides[0] || hotspots[0] || { lat: 20.59, lon: 78.96 };

  return (
    <div className="admin-dashboard">
      {error && <div className="admin-card" style={{ border: "1px solid #c0392b" }}>{error}</div>}

      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h4 style={{ margin: 0 }}>Dashboard</h4>
          <span className="muted">Overview of the system</span>
        </div>
        <div className="filter-row">
          {["today", "7d", "30d"].map((opt) => (
            <button key={opt} className={range === opt ? "active" : ""} onClick={() => setRange(opt)}>
              {opt === "today" ? "Today" : opt === "7d" ? "Last 7 days" : "Last 30 days"}
            </button>
          ))}
        </div>
      </div>

      <div className="admin-grid">
        {kpis.map((item) => (
          <div key={item.label} className="admin-card kpi" style={{ cursor: item.route ? "pointer" : "default" }} onClick={() => item.route && navigate(item.route)}>
            <div className="kpi-icon">{item.icon}</div>
            <div>
              <p className="muted">{item.label}</p>
              <h3>{loading ? "..." : item.value}</h3>
            </div>
          </div>
        ))}
      </div>

      <div className="admin-panels">
        <div className="admin-card map-card" style={{ minHeight: 320 }}>
          <div className="card-head">
            <h4>Live Activity Map</h4>
            <span className="muted">Drivers updating via sockets</span>
          </div>
          {socketError && <div className="tag" style={{ background: "#c0392b" }}>{socketError}</div>}
          {loading ? (
            <div className="map-placeholder"><p>Loading driver locations...</p></div>
          ) : !hasMapData ? (
            <div className="map-placeholder"><p>No live activity reported</p></div>
          ) : (
            <MapContainer center={[mapCenterSource.lat || 20.59, mapCenterSource.lon || 78.96]} zoom={12} style={{ height: 280, borderRadius: 12 }}>
              <TileLayer
                attribution="&copy; OpenStreetMap contributors"
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              {activeDrivers.map((driver) => (
                Number.isFinite(driver.lat) && Number.isFinite(driver.lon) ? (
                  <Marker key={driver.vendorId} position={[driver.lat, driver.lon]}>
                    <Popup>
                      <div>
                        <strong>Driver {driver.vendorId}</strong><br />
                        {driver.lat.toFixed(4)}, {driver.lon.toFixed(4)}<br />
                        Updated: {new Date(driver.updatedAt).toLocaleTimeString()}
                      </div>
                    </Popup>
                  </Marker>
                ) : null
              ))}
              {liveRides.map((ride) => (
                Number.isFinite(ride.lat) && Number.isFinite(ride.lon) ? (
                  <CircleMarker
                    key={ride.bookingId}
                    center={[ride.lat, ride.lon]}
                    radius={8}
                    pathOptions={{ color: "#c0392b", weight: 2, fillOpacity: 0.6 }}
                  >
                    <Popup>
                      <div>
                        <strong>Ride {ride.bookingId}</strong><br />
                        Status: {ride.status || "-"}<br />
                        {ride.lat.toFixed(4)}, {ride.lon.toFixed(4)}<br />
                        Updated: {new Date(ride.updatedAt).toLocaleTimeString()}
                      </div>
                    </Popup>
                  </CircleMarker>
                ) : null
              ))}
              {hotspots.map((hs, idx) => (
                Number.isFinite(hs.lat) && Number.isFinite(hs.lon) ? (
                  <CircleMarker
                    key={`hs_${idx}`}
                    center={[hs.lat, hs.lon]}
                    radius={6 + Math.min(20, (hs.count || 1))}
                    pathOptions={{ color: "#f39c12", weight: 2, fillOpacity: 0.35 }}
                  >
                    <Popup>
                      <div>
                        <strong>Hotspot</strong><br />
                        Count: {hs.count || 0}
                      </div>
                    </Popup>
                  </CircleMarker>
                ) : null
              ))}
            </MapContainer>
          )}
        </div>

        <div className="admin-card pie-card">
          <div className="card-head">
            <h4>Ride & Driver Status</h4>
            <span className="muted">Split by state</span>
          </div>
          <div className="pie-list">
            {[{ label: "Completed rides", value: rideStatusCounts.completed, color: "#1f9d55" }, { label: "Active rides", value: rideStatusCounts.active, color: "#1f4b99" }, { label: "Other rides", value: rideStatusCounts.other, color: "#c0392b" }].map((item) => (
              <div key={item.label} className="pie-row">
                <span className="dot" style={{ backgroundColor: item.color }} />
                <span>{item.label}</span>
                <strong>{loading ? "..." : item.value}</strong>
              </div>
            ))}
            <div className="pie-row">
              <span className="dot" style={{ backgroundColor: "#7cc4ff" }} />
              <span>Drivers online</span>
              <strong>{loading ? "..." : formatNumber(onlineCount)}</strong>
            </div>
            <div className="pie-row">
              <span className="dot" style={{ backgroundColor: "#f1c40f" }} />
              <span>KYC pending</span>
              <strong>{loading ? "..." : formatNumber(driverKyc.pending || 0)}</strong>
            </div>
            <div className="pie-row">
              <span className="dot" style={{ backgroundColor: "#1f9d55" }} />
              <span>KYC approved</span>
              <strong>{loading ? "..." : formatNumber(driverKyc.approved || 0)}</strong>
            </div>
          </div>
        </div>
      </div>

      <div className="admin-columns">
        <div className="admin-card">
          <div className="card-head">
            <h4>Driver Approvals</h4>
            <span className="muted">Pending vendor documents</span>
          </div>
          <div className="list">
            {loading ? (
              <p className="muted">Loading drivers...</p>
            ) : pendingDrivers.length === 0 ? (
              <p className="muted">No pending approvals</p>
            ) : (
              pendingDrivers.map((driver) => (
                <div key={driver._id || driver.email} className="list-row">
                  <div>
                    <p>{driver.firstName} {driver.lastName}</p>
                    <small className="muted">{driver.email}</small>
                  </div>
                  <div className="actions">
                    <span className="tag">{driver.kycStatus || "pending"}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div className="admin-card">
          <div className="card-head">
            <h4>Recent Payments</h4>
            <span className="muted">Last 4 payment events</span>
          </div>
          <div className="list">
            {loading ? (
              <p className="muted">Loading payments...</p>
            ) : latestPayments.length === 0 ? (
              <p className="muted">No payments yet</p>
            ) : (
              latestPayments.map((payment) => (
                <div key={payment.bookingId} className="list-row">
                  <div>
                    <p>Booking {payment.bookingId}</p>
                    <small className="muted">{payment.method || "-"}</small>
                  </div>
                  <div className="actions">
                    <span className="tag">{payment.status}</span>
                    <strong>{formatCurrency(payment.amount)}</strong>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Earnings breakdown</h4>
          <span className="muted">Commission vs payouts</span>
        </div>
        <div className="list">
          <div className="list-row">
            <div>
              <p>Range earnings ({rangeLabel})</p>
              <small className="muted">Commission rate {Math.round(commissionRate * 100)}%</small>
            </div>
            <div className="actions">
              <strong>{formatCurrency(summary?.period?.earnings)}</strong>
            </div>
          </div>
          <div className="list-row">
            <div>
              <p>Commission</p>
              <small className="muted">Admin share</small>
            </div>
            <div className="actions">
              <strong>{formatCurrency(summary?.period?.commission)}</strong>
            </div>
          </div>
          <div className="list-row">
            <div>
              <p>Payout</p>
              <small className="muted">Driver share</small>
            </div>
            <div className="actions">
              <strong>{formatCurrency(summary?.period?.payout)}</strong>
            </div>
          </div>
        </div>
      </div>

      <div className="admin-card chart-card">
        <div className="card-head">
          <h4>Trends</h4>
          <span className="muted">Rides and revenue by day</span>
        </div>
        <div className="chart-row">
          <div className="bar-chart">
            <div className="bar-label"><span>Rides per day</span><span className="muted">Range: {rangeLabel}</span></div>
            {ridesSeries.length === 0 ? <p className="muted">No rides in this range</p> : ridesSeries.map((d) => (
              <div key={d.date}>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${Math.max(5, (d.rides / maxRides) * 100)}%` }} />
                </div>
                <div className="bar-label"><span>{d.date}</span><span>{d.rides} rides</span></div>
              </div>
            ))}
          </div>
          <div className="bar-chart">
            <div className="bar-label"><span>Revenue per day</span><span className="muted">Range: {rangeLabel}</span></div>
            {revenueSeries.length === 0 ? <p className="muted">No revenue in this range</p> : revenueSeries.map((d) => (
              <div key={d.date}>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${Math.max(5, (d.earnings / maxRevenue) * 100)}%` }} />
                </div>
                <div className="bar-label"><span>{d.date}</span><span>{formatCurrency(d.earnings)}</span></div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="admin-card">
        <div className="card-head">
          <h4>Platform metrics</h4>
          <span className="muted">Real-time operational stats</span>
        </div>
        <div className="driver-behavior-grid">
          <div className="driver-behavior-card">
            <small className="muted">Ride completion rate</small>
            <strong>{driverBehavior.completionRate}%</strong>
          </div>
          <div className="driver-behavior-card">
            <small className="muted">Avg driver rating</small>
            <strong>{driverBehavior.avgRating}</strong>
          </div>
          <div className="driver-behavior-card">
            <small className="muted">Online drivers</small>
            <strong>{driverBehavior.onlineDrivers}</strong>
          </div>
          <div className="driver-behavior-card">
            <small className="muted">Cancelled rides</small>
            <strong>{driverBehavior.cancelledRides}</strong>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdminDashboard;
