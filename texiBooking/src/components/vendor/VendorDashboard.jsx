import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { Link } from "react-router-dom";
import { useNavigate } from "react-router-dom";
import VendorRequests from "./VendorRequests";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const ONLINE_PREF_KEY = "vendor_online_preferred";

const toNumber = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const formatAmount = (value, digits = 0) => toNumber(value).toFixed(digits);
const resolveId = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "object") return String(value?._id || value?.id || "").trim();
  return String(value).trim();
};

const VendorDashboard = () => {
  const [stats, setStats] = useState({
    earningsToday: 0,
    earningsWeek: 0,
    earningsMonth: 0,
    tripsToday: 0,
    tripsWeek: 0,
    kycStatus: "not_submitted",
    isOnline: false,
    activeVehicleId: "",
    wallet: 0,
    payoutBalance: 0,
  });
  const [, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState("");
  const [availabilityPhase, setAvailabilityPhase] = useState("offline");
  const [supportMessage, setSupportMessage] = useState("");
  const [supportFeed, setSupportFeed] = useState([
    { from: "Support", text: "Upload RC scan for faster approval", ts: Date.now() - 600000 },
    { from: "You", text: "Noted, uploading today", ts: Date.now() - 300000 },
  ]);
  const [heatZones] = useState([
    { name: "Cyber City", demand: 92 },
    { name: "Airport T3", demand: 88 },
    { name: "Huda City Centre", demand: 76 },
    { name: "MG Road", demand: 64 },
  ]);
  const [incentives] = useState([
    { label: "Peak trips", done: 12, target: 15 },
    { label: "Acceptance", done: 94, target: 95 },
    { label: "Cancellation", done: 3, target: 5, inverse: true },
  ]);
  const [bonuses] = useState([
    { label: "Weekly bonus", amount: 800, unlocked: true },
    { label: "Streak bonus", amount: 300, unlocked: false },
  ]);
  const [tripStats] = useState({
    distanceToday: 86,
    timeOnline: 6.4,
    longestRideKm: 24,
    avgRideMin: 18,
  });
  const [docAlerts] = useState([
    { label: "RC expires in 12 days", severity: "warning" },
    { label: "Insurance expires in 25 days", severity: "info" },
  ]);
  const [cancelReasons] = useState([
    { reason: "Long ETA", count: 3 },
    { reason: "Wrong pickup", count: 1 },
    { reason: "User no-show", count: 2 },
  ]);
  const [aiSuggestions] = useState([
    "Stay near Cyber City 6-8 PM for 1.3x surge",
    "Airport to Sector 29 rides trending, set destination there",
    "Accept 3 more trips to unlock ₹150 streak bonus",
  ]);
  const [performance] = useState({ rank: 18, percentile: 92, score: 88 });
  const token = localStorage.getItem("token");
  const navigate = useNavigate();

  const fetchOverview = async () => {
    if (!token) return;
    setLoading(true);
    setStatusMsg("");
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [meRes, earningsRes, kycRes] = await Promise.all([
        axios.get(`${API_BASE_URL}/api/v1/vendor/me`, { headers }),
        axios.get(`${API_BASE_URL}/api/v1/vendor/earnings/summary`, { headers }),
        axios.get(`${API_BASE_URL}/api/v1/vendor/kyc/status`, { headers }),
      ]);

      const vendor = meRes.data?.vendor || {};
      const earnings = earningsRes.data?.earnings || {};
      const freshKycStatus = String(kycRes.data?.kycStatus || vendor.kycStatus || "not_submitted");

      const payload = {
        earningsToday: Number(earnings.today || 0),
        earningsWeek: Number(earnings.week || 0),
        earningsMonth: Number(earnings.month || 0),
        tripsToday: Number(earnings.ridesToday || 0),
        tripsWeek: Number(earnings.ridesWeek || 0),
        kycStatus: freshKycStatus,
        isOnline: !!vendor.isOnline,
        activeVehicleId: resolveId(vendor.activeVehicleId),
        wallet: Number(earnings.walletBalance || 0),
        payoutBalance: Number(earnings.payoutBalance || 0),
      };

      setStats((prev) => ({
        ...prev,
        ...payload,
        kycStatus: payload.kycStatus || prev.kycStatus,
        isOnline: !!payload.isOnline,
        activeVehicleId: payload.activeVehicleId || prev.activeVehicleId,
      }));
      setAvailabilityPhase(payload.isOnline ? "online" : "offline");
      localStorage.setItem(ONLINE_PREF_KEY, payload.isOnline ? "1" : "0");
    } catch (err) {
      setStatusMsg(err?.response?.data?.message || "Unable to load dashboard");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOverview();
    const refresh = () => fetchOverview();
    const onVisible = () => {
      if (!document.hidden) refresh();
    };
    const timer = setInterval(refresh, 10000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleOnline = async () => {
    try {
      setStatusMsg("");
      setAvailabilityPhase("going-online");
      // Keep going offline as an explicit action from Live Requests only.
      const next = true;
      if (stats.isOnline) {
        setAvailabilityPhase("online");
        return;
      }
      const res = await axios.patch(`${API_BASE_URL}/api/v1/vendor/availability`, { isOnline: next }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const effectiveOnline = !!(res.data?.isOnline ?? next);
      setStats((prev) => ({ ...prev, isOnline: effectiveOnline, activeVehicleId: resolveId(res.data?.activeVehicleId) || prev.activeVehicleId }));
      setAvailabilityPhase(effectiveOnline ? "online" : "offline");
      localStorage.setItem(ONLINE_PREF_KEY, effectiveOnline ? "1" : "0");
      if (next) {
        navigator.geolocation?.getCurrentPosition((pos) => {
          axios.patch(`${API_BASE_URL}/api/v1/vendor/location`, { lat: pos.coords.latitude, lon: pos.coords.longitude }, { headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
        });
      }
    } catch (err) {
      setStatusMsg(err?.response?.data?.message || "Unable to update status");
      setAvailabilityPhase(stats.isOnline ? "online" : "offline");
    }
  };

  const statusBadgeClass = (status) => {
    if (status === "approved") return "vendor-badge success";
    if (status === "pending") return "vendor-badge pending";
    if (status === "rejected") return "vendor-badge danger";
    return "vendor-badge";
  };

  const productivity = useMemo(() => {
    const rides = stats.tripsWeek || 0;
    const hours = 35;
    const score = Math.min(100, Math.round((rides / 50) * 100));
    return { rides, hours, score };
  }, [stats.tripsWeek]);

  const onboardingStage = useMemo(() => {
    if (!stats.activeVehicleId) return 1;
    if (stats.kycStatus === "not_submitted") return 2;
    if (stats.kycStatus === "pending") return 3;
    return 4;
  }, [stats.activeVehicleId, stats.kycStatus]);

  const onlineStateLabel = availabilityPhase === "going-online"
    ? "Going online..."
    : availabilityPhase === "going-offline"
      ? "Going offline..."
      : stats.isOnline
        ? "Online"
        : "Offline";

  const onlineStateClass = availabilityPhase === "going-online"
    ? "syncing on"
    : availabilityPhase === "going-offline"
      ? "syncing off"
      : stats.isOnline
        ? "on"
        : "off";

  const onlineStateIcon = availabilityPhase === "going-online"
    ? "⟳"
    : availabilityPhase === "going-offline"
      ? "⟲"
      : stats.isOnline
        ? "✓"
        : "○";

  const sendSupport = () => {
    if (!supportMessage.trim()) return;
    setSupportFeed((prev) => [{ from: "You", text: supportMessage.trim(), ts: Date.now() }, ...prev].slice(0, 30));
    setSupportMessage("");
  };

  return (
    <div className="vendor-panel vendor-dashboard">
      <div className="vendor-dashboard-row vendor-dashboard-row--hero">
        <div className="vendor-card">
          <div className="vendor-onboarding">
            <div className="vendor-onboarding-head">
              <h4>Setup progress</h4>
              <span>Step {onboardingStage} of 4</span>
            </div>
            <div className="vendor-stepper vendor-stepper-modern">
              <button className={`vendor-step-btn vendor-step-btn-modern ${onboardingStage >= 1 ? "done" : ""} ${onboardingStage === 1 ? "current" : ""}`} type="button" onClick={() => navigate("/vendor/vehicles")}>
                <span className="step-count">1</span>
                <span className="step-label">Add vehicle</span>
              </button>
              <button className={`vendor-step-btn vendor-step-btn-modern ${onboardingStage >= 2 ? "done" : ""} ${onboardingStage === 2 ? "current" : ""}`} type="button" onClick={() => navigate("/vendor/kyc")}>
                <span className="step-count">2</span>
                <span className="step-label">Upload docs</span>
              </button>
              <button className={`vendor-step-btn vendor-step-btn-modern ${onboardingStage >= 3 ? "done" : ""} ${onboardingStage === 3 ? "current" : ""}`} type="button" onClick={() => navigate("/vendor/kyc")}>
                <span className="step-count">3</span>
                <span className="step-label">Verification</span>
              </button>
              <button className={`vendor-step-btn vendor-step-btn-modern ${onboardingStage >= 4 ? "done" : ""} ${onboardingStage === 4 ? "current" : ""}`} type="button" onClick={() => navigate("/vendor/earnings")}>
                <span className="step-count">4</span>
                <span className="step-label">Start earning</span>
              </button>
            </div>
          </div>

          <div className="vendor-flex between">
            <div>
              <h3 style={{ margin: 0 }}>Driver dashboard</h3>
              <p className="vendor-muted">Live status, earnings, and quick actions.</p>
            </div>
            <label className={`online-toggle ${onlineStateClass}`}>
              <input type="checkbox" checked={stats.isOnline} onChange={toggleOnline} disabled={stats.isOnline || availabilityPhase === "going-online"} />
              <span className="online-toggle-icon" aria-hidden="true">{onlineStateIcon}</span>
              <span>{onlineStateLabel}</span>
            </label>
          </div>

          {stats.isOnline && (
            <p className="vendor-muted" style={{ marginTop: 6 }}>
              To go offline, use the Go Offline button in Live Requests.
            </p>
          )}

          {statusMsg && <div className="vendor-alert">{statusMsg}</div>}

          <div className="vendor-grid">
            <div className="vendor-stat-card">
              <small>Earnings Today</small>
              <strong>₹{formatAmount(stats.earningsToday)}</strong>
              <small>This week ₹{formatAmount(stats.earningsWeek)}</small>
            </div>
            <div className="vendor-stat-card">
              <small>Wallet balance</small>
              <strong>₹{formatAmount(stats.wallet)}</strong>
              <small>Payout ready ₹{formatAmount(stats.payoutBalance)}</small>
            </div>
            <div className="vendor-stat-card">
              <small>Trips</small>
              <strong>{stats.tripsToday || 0} today</strong>
              <small>Week: {stats.tripsWeek || 0}</small>
            </div>
          </div>

          <div className="vendor-grid" style={{ marginTop: 12 }}>
            <div className="vendor-card">
              <h4 style={{ margin: 0 }}>KYC & vehicle</h4>
              <div className="vendor-list" style={{ marginTop: 8 }}>
                <div className="vendor-list-item">
                  <div>
                    <strong>KYC status</strong>
                    <div className="vendor-muted">Submit docs to stay eligible.</div>
                  </div>
                  <span className={statusBadgeClass(stats.kycStatus)}>{stats.kycStatus}</span>
                </div>
                <div className="vendor-list-item">
                  <div>
                    <strong>Availability</strong>
                    <div className="vendor-muted">Toggle online when ready.</div>
                  </div>
                  <span className={stats.isOnline ? "vendor-badge success" : "vendor-badge pending"}>{stats.isOnline ? "Online" : "Offline"}</span>
                </div>
              </div>
              <div className="vendor-actions">
                <Link className="vendor-button" to="/vendor/kyc">Manage KYC</Link>
                <Link className="vendor-button secondary" to="/vendor/vehicles">Vehicles</Link>
                <Link className="vendor-button secondary" to="/vendor/availability">Availability</Link>
              </div>
            </div>

            <div className="vendor-card">
              <h4 style={{ margin: 0 }}>Productivity</h4>
              <p className="vendor-muted">Keep acceptance high to boost earnings.</p>
              <div className="progress-wrap">
                <div className="progress-bar">
                  <div className="progress-fill" style={{ width: `${productivity.score}%` }} />
                </div>
                <div className="vendor-muted">{productivity.rides} rides / {productivity.hours} hrs on road</div>
              </div>
              <div className="vendor-pill-row">
                <span className="vendor-chip">Acceptance 94%</span>
                <span className="vendor-chip">Cancellation 3%</span>
                <span className="vendor-chip">Rating 4.8</span>
              </div>
            </div>
          </div>
        </div>

        <div className="vendor-card">
          <div className="vendor-flex between">
            <div>
              <h4 style={{ margin: 0 }}>Live requests</h4>
              <p className="vendor-muted">Accept/reject with a countdown.</p>
            </div>
            <Link className="vendor-button secondary" to="/vendor/requests">Open requests</Link>
          </div>
            <VendorRequests
              compact
              externalVendorOnline={stats.isOnline}
              onAvailabilityChange={(isOnline, activeVehicleId = "") => {
                setStats((prev) => ({
                  ...prev,
                  isOnline: !!isOnline,
                  activeVehicleId: resolveId(activeVehicleId) || prev.activeVehicleId,
                }));
                setAvailabilityPhase(isOnline ? "online" : "offline");
                localStorage.setItem(ONLINE_PREF_KEY, isOnline ? "1" : "0");
              }}
              onAvailabilityStateChange={setAvailabilityPhase}
            />
        </div>
      </div>

      <div className="vendor-dashboard-row">
        <div className="vendor-card">
          <div className="vendor-flex between">
            <div>
              <h4 style={{ margin: 0 }}>Heatmap zones</h4>
              <p className="vendor-muted">High demand areas to target.</p>
            </div>
            <span className="vendor-badge">Live</span>
          </div>
          <div className="heatmap-grid">
            {heatZones.map((z) => (
              <div key={z.name} className="heat-zone">
                <div className="zone-head">
                  <span>{z.name}</span>
                  <span className="vendor-muted">{z.demand}%</span>
                </div>
                <div className="zone-bar"><div className="zone-fill" style={{ width: `${z.demand}%` }} /></div>
              </div>
            ))}
          </div>
        </div>

        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>Incentives & bonus</h4>
          <p className="vendor-muted">Track streaks, acceptance, and bonuses.</p>
          <div className="incentive-list">
            {incentives.map((i) => {
              const percent = i.inverse ? Math.max(0, 100 - i.done) : Math.min(100, Math.round((i.done / i.target) * 100));
              return (
                <div key={i.label} className="incentive-row">
                  <div>
                    <strong>{i.label}</strong>
                    <div className="vendor-muted">{i.done}/{i.target}</div>
                  </div>
                  <div className="progress-bar small"><div className="progress-fill" style={{ width: `${percent}%` }} /></div>
                </div>
              );
            })}
          </div>
          <div className="vendor-pill-row">
            {bonuses.map((b) => (
              <span key={b.label} className="vendor-chip">{b.label}: ₹{b.amount} {b.unlocked ? "✓" : ""}</span>
            ))}
          </div>
        </div>
      </div>

      <div className="vendor-dashboard-row vendor-dashboard-row--single">
        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>Trip stats</h4>
          <p className="vendor-muted">Distance and time insights.</p>
          <div className="vendor-pill-row">
            <span className="vendor-chip">Distance today: {tripStats.distanceToday} km</span>
            <span className="vendor-chip">Time online: {tripStats.timeOnline} hrs</span>
            <span className="vendor-chip">Longest ride: {tripStats.longestRideKm} km</span>
            <span className="vendor-chip">Avg ride: {tripStats.avgRideMin} min</span>
          </div>
        </div>
      </div>

      <div className="vendor-dashboard-row">
        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>Support chat</h4>
          <p className="vendor-muted">Message driver support.</p>
          <div className="support-chat">
            <div className="chat-feed">
              {supportFeed.map((item, idx) => (
                <div key={idx} className={`chat-bubble ${item.from === "You" ? "me" : "them"}`}>
                  <strong>{item.from}:</strong> {item.text}
                </div>
              ))}
            </div>
            <div className="support-input">
              <input value={supportMessage} onChange={(e) => setSupportMessage(e.target.value)} placeholder="Type message" />
              <button className="vendor-button" type="button" onClick={sendSupport}>Send</button>
            </div>
          </div>
        </div>

        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>Alerts & cancellations</h4>
          <p className="vendor-muted">Document expiry and cancellation reasons.</p>
          <div className="alert-list">
            {docAlerts.map((a) => (
              <div key={a.label} className={`doc-alert ${a.severity}`}>{a.label}</div>
            ))}
          </div>
          <div className="cancel-list">
            {cancelReasons.map((c) => (
              <div key={c.reason} className="cancel-row">
                <span>{c.reason}</span>
                <span className="vendor-badge">{c.count}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="vendor-dashboard-row">
        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>AI ride suggestions</h4>
          <p className="vendor-muted">Smart tips based on demand.</p>
          <div className="ai-list">
            {aiSuggestions.map((tip, idx) => (
              <div key={idx} className="ai-tip">{tip}</div>
            ))}
          </div>
        </div>

        <div className="vendor-card">
          <h4 style={{ margin: 0 }}>Performance rank</h4>
          <p className="vendor-muted">Your city leaderboard position.</p>
          <div className="vendor-pill-row">
            <span className="vendor-chip">Rank #{performance.rank}</span>
            <span className="vendor-chip">Top {performance.percentile}%</span>
            <span className="vendor-chip">Score {performance.score}</span>
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${performance.score}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
};

export default VendorDashboard;
