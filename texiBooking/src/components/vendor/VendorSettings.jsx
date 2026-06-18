import React, { useEffect, useState } from "react";
import axios from "axios";
import { useNavigate } from "react-router-dom";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const SETTINGS_DEFAULTS = {
  maxPickupKm: 8,
  nightRides: true,
  cashRides: true,
  quietHours: false,
  pushNotifications: true,
  smsNotifications: true,
  emailSummary: false,
  payoutMode: "daily",
  upiId: "",
};

const VendorSettings = () => {
  const [vendorInfo, setVendorInfo] = useState(null);
  const [settings, setSettings] = useState(SETTINGS_DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const token = localStorage.getItem("token");
  const navigate = useNavigate();

  useEffect(() => {
    const fetchMe = async () => {
      if (!token) {
        setMessage("Please login as vendor to view settings.");
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        const headers = { Authorization: `Bearer ${token}` };
        const [meRes, settingsRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/v1/vendor/me`, { headers }),
          axios.get(`${API_BASE_URL}/api/v1/vendor/settings`, { headers }),
        ]);

        const vendor = meRes.data?.vendor || null;
        setVendorInfo(vendor);
        setSettings((prev) => ({
          ...prev,
          ...(settingsRes.data?.settings || {}),
        }));
      } catch (err) {
        setMessage(err?.response?.data?.message || "Unable to load vendor settings.");
      } finally {
        setLoading(false);
      }
    };

    fetchMe();
  }, [token]);

  const toggle = (key) => setSettings((prev) => ({ ...prev, [key]: !prev[key] }));

  const saveSettings = async () => {
    try {
      setSaving(true);
      setMessage("");
      const res = await axios.patch(`${API_BASE_URL}/api/v1/vendor/settings`, settings, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setSettings((prev) => ({
        ...prev,
        ...(res.data?.settings || {}),
      }));
      setMessage("Settings saved successfully.");
    } catch (err) {
      setMessage(err?.response?.data?.message || "Unable to save settings right now.");
    } finally {
      setSaving(false);
    }
  };

  const resetSettings = () => {
    setSettings(SETTINGS_DEFAULTS);
    setMessage("Defaults restored. Click Save Settings to apply.");
  };

  return (
    <div className="vendor-panel vendor-settings">
      <div className="vendor-card vendor-settings-hero">
        <div>
          <h3>Settings</h3>
          <p className="vendor-muted">Control ride preferences, notifications, payouts, and account safety.</p>
        </div>
        <div className="vendor-actions" style={{ marginTop: 0 }}>
          <button className="vendor-button secondary" type="button" onClick={resetSettings} disabled={saving || loading}>Reset Defaults</button>
          <button className="vendor-button" type="button" onClick={saveSettings} disabled={saving || loading}>{saving ? "Saving..." : "Save Settings"}</button>
        </div>
      </div>

      {message && <div className="vendor-alert">{message}</div>}

      {loading ? (
        <div className="vendor-card">
          <p className="vendor-muted">Loading settings...</p>
        </div>
      ) : (
        <div className="vendor-dashboard-row vendor-dashboard-row--hero">
          <div className="vendor-card vendor-settings-card">
            <h4>Account & Compliance</h4>
            <div className="vendor-list">
              <div className="vendor-list-item">
                <div>
                  <strong>Profile</strong>
                  <div className="vendor-muted">{vendorInfo?.firstName || "Vendor"} {vendorInfo?.lastName || ""}</div>
                </div>
                <span className="vendor-badge">{vendorInfo?.email || "No email"}</span>
              </div>
              <div className="vendor-list-item">
                <div>
                  <strong>KYC status</strong>
                  <div className="vendor-muted">Required before going online</div>
                </div>
                <span className={`vendor-badge ${vendorInfo?.kycStatus === "approved" ? "success" : vendorInfo?.kycStatus === "pending" ? "pending" : "danger"}`}>{vendorInfo?.kycStatus || "not_submitted"}</span>
              </div>
              <div className="vendor-list-item">
                <div>
                  <strong>Account status</strong>
                  <div className="vendor-muted">Must remain active for ride dispatch</div>
                </div>
                <span className={`vendor-badge ${vendorInfo?.status === "active" ? "success" : "danger"}`}>{vendorInfo?.status || "unknown"}</span>
              </div>
            </div>
            <div className="vendor-actions">
              <button className="vendor-button secondary" type="button" onClick={() => navigate("/vendor/kyc")}>Manage KYC</button>
              <button className="vendor-button secondary" type="button" onClick={() => navigate("/profile")}>Edit Profile</button>
            </div>
          </div>

          <div className="vendor-card vendor-settings-card">
            <h4>Ride Preferences</h4>
            <div className="vendor-form-grid">
              <div className="vendor-field">
                <label>Max pickup distance (km)</label>
                <input
                  type="number"
                  min="1"
                  max="30"
                  value={settings.maxPickupKm}
                  onChange={(e) => setSettings((prev) => ({ ...prev, maxPickupKm: Number(e.target.value || 0) }))}
                />
              </div>

              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.nightRides} onChange={() => toggle("nightRides")} />
                <span>Allow night rides</span>
              </label>

              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.cashRides} onChange={() => toggle("cashRides")} />
                <span>Allow cash rides</span>
              </label>

              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.quietHours} onChange={() => toggle("quietHours")} />
                <span>Quiet mode (fewer pings)</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {!loading && (
        <div className="vendor-dashboard-row">
          <div className="vendor-card vendor-settings-card">
            <h4>Notification Preferences</h4>
            <div className="vendor-form-grid">
              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.pushNotifications} onChange={() => toggle("pushNotifications")} />
                <span>Push notifications</span>
              </label>
              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.smsNotifications} onChange={() => toggle("smsNotifications")} />
                <span>SMS alerts</span>
              </label>
              <label className="vendor-toggle vendor-settings-toggle">
                <input type="checkbox" checked={settings.emailSummary} onChange={() => toggle("emailSummary")} />
                <span>Daily email summary</span>
              </label>
            </div>
          </div>

          <div className="vendor-card vendor-settings-card">
            <h4>Payout & Security</h4>
            <div className="vendor-form-grid">
              <div className="vendor-field">
                <label>Payout frequency</label>
                <select value={settings.payoutMode} onChange={(e) => setSettings((prev) => ({ ...prev, payoutMode: e.target.value }))}>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="manual">Manual request</option>
                </select>
              </div>
              <div className="vendor-field">
                <label>UPI ID</label>
                <input
                  type="text"
                  value={settings.upiId}
                  onChange={(e) => setSettings((prev) => ({ ...prev, upiId: e.target.value }))}
                  placeholder="name@bank"
                />
              </div>
              <div className="vendor-actions">
                <button className="vendor-button secondary" type="button" onClick={() => navigate("/forgot-password")}>Change Password</button>
                <button className="vendor-button secondary" type="button" onClick={() => navigate("/vendor/earnings")}>Open Payouts</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VendorSettings;
