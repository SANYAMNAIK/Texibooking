import React, { useEffect, useMemo, useState } from "react";
import "../../css/Admin.css";
import { ToastStack, useAdminToast } from "./useAdminToast.jsx";

const API = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const AdminReviews = () => {
  const [reviews, setReviews] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState("all");
  const { toasts, showToast, dismissToast } = useAdminToast();

  const token = localStorage.getItem("token");
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

  useEffect(() => { fetchReviews(); }, []);

  const fetchReviews = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API}/api/v1/admin/reviews`, { headers });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setReviews(data.reviews || []);
    } catch {
      showToast("Failed to load reviews", "danger");
    }
    setLoading(false);
  };

  const filtered = useMemo(() => (filter === "all" ? reviews : reviews.filter((r) => r.status === filter)), [reviews, filter]);

  const handleResolve = async (bookingId) => {
    try {
      const res = await fetch(`${API}/api/v1/admin/reviews/${bookingId}/resolve`, { method: "POST", headers });
      if (!res.ok) throw new Error();
      setReviews((prev) => prev.map((r) => (r.bookingId === bookingId ? { ...r, status: "published", issueReported: false } : r)));
      showToast("Issue resolved", "success");
    } catch {
      showToast("Failed to resolve", "danger");
    }
  };

  if (loading) return <div className="admin-dashboard"><p>Loading reviews...</p></div>;

  return (
    <div className="admin-dashboard">
      <div className="admin-card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div>
          <h4 style={{ margin: 0 }}>Reviews & Ratings</h4>
          <span className="muted">{reviews.length} total reviews from ride ratings</span>
        </div>
        <div className="filter-row">
          {["all", "published", "flagged"].map((opt) => (
            <button key={opt} className={filter === opt ? "active" : ""} onClick={() => setFilter(opt)}>{opt}</button>
          ))}
        </div>
      </div>

      <div className="admin-card">
        {filtered.length === 0 ? (
          <p className="muted">No reviews in this category</p>
        ) : (
          <div className="list">
            {filtered.map((r) => (
              <div key={r.id || r.bookingId} className="list-row">
                <div>
                  <p><strong>{r.user}</strong> → {r.driver}</p>
                  <small className="muted">
                    {"★".repeat(r.rating || 0)}{"☆".repeat(5 - (r.rating || 0))} · {r.note || "No feedback"}
                    {r.issueReported && <span style={{ color: "#e74c3c", marginLeft: 8 }}>Issue: {r.issueCategory || "reported"}</span>}
                    {r.issueNote && <span style={{ marginLeft: 8 }}>— {r.issueNote}</span>}
                  </small>
                </div>
                <div className="actions" style={{ gap: 8 }}>
                  <span className="tag">{r.status}</span>
                  {r.status === "flagged" && (
                    <button className="pill-btn" onClick={() => handleResolve(r.bookingId)}>Resolve</button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};

export default AdminReviews;
