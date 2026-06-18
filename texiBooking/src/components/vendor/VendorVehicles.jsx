import React, { useEffect, useState } from "react";
import axios from "axios";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const VEHICLE_TYPES = [
  { value: "car", label: "Car" },
  { value: "auto", label: "Auto" },
  { value: "bike", label: "Bike" },
  { value: "ev", label: "EV" },
  { value: "other", label: "Other" },
];

const VendorVehicles = () => {
  const [vehicles, setVehicles] = useState([]);
  const [form, setForm] = useState({ vehicleType: "", model: "", numberPlate: "", color: "" });
  const [loading, setLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const token = localStorage.getItem("token");

  const loadVehicles = async () => {
    if (!token) {
      setStatusMessage("Please login as vendor to load vehicles.");
      return;
    }
    try {
      setStatusMessage("");
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/vehicles`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setVehicles(res.data?.vehicles || []);
    } catch (err) {
      setStatusMessage(err?.response?.data?.message || "Failed to fetch vehicles.");
      console.error("Failed to fetch vehicles", err?.response?.data || err.message);
    }
  };

  useEffect(() => {
    loadVehicles();
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    const isValidType = VEHICLE_TYPES.some((option) => option.value === form.vehicleType);
    if (!form.vehicleType || !form.model || !form.numberPlate || !form.color || !isValidType) {
      alert("Please fill all fields");
      return;
    }

    const normalizedPlate = form.numberPlate.replace(/\s+/g, "").toUpperCase();

    try {
      setLoading(true);
      setStatusMessage("");
      await axios.post(`${API_BASE_URL}/api/v1/vendor/vehicles`, {
        ...form,
        numberPlate: normalizedPlate,
        vehicleType: form.vehicleType,
        model: form.model.trim(),
        color: form.color.trim(),
      }, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await loadVehicles();
      setForm({ vehicleType: "", model: "", numberPlate: "", color: "" });
      alert("Vehicle added");
    } catch (err) {
      const message = err?.response?.data?.message || err?.message || "Unable to add vehicle";
      setStatusMessage(message);
      alert(message);
    } finally {
      setLoading(false);
    }
  };

  const removeVehicle = async (vehicleId, numberPlate) => {
    const confirmed = window.confirm(`Remove vehicle ${numberPlate}?`);
    if (!confirmed) return;

    try {
      setLoading(true);
      setStatusMessage("");
      await axios.delete(`${API_BASE_URL}/api/v1/vendor/vehicles/${vehicleId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      await loadVehicles();
    } catch (err) {
      setStatusMessage(err?.response?.data?.message || "Unable to remove vehicle");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <h3>Add your vehicle</h3>
        <p className="vendor-muted">Enter vehicle details to start driving.</p>

        <form className="vendor-form-grid" onSubmit={handleSubmit}>
          <div className="vendor-field">
            <label>Vehicle Type</label>
            <select
              value={form.vehicleType}
              onChange={(e) => setForm((prev) => ({ ...prev, vehicleType: e.target.value }))}
            >
              <option value="">Select Type</option>
              {VEHICLE_TYPES.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>

          <div className="vendor-field">
            <label>Car Model</label>
            <input
              type="text"
              placeholder="e.g. Toyota Prius"
              value={form.model}
              onChange={(e) => setForm((prev) => ({ ...prev, model: e.target.value }))}
            />
          </div>

          <div className="vendor-field">
            <label>License Plate Number</label>
            <input
              type="text"
              placeholder="e.g. AB 1234 CD"
              value={form.numberPlate}
              onChange={(e) => setForm((prev) => ({ ...prev, numberPlate: e.target.value }))}
            />
          </div>

          <div className="vendor-field">
            <label>Vehicle Color</label>
            <input
              type="text"
              placeholder="Select Color"
              value={form.color}
              onChange={(e) => setForm((prev) => ({ ...prev, color: e.target.value }))}
            />
          </div>

          <div className="vendor-actions" style={{ marginTop: 4 }}>
            <button className="vendor-button" type="submit" disabled={loading}>
              {loading ? "Saving..." : "Next Step"}
            </button>
          </div>
        </form>
      </div>

      <div className="vendor-card">
        <h3>Your vehicles</h3>
        <p className="vendor-muted">At least one active vehicle is required to go online.</p>
        {statusMessage && <div className="vendor-alert">{statusMessage}</div>}
        <div className="vendor-actions" style={{ marginTop: 8, marginBottom: 8 }}>
          <button className="vendor-button secondary" type="button" onClick={loadVehicles} disabled={loading}>Refresh vehicles</button>
        </div>
        <div className="vendor-list">
          {vehicles.length === 0 && (
            <div className="vendor-muted">No vehicles yet</div>
          )}
          {vehicles.map((v) => (
            <div key={v._id} className="vendor-list-item">
              <div>
                <strong>{v.numberPlate}</strong>
                <div className="vendor-muted">{v.model} · {v.color} · {v.vehicleType}</div>
              </div>
              <div className="vendor-actions" style={{ marginTop: 0 }}>
                <span className="vendor-badge success">active</span>
                <button
                  className="vendor-button secondary"
                  type="button"
                  onClick={() => removeVehicle(v._id, v.numberPlate)}
                  disabled={loading}
                >
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default VendorVehicles;
