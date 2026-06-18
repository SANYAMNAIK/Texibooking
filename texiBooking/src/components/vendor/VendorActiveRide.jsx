import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { CircleMarker, MapContainer, Polyline, Popup, TileLayer } from "react-leaflet";
import "leaflet/dist/leaflet.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const DEFAULT_CENTER = { lat: 20.5937, lon: 78.9629 };

const statusLabel = (status) => status || "-";
const formatMoney = (value) => `INR ${Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "0.00"}`;

const toPoint = (value) => {
  if (!value || typeof value !== "object") return null;
  const lat = Number(value.lat);
  const lon = Number(value.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
};

const toPointFromRide = (ride, latKey, lonKey) => toPoint({ lat: ride?.[latKey], lon: ride?.[lonKey] });

const buildMapsUrl = (origin, destination) => {
  if (!origin || !destination) return "https://maps.google.com";
  return `https://www.google.com/maps/dir/?api=1&origin=${origin.lat},${origin.lon}&destination=${destination.lat},${destination.lon}&travelmode=driving`;
};

const ACTIVE_RIDE_STATUSES = new Set(["driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);

const VendorActiveRide = () => {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioning, setActioning] = useState(false);
  const [pickupOtp, setPickupOtp] = useState("");
  const [dropPin, setDropPin] = useState("");
  const [position, setPosition] = useState(null);
  const [locError, setLocError] = useState("");
  const [locating, setLocating] = useState(false);
  const [suppressedRide, setSuppressedRide] = useState({ bookingId: "", until: 0 });
  const token = localStorage.getItem("token");

  const fetchActive = async () => {
    if (!token) return;
    setLoading(true);
    setError("");

    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/active`, {
        headers: { Authorization: `Bearer ${token}` },
      });

      const next = res.data?.ride ? res.data : null;
      const nextStatus = String(next?.ride?.status || "").toLowerCase();
      const isActiveRide = !!next?.ride && ACTIVE_RIDE_STATUSES.has(nextStatus);
      const activeBookingId = String(next?.ride?.bookingId || "").trim();
      const suppressedBookingId = String(suppressedRide?.bookingId || "").trim();
      const suppressedActive = Number(suppressedRide?.until || 0) > Date.now();

      if (next && !isActiveRide) {
        setData(null);
      } else if (next && suppressedActive && activeBookingId && suppressedBookingId === activeBookingId) {
        setData(null);
      } else {
        setData(next);
      }
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to load active ride");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchActive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const fetchLocation = () => {
    if (!navigator.geolocation) {
      setLocError("Geolocation unavailable; map will use ride coordinates.");
      return;
    }

    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPosition({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        setLocError("");
        setLocating(false);
      },
      (geoErr) => {
        setLocError(geoErr?.message || "Location blocked; using ride coordinates.");
        setLocating(false);
      }
    );
  };

  useEffect(() => {
    fetchLocation();
  }, []);

  const updateStatus = async (status, extraPayload = {}) => {
    if (!token) {
      setError("Vendor session missing. Please login again.");
      return;
    }
    if (!data?.ride?.bookingId) {
      setError("No active ride found.");
      return;
    }
    const bookingId = String(data?.ride?.bookingId || "").trim();
    const normalized = String(status || "").toLowerCase();
    const shouldCloseOptimistically = ["completed", "cancelled"].includes(normalized);

    try {
      setActioning(true);
      if (shouldCloseOptimistically) {
        if (bookingId) {
          setSuppressedRide({ bookingId, until: Date.now() + 12000 });
        }
        setData(null);
      }

      await axios.post(
        `${API_BASE_URL}/api/v1/vendor/rides/${bookingId}/status`,
        { status, ...extraPayload },
        { headers: { Authorization: `Bearer ${token}` }, timeout: 10000 }
      );

      if (shouldCloseOptimistically) {
        setTimeout(() => {
          fetchActive();
        }, 700);
      } else {
        fetchActive();
      }
    } catch (err) {
      const message = String(err?.response?.data?.message || "");
      if (message.toLowerCase().includes("no longer active")) {
        setData(null);
        setError("");
        return;
      }

      if (shouldCloseOptimistically) {
        setSuppressedRide({ bookingId: "", until: 0 });
        fetchActive();
      }

      setError(message || "Unable to update ride");
    } finally {
      setActioning(false);
    }
  };

  const startWithOtp = async () => {
    const normalizedOtp = pickupOtp.replace(/\D/g, "").trim();
    if (!normalizedOtp) {
      setError("Enter OTP from rider");
      return;
    }
    await updateStatus("ongoing", { pickupOtp: normalizedOtp });
  };

  const endWithPin = async () => {
    const normalizedDropPin = dropPin.replace(/\D/g, "").trim();
    const payload = normalizedDropPin ? { dropPin: normalizedDropPin } : {};
    await updateStatus("completed", payload);
  };

  const emergencyCancel = async () => {
    const ok = window.confirm("Emergency cancel this trip now? This will end the ride immediately.");
    if (!ok) return;
    await updateStatus("cancelled", { reason: "Emergency cancel by vendor" });
  };

  const ride = data?.ride;
  const user = data?.user;
  const isDone = ride && ["completed", "cancelled"].includes(ride.status);
  const normalizedStatus = String(ride?.status || "").toLowerCase();
  const canMarkArrived = ["driver_assigned", "confirmed", "en_route"].includes(normalizedStatus);
  const canStartWithOtp = ["driver_assigned", "confirmed", "en_route", "arriving"].includes(normalizedStatus);
  const canEndWithPin = ["ongoing"].includes(normalizedStatus);
  const paymentStatus = String(ride?.paymentStatus || "pending").toLowerCase();
  const paymentType = String(ride?.paymentType || "cash").toLowerCase();
  const receiptSubtotal = Number(ride?.receipt?.subtotal ?? ride?.fare ?? 0);
  const receiptTax = Number(ride?.receipt?.tax ?? Math.round(receiptSubtotal * 0.05));
  const receiptTotal = Number(ride?.receipt?.total ?? receiptSubtotal + receiptTax);
  const paidAt = ride?.receipt?.paidAt ? new Date(ride.receipt.paidAt).toLocaleString() : "";

  const pickupPoint = useMemo(() => toPointFromRide(ride, "fromLat", "fromLon"), [ride]);
  const dropPoint = useMemo(() => toPointFromRide(ride, "toLat", "toLon"), [ride]);
  const livePoint = useMemo(() => toPoint(ride?.currentPosition), [ride]);
  const currentPoint = position || livePoint || pickupPoint || dropPoint || null;
  const pathPoints = useMemo(() => {
    const routePoints = Array.isArray(ride?.route)
      ? ride.route.map((point) => toPoint(point)).filter(Boolean)
      : [];

    if (routePoints.length >= 2) return routePoints;
    if (pickupPoint && dropPoint) return [pickupPoint, dropPoint];
    if (currentPoint && dropPoint) return [currentPoint, dropPoint];
    if (pickupPoint && currentPoint) return [pickupPoint, currentPoint];
    return [];
  }, [currentPoint, dropPoint, pickupPoint, ride]);

  const mapCenter = currentPoint || pathPoints[0] || DEFAULT_CENTER;
  const hasValidMapCenter = Number.isFinite(Number(mapCenter?.lat)) && Number.isFinite(Number(mapCenter?.lon));
  const mapKey = `${ride?.bookingId || "no-ride"}-${Number(mapCenter?.lat || DEFAULT_CENTER.lat).toFixed(5)}-${Number(mapCenter?.lon || DEFAULT_CENTER.lon).toFixed(5)}`;
  const navigationTarget = ride?.status === "ongoing" ? dropPoint : pickupPoint || dropPoint;
  const mapsUrl = buildMapsUrl(currentPoint || livePoint || pickupPoint || dropPoint, navigationTarget);
  const navigationLabel = ride?.status === "ongoing" ? "Navigate to drop" : "Navigate to pickup";

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Current ride</h3>
          <button className="vendor-button secondary" type="button" onClick={fetchActive} disabled={loading}>Refresh</button>
        </div>
        <p className="vendor-muted">Manage your in-progress ride. Status changes notify the rider and admin.</p>

        {loading ? (
          <p className="vendor-muted">Loading...</p>
        ) : !ride ? (
          <div className="vendor-list-item">
            <div>
              <strong>No active ride</strong>
              <div className="vendor-muted">Stay online in Requests to receive trips.</div>
            </div>
          </div>
        ) : (
          <div className="vendor-list" style={{ gap: 12 }}>
            <div className="vendor-list-item">
              <div>
                <strong>{ride.fromAddress}</strong>
                <div className="vendor-muted">-&gt; {ride.toAddress}</div>
                <div className="vendor-muted">Fare: INR {ride.fare} · Status: {statusLabel(ride.status)}</div>
                <div className="vendor-muted">Rider: {user?.name || "User"} ({user?.mobile || user?.email || ""})</div>
                <div className="vendor-muted">Vehicle No: {ride?.driver?.plate || ride?.vehicleId || ride?.vehicleName || "-"}</div>

                {isDone && (
                <div style={{ marginTop: 10, padding: 12, borderRadius: 14, border: "1px solid rgba(37,99,235,0.18)", background: "linear-gradient(180deg, rgba(239,246,255,0.95), rgba(248,250,252,0.98))" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <strong style={{ color: "#12315b" }}>Final settlement</strong>
                    <span
                      className="vendor-badge"
                      style={{
                        background: paymentStatus === "paid" ? "#dcfce7" : "#fef3c7",
                        color: paymentStatus === "paid" ? "#166534" : "#92400e",
                        border: "1px solid",
                        borderColor: paymentStatus === "paid" ? "#86efac" : "#fcd34d",
                      }}
                    >
                      {paymentStatus === "paid" ? "Paid" : "Payment pending"}
                    </span>
                  </div>

                  <div className="vendor-muted" style={{ marginTop: 6 }}>
                    Ride completed. {paymentStatus === "paid" ? "Rider has paid." : "Waiting for rider payment."}
                  </div>

                  {paymentStatus === "paid" && (
                    <div style={{ marginTop: 10, padding: "10px 12px", borderRadius: 12, background: "#dcfce7", color: "#166534", border: "1px solid #86efac", fontWeight: 700 }}>
                      Ride completed successfully.
                    </div>
                  )}

                  <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
                    <div className="vendor-list-item" style={{ padding: "10px 12px", margin: 0, flexDirection: "column", alignItems: "flex-start" }}>
                      <span className="vendor-muted">Subtotal</span>
                      <strong>{formatMoney(receiptSubtotal)}</strong>
                    </div>
                    <div className="vendor-list-item" style={{ padding: "10px 12px", margin: 0, flexDirection: "column", alignItems: "flex-start" }}>
                      <span className="vendor-muted">Tax</span>
                      <strong>{formatMoney(receiptTax)}</strong>
                    </div>
                    <div className="vendor-list-item" style={{ padding: "10px 12px", margin: 0, flexDirection: "column", alignItems: "flex-start" }}>
                      <span className="vendor-muted">Total</span>
                      <strong>{formatMoney(receiptTotal)}</strong>
                    </div>
                  </div>

                  <div style={{ marginTop: 8, display: "grid", gap: 6 }}>
                    <div className="vendor-muted">Base fare: {formatMoney(ride?.fareBreakdown?.baseFare ?? receiptSubtotal)}</div>
                    <div className="vendor-muted">Distance fare: {formatMoney(ride?.fareBreakdown?.distanceFare ?? 0)}</div>
                    <div className="vendor-muted">Time fare: {formatMoney(ride?.fareBreakdown?.timeFare ?? 0)}</div>
                    <div className="vendor-muted">Surge: {formatMoney(ride?.fareBreakdown?.surgeAmount ?? 0)}</div>
                  </div>

                  <div className="vendor-muted" style={{ marginTop: 8 }}>
                    Payment method: {paymentType === "cash" ? "CASH" : paymentType.toUpperCase()}
                    {paidAt ? ` · Paid at ${paidAt}` : ""}
                  </div>
                </div>
                )}

                {isDone && (
                  <div className="vendor-muted" style={{ color: "#0f766e", fontWeight: 600, marginTop: 10 }}>
                    {paymentStatus === "paid" ? "Ride settled." : "Ride completed. Waiting for rider payment if unpaid."}
                  </div>
                )}
              </div>
              <span className="vendor-badge">{statusLabel(ride.status)}</span>
            </div>

            {ride?.pinVerifiedAt ? (
              <div className="vendor-list-item">
                <div>
                  <strong>Pickup OTP verified</strong>
                  <div className="vendor-muted">Ride already started with valid OTP.</div>
                </div>
                <span className="vendor-badge success">verified</span>
              </div>
            ) : (
              <div className="vendor-field">
                <label>Pickup OTP</label>
                <input
                  value={pickupOtp}
                  onChange={(e) => setPickupOtp(e.target.value.replace(/\D/g, ""))}
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={6}
                  placeholder="Enter rider OTP"
                />
              </div>
            )}

            <div className="vendor-field">
              <label>Drop PIN</label>
              <input value={dropPin} onChange={(e) => setDropPin(e.target.value)} placeholder="Enter drop PIN (optional)" />
            </div>

            <div className="vendor-actions" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="vendor-button" type="button" disabled={actioning || isDone || !canMarkArrived} onClick={() => updateStatus("arriving")}>Arrived</button>
              <button className="vendor-button" type="button" disabled={actioning || isDone || !canStartWithOtp} onClick={startWithOtp}>Start (OTP)</button>
              <button className="vendor-button" type="button" disabled={actioning || isDone || !canEndWithPin} onClick={endWithPin}>End (PIN)</button>
              <button className="vendor-button secondary" type="button" disabled={actioning || isDone} onClick={() => updateStatus("cancelled")}>Cancel</button>
              <button className="vendor-button danger" type="button" disabled={actioning || isDone} onClick={emergencyCancel}>
                {actioning ? "Cancelling..." : "Emergency Cancel"}
              </button>
            </div>

            <div className="vendor-chip-row">
              <span className="vendor-chip">Navigation: open map</span>
              <span className="vendor-chip">Share live location</span>
            </div>
          </div>
        )}

        {error && <div className="vendor-muted" style={{ color: "#ff6b6b", marginTop: 8 }}>{error}</div>}
      </div>

      <div className="vendor-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h3 style={{ margin: 0 }}>Navigation</h3>
          <div className="vendor-actions" style={{ marginTop: 0 }}>
            <button className="vendor-button secondary" type="button" onClick={fetchLocation} disabled={locating}>
              {locating ? "Locating..." : "Use my location"}
            </button>
            <button className="vendor-button" type="button" onClick={() => window.open(mapsUrl, "_blank", "noopener")}>
              Open Google Maps
            </button>
          </div>
        </div>
        <p className="vendor-muted">Follow the live route for the current ride and switch to an external maps app for turn-by-turn guidance.</p>

        {locError && <div className="vendor-muted" style={{ color: "#b45309" }}>{locError}</div>}

        {ride ? (
          <>
            <div className="vendor-chip-row" style={{ marginTop: 4 }}>
              <span className="vendor-chip">{navigationLabel}</span>
              <span className="vendor-chip">Status: {statusLabel(ride.status)}</span>
              <span className="vendor-chip">ETA: {ride.etaMinutes ?? "--"} min</span>
            </div>

            <div className="vendor-map-frame" style={{ marginTop: 12 }}>
              {hasValidMapCenter ? (
                <MapContainer key={mapKey} center={[mapCenter.lat, mapCenter.lon]} zoom={13} style={{ height: "100%", width: "100%" }}>
                  <TileLayer attribution="&copy; OpenStreetMap contributors" url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
                  {pathPoints.length >= 2 && <Polyline positions={pathPoints.map((point) => [point.lat, point.lon])} pathOptions={{ color: "#2563eb", weight: 4, opacity: 0.6 }} />}
                  {pickupPoint && (
                    <CircleMarker center={[pickupPoint.lat, pickupPoint.lon]} radius={9} pathOptions={{ color: "#16a34a", fillColor: "#16a34a", fillOpacity: 0.85 }}>
                      <Popup>
                        <strong>Pickup</strong><br />
                        {ride.fromAddress}
                      </Popup>
                    </CircleMarker>
                  )}
                  {dropPoint && (
                    <CircleMarker center={[dropPoint.lat, dropPoint.lon]} radius={9} pathOptions={{ color: "#dc2626", fillColor: "#dc2626", fillOpacity: 0.85 }}>
                      <Popup>
                        <strong>Drop</strong><br />
                        {ride.toAddress}
                      </Popup>
                    </CircleMarker>
                  )}
                  {livePoint && (
                    <CircleMarker center={[livePoint.lat, livePoint.lon]} radius={10} pathOptions={{ color: "#f59e0b", fillColor: "#f59e0b", fillOpacity: 0.95 }}>
                      <Popup>
                        <strong>Live ride position</strong><br />
                        {livePoint.lat.toFixed(5)}, {livePoint.lon.toFixed(5)}
                      </Popup>
                    </CircleMarker>
                  )}
                  {position && (
                    <CircleMarker center={[position.lat, position.lon]} radius={8} pathOptions={{ color: "#0f172a", fillColor: "#0f172a", fillOpacity: 0.85 }}>
                      <Popup>
                        <strong>You</strong><br />
                        {position.lat.toFixed(5)}, {position.lon.toFixed(5)}
                      </Popup>
                    </CircleMarker>
                  )}
                </MapContainer>
              ) : (
                <div className="vendor-list-item" style={{ height: "100%" }}>
                  <div>
                    <strong>Map preview unavailable</strong>
                    <div className="vendor-muted">Use Open Google Maps for navigation.</div>
                  </div>
                </div>
              )}
            </div>

            <div className="vendor-list" style={{ marginTop: 12 }}>
              <div className="vendor-list-item">
                <div>
                  <strong>{ride.fromAddress}</strong>
                  <div className="vendor-muted">Pickup point</div>
                </div>
                <span className="vendor-badge success">pickup</span>
              </div>
              <div className="vendor-list-item">
                <div>
                  <strong>{ride.toAddress}</strong>
                  <div className="vendor-muted">Drop point</div>
                </div>
                <span className="vendor-badge danger">drop</span>
              </div>
            </div>
          </>
        ) : (
          <div className="vendor-list-item" style={{ marginTop: 12 }}>
            <div>
              <strong>No active ride to navigate</strong>
              <div className="vendor-muted">Once you accept a trip, the live map will appear here.</div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default VendorActiveRide;
