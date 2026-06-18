import React, { useEffect, useState } from "react";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminSettings = () => {
  const [pricing, setPricing] = useState({ base: 50, perKm: 12, perMin: 2, surgeFloor: 1, surgeCap: 3, city: "global", vehicleType: "car" });
  const [pricingId, setPricingId] = useState(null);
  const [commission, setCommission] = useState({ commissionRate: 0.2, surgeMultiplier: 1, fareMultiplier: 1, incentiveRidesTarget: 10, incentiveBonusAmount: 500, peakHourBonusAmount: 50 });
  const [surge, setSurge] = useState({ surgeMultiplier: 1 });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState("");
  const { toasts, showToast, dismissToast } = useAdminToast();

  const token = localStorage.getItem("token");
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  useEffect(() => {
    fetchAll();
  }, []);

  const fetchAll = async () => {
    setLoading(true);
    try {
      const [pRes, cRes, sRes] = await Promise.all([
        fetch(`${API}/api/v1/admin/pricing`, { headers }),
        fetch(`${API}/api/v1/admin/commission`, { headers }),
        fetch(`${API}/api/v1/admin/settings/surge`, { headers }),
      ]);
      if (pRes.ok) {
        const pData = await pRes.json();
        const configs = pData.configs || pData.data || pData;
        if (Array.isArray(configs) && configs.length > 0) {
          const c = configs[0];
          setPricing({ base: c.base ?? 50, perKm: c.perKm ?? 12, perMin: c.perMin ?? 2, surgeFloor: c.surgeFloor ?? 1, surgeCap: c.surgeCap ?? 3, city: c.city || "global", vehicleType: c.vehicleType || "car" });
          setPricingId(c._id || null);
        }
      }
      if (cRes.ok) {
        const cData = await cRes.json();
        const s = cData.settings || cData.data || cData;
        setCommission({ commissionRate: s.commissionRate ?? 0.2, surgeMultiplier: s.surgeMultiplier ?? 1, fareMultiplier: s.fareMultiplier ?? 1, incentiveRidesTarget: s.incentiveRidesTarget ?? 10, incentiveBonusAmount: s.incentiveBonusAmount ?? 500, peakHourBonusAmount: s.peakHourBonusAmount ?? 50 });
      }
      if (sRes.ok) {
        const sData = await sRes.json();
        setSurge({ surgeMultiplier: sData.surgeMultiplier ?? sData.settings?.surgeMultiplier ?? 1 });
      }
    } catch {
      showToast("Failed to load settings", "danger");
    }
    setLoading(false);
  };

  const savePricing = async () => {
    setSaving("pricing");
    try {
      const url = pricingId ? `${API}/api/v1/admin/pricing/${pricingId}` : `${API}/api/v1/admin/pricing`;
      const method = pricingId ? "PUT" : "POST";
      const res = await fetch(url, { method, headers, body: JSON.stringify(pricing) });
      if (!res.ok) throw new Error();
      const data = await res.json();
      if (data.config?._id) setPricingId(data.config._id);
      showToast("Pricing saved", "success");
    } catch { showToast("Failed to save pricing", "danger"); }
    setSaving("");
  };

  const saveCommission = async () => {
    setSaving("commission");
    try {
      const res = await fetch(`${API}/api/v1/admin/commission`, { method: "POST", headers, body: JSON.stringify(commission) });
      if (!res.ok) throw new Error();
      showToast("Commission settings saved", "success");
    } catch { showToast("Failed to save commission", "danger"); }
    setSaving("");
  };

  const saveSurge = async () => {
    setSaving("surge");
    try {
      const res = await fetch(`${API}/api/v1/admin/settings/surge`, { method: "POST", headers, body: JSON.stringify(surge) });
      if (!res.ok) throw new Error();
      showToast("Surge settings saved", "success");
    } catch { showToast("Failed to save surge", "danger"); }
    setSaving("");
  };

  if (loading) return <div className="admin-dashboard"><p>Loading settings...</p></div>;

  return (
    <div className="admin-dashboard">
      <div className="admin-card">
        <h4 style={{ margin: 0 }}>Fare Pricing</h4>
        <span className="muted">Base fare, distance, time rates and surge caps</span>
        <div className="input-row" style={{ marginTop: 12 }}>
          <label>City<input type="text" value={pricing.city} onChange={(e) => setPricing((p) => ({ ...p, city: e.target.value }))} /></label>
          <label>Vehicle Type
            <select value={pricing.vehicleType} onChange={(e) => setPricing((p) => ({ ...p, vehicleType: e.target.value }))}>
              <option value="car">Car</option><option value="auto">Auto</option><option value="bike">Bike</option><option value="ev">EV</option>
            </select>
          </label>
        </div>
        <div className="input-row" style={{ marginTop: 8 }}>
          <label>Base fare (₹)<input type="number" value={pricing.base} onChange={(e) => setPricing((p) => ({ ...p, base: Number(e.target.value) }))} /></label>
          <label>Per km (₹)<input type="number" value={pricing.perKm} onChange={(e) => setPricing((p) => ({ ...p, perKm: Number(e.target.value) }))} /></label>
          <label>Per min (₹)<input type="number" step="0.1" value={pricing.perMin} onChange={(e) => setPricing((p) => ({ ...p, perMin: Number(e.target.value) }))} /></label>
        </div>
        <div className="input-row" style={{ marginTop: 8 }}>
          <label>Surge floor<input type="number" step="0.1" value={pricing.surgeFloor} onChange={(e) => setPricing((p) => ({ ...p, surgeFloor: Number(e.target.value) }))} /></label>
          <label>Surge cap<input type="number" step="0.1" value={pricing.surgeCap} onChange={(e) => setPricing((p) => ({ ...p, surgeCap: Number(e.target.value) }))} /></label>
        </div>
        <div className="actions" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={saving === "pricing"} onClick={savePricing}>{saving === "pricing" ? "Saving..." : "Save Pricing"}</button>
        </div>
      </div>

      <div className="admin-card">
        <h4 style={{ margin: 0 }}>Commission & Incentives</h4>
        <span className="muted">Platform commission rate, fare multiplier, and driver incentives</span>
        <div className="input-row" style={{ marginTop: 12 }}>
          <label>Commission rate<input type="number" step="0.01" min="0" max="1" value={commission.commissionRate} onChange={(e) => setCommission((c) => ({ ...c, commissionRate: Number(e.target.value) }))} /></label>
          <label>Surge multiplier<input type="number" step="0.1" value={commission.surgeMultiplier} onChange={(e) => setCommission((c) => ({ ...c, surgeMultiplier: Number(e.target.value) }))} /></label>
          <label>Fare multiplier<input type="number" step="0.1" value={commission.fareMultiplier} onChange={(e) => setCommission((c) => ({ ...c, fareMultiplier: Number(e.target.value) }))} /></label>
        </div>
        <div className="input-row" style={{ marginTop: 8 }}>
          <label>Incentive rides target<input type="number" value={commission.incentiveRidesTarget} onChange={(e) => setCommission((c) => ({ ...c, incentiveRidesTarget: Number(e.target.value) }))} /></label>
          <label>Incentive bonus (₹)<input type="number" value={commission.incentiveBonusAmount} onChange={(e) => setCommission((c) => ({ ...c, incentiveBonusAmount: Number(e.target.value) }))} /></label>
          <label>Peak hour bonus (₹)<input type="number" value={commission.peakHourBonusAmount} onChange={(e) => setCommission((c) => ({ ...c, peakHourBonusAmount: Number(e.target.value) }))} /></label>
        </div>
        <div className="actions" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={saving === "commission"} onClick={saveCommission}>{saving === "commission" ? "Saving..." : "Save Commission"}</button>
        </div>
      </div>

      <div className="admin-card">
        <h4 style={{ margin: 0 }}>Surge Settings</h4>
        <span className="muted">Global surge multiplier override</span>
        <div className="input-row" style={{ marginTop: 12 }}>
          <label>Surge multiplier<input type="number" step="0.1" min="1" max="5" value={surge.surgeMultiplier} onChange={(e) => setSurge({ surgeMultiplier: Number(e.target.value) })} /></label>
        </div>
        <div className="actions" style={{ marginTop: 12 }}>
          <button className="btn primary" disabled={saving === "surge"} onClick={saveSurge}>{saving === "surge" ? "Saving..." : "Save Surge"}</button>
        </div>
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminSettings;
