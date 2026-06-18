import React, { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { FiCheckCircle, FiXCircle, FiRefreshCw, FiEye } from "react-icons/fi";
import "../../css/Admin.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const prettyDocType = (docType = "") =>
  String(docType)
    .replace(/_/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase());

const normalizeId = (value) => {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object") {
    if (value.$oid) return String(value.$oid);
    if (value._id) return String(value._id);
    if (typeof value.toString === "function") {
      const text = value.toString();
      if (text && text !== "[object Object]") return text;
    }
  }
  return String(value);
};

const AdminKyc = () => {
  const [documents, setDocuments] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [selectedVendorId, setSelectedVendorId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actioningId, setActioningId] = useState("");
  const [preview, setPreview] = useState({ open: false, url: "", mime: "", docType: "" });

  const token = typeof window !== "undefined" ? localStorage.getItem("token") : "";
  const headers = useMemo(() => (token ? { Authorization: `Bearer ${token}` } : {}), [token]);

  const fetchPending = async () => {
    if (!token) {
      setError("Missing admin token. Please log in again.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/admin/kyc/pending`, { headers });
      const nextDocs = Array.isArray(res.data?.documents)
        ? res.data.documents.map((doc) => ({
            ...doc,
            _id: normalizeId(doc?._id),
            vendorId: {
              ...(doc?.vendorId || {}),
              _id: normalizeId(doc?.vendorId?._id || doc?.vendorId),
            },
          }))
        : [];
      const nextVendors = Array.isArray(res.data?.vendors)
        ? res.data.vendors.map((item) => ({
            ...item,
            vendorId: normalizeId(item?.vendorId),
            documents: Array.isArray(item?.documents)
              ? item.documents.map((doc) => ({
                  ...doc,
                  _id: normalizeId(doc?._id),
                  vendorId: {
                    ...(doc?.vendorId || {}),
                    _id: normalizeId(doc?.vendorId?._id || doc?.vendorId),
                  },
                }))
              : [],
          }))
        : [];

      setDocuments(nextDocs);
      setVendors(nextVendors);

      if (nextVendors.length > 0) {
        setSelectedVendorId((prev) => {
          if (prev && nextVendors.some((item) => item.vendorId === prev)) {
            return prev;
          }
          return nextVendors[0].vendorId;
        });
      } else {
        setSelectedVendorId("");
      }
    } catch (err) {
      setError(err?.response?.data?.message || "Failed to load pending KYC documents");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchPending();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [headers]);

  useEffect(() => {
    return () => {
      if (preview?.url) {
        URL.revokeObjectURL(preview.url);
      }
    };
  }, [preview]);

  const handleAction = async (documentId, action) => {
    const isReject = action === "reject";
    let reviewNote = "";
    if (isReject) {
      reviewNote = window.prompt("Reason for rejection?");
      if (!reviewNote || !reviewNote.trim()) return;
    }

    setActioningId(documentId);
    setError("");
    try {
      await axios.patch(
        `${API_BASE_URL}/api/v1/vendor/admin/kyc/${documentId}/review`,
        { action, reviewNote },
        { headers }
      );
      setDocuments((prev) => prev.filter((doc) => doc._id !== documentId));
      setVendors((prev) => {
        const updated = prev
          .map((item) => ({
            ...item,
            documents: (item.documents || []).filter((doc) => doc._id !== documentId),
          }))
          .map((item) => ({
            ...item,
            pendingCount: (item.documents || []).length,
            lastSubmittedAt: (item.documents || [])
              .map((doc) => doc?.updatedAt || doc?.createdAt || null)
              .filter(Boolean)
              .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0] || null,
          }))
          .filter((item) => item.pendingCount > 0);

        if (!updated.some((item) => item.vendorId === selectedVendorId)) {
          setSelectedVendorId(updated[0]?.vendorId || "");
        }

        return updated;
      });
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to update KYC document");
    } finally {
      setActioningId("");
    }
  };

  const handleViewDocument = async (documentId) => {
    if (!documentId) return;
    setError("");

    try {
      const currentDoc = documents.find((doc) => doc._id === documentId);
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/admin/kyc/${documentId}/view`, {
        headers,
        responseType: "blob",
        timeout: 15000,
      });

      const headerMime = String(res?.headers?.["content-type"] || "").toLowerCase();
      const mimeType =
        (headerMime && headerMime !== "application/octet-stream"
          ? headerMime
          : String(currentDoc?.mimeType || "")) ||
        res?.data?.type ||
        "application/octet-stream";
      const fileBlob = new Blob([res.data], { type: mimeType });
      const fileUrl = URL.createObjectURL(fileBlob);

      setPreview((prev) => {
        if (prev?.url) {
          URL.revokeObjectURL(prev.url);
        }
        return {
          open: true,
          url: fileUrl,
          mime: mimeType,
          docType: currentDoc?.docType || "document",
        };
      });
    } catch (err) {
      setError(err?.response?.data?.message || "Unable to open document");
    }
  };

  const closePreview = () => {
    setPreview((prev) => {
      if (prev?.url) {
        URL.revokeObjectURL(prev.url);
      }
      return { open: false, url: "", mime: "", docType: "" };
    });
  };

  const isImagePreview = String(preview?.mime || "").toLowerCase().startsWith("image/");
  const isPdfPreview = String(preview?.mime || "").toLowerCase().includes("pdf");

  const selectedVendor = useMemo(
    () => vendors.find((item) => item.vendorId === selectedVendorId) || null,
    [vendors, selectedVendorId]
  );

  return (
    <div className="admin-dashboard">
      <div className="admin-card">
        <div className="card-head" style={{ alignItems: "center", gap: 12 }}>
          <div>
            <h4 style={{ margin: 0 }}>Vendor KYC Review</h4>
            <span className="muted">Approve or reject submitted documents</span>
          </div>
          <button className="pill-btn" onClick={fetchPending} disabled={loading} style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <FiRefreshCw /> Refresh
          </button>
        </div>
        {error && <div className="tag" style={{ background: "#c0392b" }}>{error}</div>}
        {loading ? (
          <p className="muted">Loading pending documents...</p>
        ) : vendors.length === 0 && documents.length === 0 ? (
          <p className="muted">No pending or resubmitted documents.</p>
        ) : (
          <div className="admin-kyc-layout">
            <div className="table">
              <div className="table-head admin-kyc-master-head">
                <span>Vendor</span>
                <span>Car Name</span>
                <span>Car Number</span>
                <span>Pending Docs</span>
                <span>Open</span>
              </div>
              {vendors.map((item) => (
                <div
                  key={item.vendorId}
                  className={`table-row admin-kyc-master-row ${selectedVendorId === item.vendorId ? "selected" : ""}`}
                  onClick={() => setSelectedVendorId(item.vendorId)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedVendorId(item.vendorId);
                    }
                  }}
                >
                  <span>
                    <strong>{item.vendorName || "Vendor"}</strong>
                    <br />
                    <small className="muted">{item.email || item.mobile || "-"}</small>
                  </span>
                  <span>{item.carName || "-"}</span>
                  <span>{item.carNumber || "-"}</span>
                  <span>{item.pendingCount || 0}</span>
                  <span className="actions" style={{ justifyContent: "flex-start" }}>
                    <button
                      className="pill-btn"
                      type="button"
                      onClick={() => setSelectedVendorId(item.vendorId)}
                      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
                    >
                      <FiEye /> KYC
                    </button>
                  </span>
                </div>
              ))}
            </div>

            <div className="admin-card admin-kyc-detail">
              {!selectedVendor ? (
                <p className="muted">Select a vendor to view KYC details.</p>
              ) : (
                <>
                  <div className="card-head" style={{ marginBottom: 12 }}>
                    <div>
                      <h4 style={{ margin: 0 }}>{selectedVendor.vendorName || "Vendor"}</h4>
                      <span className="muted">
                        {selectedVendor.carName || "-"} | {selectedVendor.carNumber || "-"}
                      </span>
                    </div>
                    <span className="tag" style={{ background: "#1a2540" }}>
                      {selectedVendor.pendingCount || 0} pending
                    </span>
                  </div>

                  <div className="table">
                    <div className="table-head admin-kyc-detail-head">
                      <span>Doc Type</span>
                      <span>Status</span>
                      <span>Submitted</span>
                      <span>Actions</span>
                    </div>
                    {(selectedVendor.documents || []).map((doc) => (
                      <div key={doc._id} className="table-row admin-kyc-detail-row">
                        <span>{prettyDocType(doc.docType || "-")}</span>
                        <span>{doc.status || "pending"}</span>
                        <span>{doc.createdAt ? new Date(doc.createdAt).toLocaleDateString() : "-"}</span>
                        <span className="actions" style={{ gap: 8 }}>
                          <button
                            className="pill-btn"
                            type="button"
                            style={{ background: "#1b7fc0", color: "#fff" }}
                            onClick={() => handleViewDocument(doc._id)}
                          >
                            <FiEye /> View
                          </button>
                          <button
                            className="pill-btn"
                            type="button"
                            style={{ background: "#1f9d55", color: "#fff" }}
                            disabled={actioningId === doc._id}
                            onClick={() => handleAction(doc._id, "approve")}
                          >
                            <FiCheckCircle /> Approve
                          </button>
                          <button
                            className="pill-btn"
                            type="button"
                            style={{ background: "#c0392b", color: "#fff" }}
                            disabled={actioningId === doc._id}
                            onClick={() => handleAction(doc._id, "reject")}
                          >
                            <FiXCircle /> Reject
                          </button>
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {preview.open && (
        <div className="admin-doc-modal-backdrop" onClick={closePreview}>
          <div className="admin-doc-modal" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{prettyDocType(preview.docType || "Document")}</strong>
              <button className="pill-btn" onClick={closePreview} type="button">Close</button>
            </header>
            <div className="admin-doc-modal-content">
              {isImagePreview ? (
                <img src={preview.url} alt={prettyDocType(preview.docType || "Document")} />
              ) : isPdfPreview ? (
                <iframe src={preview.url} title="KYC document" />
              ) : (
                <embed src={preview.url} type={preview.mime || "application/octet-stream"} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminKyc;
