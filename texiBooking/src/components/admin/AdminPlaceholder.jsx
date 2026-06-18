import React from "react";
import "../../css/Admin.css";

const AdminPlaceholder = ({ title, description }) => (
  <div className="admin-card">
    <div className="card-head">
      <h4>{title}</h4>
      <span className="muted">{description}</span>
    </div>
    <div className="placeholder">
      <p>Hook this page to your admin APIs.</p>
      <p className="muted">Add filters, tables, and actions.</p>
    </div>
  </div>
);

export default AdminPlaceholder;
