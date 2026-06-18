import React, { useEffect, useRef, useState } from "react";
import axios from "axios";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const DOCS = [
  { key: "license", label: "Driving License" },
  { key: "rc", label: "Vehicle RC" },
  { key: "insurance", label: "Insurance" },
  { key: "id_proof", label: "ID Proof" },
  { key: "profile_photo", label: "Profile Photo" },
];

const badgeClass = (status) => {
  if (status === "approved") return "vendor-badge success";
  if (status === "pending" || status === "resubmitted") return "vendor-badge pending";
  if (status === "rejected") return "vendor-badge danger";
  return "vendor-badge";
};

const VendorKyc = () => {
  const [documents, setDocuments] = useState({});
  const [kycStatus, setKycStatus] = useState("not_submitted");
  const [uploading, setUploading] = useState({});
  const [preview, setPreview] = useState({ open: false, url: "", mime: "" });
  const fileInputRef = useRef({});

  const token = localStorage.getItem("token");

  useEffect(() => {
    if (!token) return;
    let stopped = false;
    const load = async () => {
      try {
        const [docsRes, statusRes] = await Promise.all([
          axios.get(`${API_BASE_URL}/api/v1/vendor/kyc/documents`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          axios.get(`${API_BASE_URL}/api/v1/vendor/kyc/status`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
        ]);
        if (stopped) return;

        const docsMap = {};
        (docsRes.data?.documents || []).forEach((doc) => {
          docsMap[doc.docType] = doc;
        });
        setDocuments(docsMap);
        setKycStatus(statusRes.data?.kycStatus || docsRes.data?.kycStatus || "not_submitted");
      } catch (err) {
        console.error("Failed to load KYC", err?.response?.data || err.message);
      }
    };

    load();
    const onFocus = () => load();
    const onVisible = () => {
      if (!document.hidden) load();
    };
    const timer = setInterval(load, 8000);

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token]);

  const handleUpload = async (docType, file) => {
    if (!file) return;
    try {
      setUploading((prev) => ({ ...prev, [docType]: true }));
      const formData = new FormData();
      formData.append("docType", docType);
      formData.append("file", file);

      const res = await axios.post(`${API_BASE_URL}/api/v1/vendor/kyc/documents`, formData, {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "multipart/form-data",
        },
      });

      const updatedDoc = { docType, status: "pending", fileUrl: "" };
      setDocuments((prev) => ({ ...prev, [docType]: { ...prev[docType], ...updatedDoc } }));
      setKycStatus(res.data?.kycStatus || kycStatus);
      alert("Uploaded successfully");
    } catch (err) {
      alert(err?.response?.data?.message || "Upload failed");
    } finally {
      setUploading((prev) => ({ ...prev, [docType]: false }));
      if (fileInputRef.current[docType]) {
        fileInputRef.current[docType].value = "";
      }
    }
  };

  const handleView = async (docType) => {
    try {
      const res = await axios.get(`${API_BASE_URL}/api/v1/vendor/kyc/documents/${docType}/download`, {
        headers: { Authorization: `Bearer ${token}` },
        responseType: "arraybuffer",
      });
      const mime = res.headers["content-type"] || "application/octet-stream";
      const blob = new Blob([res.data], { type: mime });
      const objectUrl = URL.createObjectURL(blob);
      setPreview({ open: true, url: objectUrl, mime });
    } catch (err) {
      const msg = err?.response?.data?.message || err?.message || "Unable to view document";
      alert(msg);
    }
  };

  const closePreview = () => {
    if (preview.url) URL.revokeObjectURL(preview.url);
    setPreview({ open: false, url: "", mime: "" });
  };

  const progress = (() => {
    if (kycStatus === "approved") return `${DOCS.length}/${DOCS.length} docs approved`;
    const statuses = DOCS.map((d) => documents[d.key]?.status || "not_submitted");
    const approved = statuses.filter((s) => s === "approved").length;
    return `${approved}/${DOCS.length} docs approved`;
  })();

  return (
    <div className="vendor-panel-split">
      <div className="vendor-card">
        <h3>Upload required documents</h3>
        <p className="vendor-muted">Allowed up to 8 MB per file. Accepted types depend on your Cloudinary setup.</p>

        <div className="vendor-list">
          {DOCS.map((doc) => {
            const current = documents[doc.key];
            const status = kycStatus === "approved" ? "approved" : (current?.status || "not_submitted");
            return (
              <div key={doc.key} className="vendor-list-item">
                <div>
                  <strong>{doc.label}</strong>
                  <div className="vendor-muted">Status: {status}</div>
                </div>
                <div className="vendor-actions" style={{ alignItems: "center" }}>
                  <span className={badgeClass(status)}>{status}</span>
                  {current && (
                    <button
                      className="vendor-button secondary"
                      type="button"
                      onClick={() => handleView(doc.key)}
                    >
                      View
                    </button>
                  )}
                  <input
                    type="file"
                    accept="image/*,.pdf"
                    style={{ display: "none" }}
                    ref={(el) => { fileInputRef.current[doc.key] = el; }}
                    onChange={(e) => handleUpload(doc.key, e.target.files?.[0])}
                  />
                  <button
                    className="vendor-button"
                    type="button"
                    onClick={() => fileInputRef.current[doc.key]?.click()}
                    disabled={uploading[doc.key]}
                  >
                    {uploading[doc.key] ? "Uploading..." : "Upload"}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="vendor-grid">
        <div className="vendor-card">
          <h3>Your progress</h3>
          <p className="vendor-muted">Overall KYC status: {kycStatus}</p>
          <span className={badgeClass(kycStatus)}>{kycStatus}</span>
          <p className="vendor-muted">{progress}</p>
        </div>
        <div className="vendor-card">
          <h3>Instructions</h3>
          <p className="vendor-muted">Make sure details are clear and unexpired. Rejections will include a reason.</p>
          <div className="vendor-help">
            <span className="vendor-chip">FAQs</span>
            <span className="vendor-chip">Contact Support</span>
            <span className="vendor-chip">Safety Tips</span>
          </div>
        </div>
      </div>

      {preview.open && (
        <div className="vendor-modal-backdrop" onClick={closePreview}>
          <div className="vendor-modal" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>Document preview</strong>
              <div className="vendor-actions">
                <a className="vendor-button secondary" href={preview.url} target="_blank" rel="noreferrer">Open in tab</a>
                <button className="vendor-button secondary" type="button" onClick={closePreview}>Close</button>
              </div>
            </header>
            <div className="vendor-modal-content" style={{ height: "60vh" }}>
              {preview.mime.startsWith("image/") ? (
                <img src={preview.url} alt="Document preview" />
              ) : (
                <iframe title="document-preview" src={preview.url} />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default VendorKyc;
