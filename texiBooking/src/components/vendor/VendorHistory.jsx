import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { FiClock, FiMapPin, FiRefreshCw, FiUser } from "react-icons/fi";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const statusColor = (status) => {
  if (status === "completed") return "vendor-badge success";
  if (status === "cancelled") return "vendor-badge danger";
  if (["ongoing", "arriving", "driver_assigned", "confirmed", "en_route"].includes(status || "")) return "vendor-badge pending";
  return "vendor-badge";
};

const formatMoney = (value) => `INR ${Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "0.00"}`;

const formatDateTime = (value) => {
  if (!value) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString();
};

const VendorHistory = () => {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(null);
  const token = localStorage.getItem("token");

  const fetchHistory = async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/history`, {
        headers: { Authorization: `Bearer ${token}` },
        params: { limit: 50 },
      });
      setRows(res.data?.rides || []);
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to load rides");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const stats = useMemo(() => {
    const completed = rows.filter((row) => String(row?.ride?.status || "").toLowerCase() === "completed").length;
    const cancelled = rows.filter((row) => String(row?.ride?.status || "").toLowerCase() === "cancelled").length;
    const avgFare = rows.length ? rows.reduce((sum, row) => sum + Number(row?.ride?.fare || 0), 0) / rows.length : 0;
    return {
      total: rows.length,
      completed,
      cancelled,
      avgFare,
    };
  }, [rows]);

  return (
    <div className="vendor-panel-split vendor-history-shell">
      <div className="vendor-card vendor-history">
        <div className="vendor-history-head">
          <div>
            <h3>Ride history</h3>
            <p className="vendor-muted" style={{ margin: "6px 0 0" }}>
              Clean history of completed and cancelled rides, with quick-expand details for each trip.
            </p>
          </div>
          <button className="vendor-button secondary" type="button" onClick={fetchHistory} disabled={loading}>
            {loading ? "Refreshing..." : "Refresh"}
          </button>
        </div>

        <div className="vendor-history-summary">
          <div className="vendor-history-summary-card">
            <small>Total rides</small>
            <strong>{stats.total}</strong>
          </div>
          <div className="vendor-history-summary-card">
            <small>Completed</small>
            <strong>{stats.completed}</strong>
          </div>
          <div className="vendor-history-summary-card">
            <small>Cancelled</small>
            <strong>{stats.cancelled}</strong>
          </div>
          <div className="vendor-history-summary-card">
            <small>Average fare</small>
            <strong>{formatMoney(stats.avgFare)}</strong>
          </div>
        </div>

        {loading ? (
          <div className="vendor-history-empty">
            <FiRefreshCw />
            <p>Loading ride history...</p>
          </div>
        ) : rows.length === 0 ? (
          <div className="vendor-history-empty">
            <FiClock />
            <p>No rides yet.</p>
            <small className="vendor-muted">Trips you handle will appear here once they are completed or cancelled.</small>
          </div>
        ) : (
          <div className="vendor-history-list">
            {rows.map((row) => {
              const isOpen = expanded === row.ride.bookingId;
              const ride = row.ride || {};
              const pickup = ride.fromAddress || "-";
              const drop = ride.toAddress || "-";
              const userName = row.user?.name || "-";
              const bookedAt = ride.bookedAt || ride.createdAt || row.createdAt;
              const completedAt = ride.completedAt || ride.endedAt || null;

              return (
                <article key={ride.bookingId} className={`vendor-history-card ${isOpen ? "open" : ""}`}>
                  <button
                    type="button"
                    className="vendor-history-card__summary"
                    onClick={() => setExpanded(isOpen ? null : ride.bookingId)}
                  >
                    <div className="vendor-history-card__route">
                      <div className="vendor-history-point">
                        <span className="vendor-history-point__label"><FiMapPin /> Pickup</span>
                        <strong>{pickup}</strong>
                      </div>
                      <div className="vendor-history-point">
                        <span className="vendor-history-point__label"><FiMapPin /> Drop</span>
                        <strong>{drop}</strong>
                      </div>
                    </div>

                    <div className="vendor-history-card__meta">
                      <div className="vendor-history-meta-item">
                        <small>Booking ID</small>
                        <strong>{ride.bookingId}</strong>
                      </div>
                      <div className="vendor-history-meta-item">
                        <small>Date</small>
                        <strong>{formatDateTime(bookedAt)}</strong>
                      </div>
                      <div className="vendor-history-meta-item">
                        <small>Fare</small>
                        <strong>{formatMoney(ride.fare)}</strong>
                      </div>
                      <div className="vendor-history-meta-item">
                        <small>Status</small>
                        <span className={statusColor(ride.status)}>{ride.status}</span>
                      </div>
                      <div className="vendor-history-meta-item">
                        <small>User</small>
                        <strong>{userName}</strong>
                      </div>
                      <div className="vendor-history-meta-item">
                        <small>Details</small>
                        <span className="vendor-history-toggle">{isOpen ? "Hide details" : "View details"}</span>
                      </div>
                    </div>
                  </button>

                  {isOpen && (
                    <div className="vendor-history-card__details">
                      <div className="vendor-history-detail-grid">
                        <div className="vendor-history-detail-box">
                          <span>Payment</span>
                          <strong>{ride.paymentType || "cash"}</strong>
                        </div>
                        <div className="vendor-history-detail-box">
                          <span>Payment status</span>
                          <strong>{ride.paymentStatus || "-"}</strong>
                        </div>
                        <div className="vendor-history-detail-box">
                          <span>Duration</span>
                          <strong>{ride.durationMinutes || 0} min</strong>
                        </div>
                        <div className="vendor-history-detail-box">
                          <span>Distance</span>
                          <strong>{ride.distanceKm || 0} km</strong>
                        </div>
                        <div className="vendor-history-detail-box">
                          <span>Booked at</span>
                          <strong>{formatDateTime(bookedAt)}</strong>
                        </div>
                        <div className="vendor-history-detail-box">
                          <span>Completed at</span>
                          <strong>{formatDateTime(completedAt)}</strong>
                        </div>
                      </div>

                      <div className="vendor-history-pill-row">
                        <span className="vendor-chip">Driver: {ride.driver?.name || "Assigned driver"}</span>
                        <span className="vendor-chip">Vehicle: {ride.vehicleName || ride.driver?.vehicle || "-"}</span>
                        <span className="vendor-chip">Route source: {ride.routeSource || "road"}</span>
                      </div>

                      <div className="vendor-history-pill-row">
                        <span className="vendor-chip">Rating: {row.rating || "n/a"}</span>
                        <span className="vendor-chip">Feedback: {row.feedback || "-"}</span>
                        <span className="vendor-chip">Booking: {ride.bookingId}</span>
                      </div>

                      <div className="vendor-history-note">
                        <FiUser />
                        <span>Handled for {userName}. {ride.fromAddress || "Pickup"} → {ride.toAddress || "Drop"}.</span>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}

        {error && <div className="vendor-muted vendor-history-error">{error}</div>}
      </div>
    </div>
  );
};

export default VendorHistory;
