import React, { useEffect, useState } from "react";
import axios from "axios";
import { MapContainer, TileLayer, Marker, Polyline, Popup } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const defaultCenter = [20.5937, 78.9629];

const VendorMap = () => {
  const [position, setPosition] = useState(null);
  const [ride, setRide] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [locError, setLocError] = useState("");
  const [locating, setLocating] = useState(false);
  const token = localStorage.getItem("token");

  useEffect(() => {
    const DefaultIcon = L.icon({
      iconUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
      shadowUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
      iconAnchor: [12, 41],
    });
    L.Marker.prototype.options.icon = DefaultIcon;
  }, []);

  const fetchRide = async () => {
    if (!token) return;
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/rides/active`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setRide(res.data?.ride || null);
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to load active ride");
    } finally {
      setLoading(false);
    }
  };

  const openGoogleMaps = () => {
    const url = ride?.fromLat && ride?.fromLon && ride?.toLat && ride?.toLon
      ? `https://www.google.com/maps/dir/?api=1&origin=${ride.fromLat},${ride.fromLon}&destination=${ride.toLat},${ride.toLon}&travelmode=driving`
      : "https://maps.google.com";
    window.open(url, "_blank", "noopener");
  };

  const fetchLocation = () => {
    if (!navigator.geolocation) {
      setLocError("Geolocation unavailable; centering on pickup or default.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition((pos) => {
      setPosition([pos.coords.latitude, pos.coords.longitude]);
      setLocError("");
      setLocating(false);
    }, (geoErr) => {
      setLocError(geoErr?.message || "Location blocked; showing default view.");
      setLocating(false);
    });
  };

  useEffect(() => {
    fetchRide();
    fetchLocation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const center = position || (ride?.fromLat ? [ride.fromLat, ride.fromLon] : defaultCenter);

  const points = [];
  if (ride?.fromLat && ride?.fromLon) points.push([ride.fromLat, ride.fromLon]);
  if (ride?.toLat && ride?.toLon) points.push([ride.toLat, ride.toLon]);
  if (position) points.push(position);

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <div className="vendor-stepper">
          <div className="vendor-step">1. Document</div>
          <div className="vendor-step">2. Verification</div>
          <div className="vendor-step active">3. Navigation</div>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Map & Navigation</h3>
          <div className="vendor-actions" style={{ gap: 8 }}>
            <button className="vendor-button secondary" type="button" onClick={fetchRide} disabled={loading}>Refresh ride</button>
            <button className="vendor-button secondary" type="button" onClick={fetchLocation} disabled={locating}> {locating ? "Locating..." : "Locate me"}</button>
            <button className="vendor-button" type="button" onClick={openGoogleMaps}>Open Google Maps</button>
          </div>
        </div>
        <p className="vendor-muted">See pickup/drop and your current position. Use a native maps app for turn-by-turn.</p>

        {error && <div className="vendor-muted" style={{ color: "#ff6b6b" }}>{error}</div>}
        {locError && <div className="vendor-muted" style={{ color: "#ffb020" }}>{locError}</div>}

        <div style={{ height: 420, border: "1px solid #e2e8f0", borderRadius: 12, overflow: "hidden", background: "#f8fafc" }}>
          <MapContainer center={center} zoom={12} style={{ height: "100%", width: "100%" }}>
            <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" attribution="&copy; OpenStreetMap contributors" />
            {position && (
              <Marker position={position}>
                <Popup>
                  <strong>You</strong><br />
                  {position[0].toFixed(4)}, {position[1].toFixed(4)}
                </Popup>
              </Marker>
            )}
            {ride?.fromLat && ride?.fromLon && (
              <Marker position={[ride.fromLat, ride.fromLon]}>
                <Popup>Pickup<br />{ride.fromAddress}</Popup>
              </Marker>
            )}
            {ride?.toLat && ride?.toLon && (
              <Marker position={[ride.toLat, ride.toLon]}>
                <Popup>Drop<br />{ride.toAddress}</Popup>
              </Marker>
            )}
            {points.length >= 2 && (
              <Polyline positions={points} color="#2563eb" weight={4} />
            )}
          </MapContainer>
        </div>

        {ride ? (
          <div className="vendor-list" style={{ marginTop: 12 }}>
            <div className="vendor-list-item">
              <div>
                <strong>Current ride</strong>
                <div className="vendor-muted">{ride.fromAddress} → {ride.toAddress}</div>
                <div className="vendor-muted">Status: {ride.status}</div>
              </div>
              <span className="vendor-badge">₹{ride.fare}</span>
            </div>
          </div>
        ) : (
          <p className="vendor-muted" style={{ marginTop: 10 }}>No active ride.</p>
        )}
      </div>
    </div>
  );
};

export default VendorMap;
