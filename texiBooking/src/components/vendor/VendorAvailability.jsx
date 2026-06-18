import React, { useEffect, useState } from "react";
import axios from "axios";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const VendorAvailability = () => {
  const [isOnline, setIsOnline] = useState(false);
  const [vehicles, setVehicles] = useState([]);
  const [activeVehicle, setActiveVehicle] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const token = localStorage.getItem("token");

  const normalizeVehicleId = (value) => {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object" && value._id) return String(value._id);
    return "";
  };

  const fetchData = async () => {
    if (!token) {
      setStatusMessage("Please login as vendor to load availability.");
      return;
    }

    try {
      setStatusMessage("");
      const [meRes, vehiclesRes] = await Promise.all([
        axios.get(`${API_BASE_URL}/api/v1/vendor/me`, { headers: { Authorization: `Bearer ${token}` } }),
        axios.get(`${API_BASE_URL}/api/v1/vendor/vehicles`, { headers: { Authorization: `Bearer ${token}` } }),
      ]);

      const loadedVehicles = vehiclesRes.data?.vehicles || [];
      const preferredVehicleId = normalizeVehicleId(meRes.data?.vendor?.activeVehicleId);

      setIsOnline(!!meRes.data?.vendor?.isOnline);
      setVehicles(loadedVehicles);
      setActiveVehicle(preferredVehicleId || loadedVehicles[0]?._id || "");
    } catch (err) {
      const message = err?.response?.data?.message || "Unable to load vehicles and availability.";
      setStatusMessage(message);
      console.error("availability init error", err?.response?.data || err.message);
    }
  };

  useEffect(() => {
    fetchData();
  }, [token]);

  const toggle = async (nextState) => {
    if (isOnline && !nextState) {
      setStatusMessage("Use Go Offline in Live Requests to switch offline.");
      return;
    }

    try {
      setLoading(true);
      setStatusMessage("");
      const body = { isOnline: nextState };
      if (activeVehicle) body.vehicleId = activeVehicle;
      const res = await axios.patch(`${API_BASE_URL}/api/v1/vendor/availability`, body, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setIsOnline(res.data?.isOnline);
      setActiveVehicle(res.data?.activeVehicleId || activeVehicle);

      // After going online, try to push current location so dispatch can shortlist this driver.
      if (nextState) {
        sendLocation();
      }
    } catch (err) {
      setStatusMessage(err?.response?.data?.message || "Unable to update availability");
    } finally {
      setLoading(false);
    }
  };

  const sendLocation = () => {
    if (!navigator.geolocation) {
      alert("Geolocation not supported");
      return;
    }

    navigator.geolocation.getCurrentPosition(async (pos) => {
      try {
        await axios.patch(`${API_BASE_URL}/api/v1/vendor/location`, {
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
        }, {
          headers: { Authorization: `Bearer ${token}` },
        });
      } catch (err) {
        alert(err?.response?.data?.message || "Unable to update location");
      }
    }, (err) => {
      alert(err?.message || "Unable to fetch location");
    }, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  };

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <h3>Go online</h3>
        <p className="vendor-muted">Select a vehicle and toggle online to receive nearby ride requests.</p>

        {statusMessage && <div className="vendor-alert">{statusMessage}</div>}

        <div className="vendor-field">
          <label>Active vehicle</label>
          <select
            value={activeVehicle}
            onChange={(e) => setActiveVehicle(e.target.value)}
          >
            <option value="">Select vehicle</option>
            {vehicles.map((v) => (
              <option key={v._id} value={v._id}>{v.numberPlate} · {v.model}</option>
            ))}
          </select>
        </div>

        <label className="vendor-toggle" style={{ marginTop: 12 }}>
          <input
            type="checkbox"
            checked={isOnline}
            onChange={(e) => toggle(e.target.checked)}
            disabled={loading || isOnline}
          />
          <span>{isOnline ? "Online" : "Offline"}</span>
        </label>

        {isOnline && (
          <p className="vendor-muted" style={{ marginTop: 8 }}>
            To go offline, use the Go Offline button in Live Requests.
          </p>
        )}

        <div className="vendor-actions" style={{ marginTop: 12 }}>
          <button className="vendor-button secondary" type="button" onClick={fetchData} disabled={loading}>Refresh vehicles</button>
          <button className="vendor-button secondary" type="button" onClick={sendLocation}>Send current location</button>
        </div>

        <p className="vendor-muted" style={{ marginTop: 8 }}>
          KYC approval and at least one active vehicle are required to go online.
        </p>
      </div>

      <div className="vendor-card">
        <h3>Live status</h3>
        <p className="vendor-muted">Active drivers are stored in Redis for fast nearest-driver matching.</p>
        <div className="vendor-list">
          <div className="vendor-list-item">
            <div>
              <strong>Presence</strong>
              <div className="vendor-muted">Broadcast to dispatch in real time.</div>
            </div>
            <span className={isOnline ? "vendor-badge success" : "vendor-badge pending"}>{isOnline ? "Online" : "Offline"}</span>
          </div>
          <div className="vendor-list-item">
            <div>
              <strong>Selected vehicle</strong>
              <div className="vendor-muted">Used for upcoming ride assignments.</div>
            </div>
            <span className="vendor-badge">{activeVehicle ? "Chosen" : "Not set"}</span>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VendorAvailability;
