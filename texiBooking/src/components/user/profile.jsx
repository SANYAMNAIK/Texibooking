import { useEffect, useMemo, useState } from "react";
import axios from "axios";
import { FiBell, FiUser } from "react-icons/fi";
import "../../css/Profile.css";
import { persistSession } from "../../utils/authStorage";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const MAX_IMAGE_SIZE_BYTES = 2 * 1024 * 1024;

const parseJwtPayload = (token) => {
  if (!token) return null;

  try {
    const base64Payload = token.split(".")[1];
    if (!base64Payload) return null;

    const payload = atob(base64Payload.replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(payload);
  } catch {
    return null;
  }
};

const Profile = () => {
  const token = localStorage.getItem("token");
  const rawAuthUser = localStorage.getItem("authUser");
  const tokenPayload = parseJwtPayload(token);
  const parsedAuthUser = (() => {
    if (!rawAuthUser) return null;

    try {
      return JSON.parse(rawAuthUser);
    } catch {
      return null;
    }
  })();

  const authUser = parsedAuthUser
    ? {
        ...parsedAuthUser,
        id: parsedAuthUser.id || tokenPayload?.sub || null,
        role: parsedAuthUser.role || tokenPayload?.role || localStorage.getItem("role") || "user",
      }
    : null;
  const currentRole = String(authUser?.role || tokenPayload?.role || localStorage.getItem("role") || "user").toLowerCase();
  const isVendor = currentRole === "vendor";
  const currentUserId = authUser?.id || tokenPayload?.sub || null;

  const [form, setForm] = useState({
    firstName: authUser?.name?.split(" ")[0] || "",
    lastName: authUser?.name?.split(" ").slice(1).join(" ") || "",
    mobile: authUser?.mobile || "",
    email: authUser?.email || "",
    avatarUrl: authUser?.avatarUrl || "",
    emergencyContactName: authUser?.emergencyContactName || "",
    emergencyContactPhone: authUser?.emergencyContactPhone || "",
  });
  const [saving, setSaving] = useState(false);
  const [loadingProfile, setLoadingProfile] = useState(true);
  const [status, setStatus] = useState({ type: "", message: "" });
  const userFraudSignals = [
    { label: "GPS drift detected", severity: "warning" },
    { label: "Unusual route deviation", severity: "info" },
  ];

  const initials = useMemo(() => {
    const fullName = `${form.firstName} ${form.lastName}`.trim();
    if (!fullName) return "U";

    return fullName
      .split(" ")
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0].toUpperCase())
      .join("");
  }, [form.firstName, form.lastName]);

  const handleChange = (event) => {
    const { name, value } = event.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const handleImageUpload = (event) => {
    const file = event.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      setStatus({ type: "error", message: "Please upload a valid image file." });
      return;
    }

    if (file.size > MAX_IMAGE_SIZE_BYTES) {
      setStatus({ type: "error", message: "Image is too large. Please choose an image under 2MB." });
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      setForm((prev) => ({ ...prev, avatarUrl: reader.result }));
      setStatus({ type: "", message: "" });
    };
    reader.readAsDataURL(file);
  };

  useEffect(() => {
    const fetchProfile = async () => {
      if (!token || !currentRole) {
        setLoadingProfile(false);
        return;
      }

      try {
        const endpoint = currentRole === "vendor"
          ? `${API_BASE_URL}/api/v1/vendor/me`
          : `${API_BASE_URL}/api/v1/user/me`;

        const response = await axios.get(endpoint, {
          headers: {
            Authorization: `Bearer ${token}`,
          },
        });

        const currentUser = currentRole === "vendor"
          ? response.data?.vendor
          : response.data?.user;

        if (!currentUser) {
          return;
        }

        const displayName = `${currentUser.firstName || ""} ${currentUser.lastName || ""}`.trim();
        const updatedAuthUser = {
          id: currentUser._id,
          name: displayName || authUser?.name || "User",
          email: currentUser.email || "",
          mobile: currentUser.mobile || "",
          role: currentRole,
          avatarUrl: currentUser.avatarUrl || "",
          emergencyContactName: currentUser.emergencyContactName || "",
          emergencyContactPhone: currentUser.emergencyContactPhone || "",
        };

        persistSession({ role: currentRole, token, authUser: updatedAuthUser });

        setForm((prev) => ({
          ...prev,
          firstName: currentUser.firstName || "",
          lastName: currentUser.lastName || "",
          email: currentUser.email || "",
          mobile: currentUser.mobile || "",
          avatarUrl: currentUser.avatarUrl || prev.avatarUrl,
          emergencyContactName: currentUser.emergencyContactName || "",
          emergencyContactPhone: currentUser.emergencyContactPhone || "",
        }));
      } catch (error) {
        setStatus({
          type: "error",
          message: error.response?.data?.message || "Unable to load profile data.",
        });
      } finally {
        setLoadingProfile(false);
      }
    };

    fetchProfile();
  }, [authUser?.name, currentRole, token]);

  const handleSubmit = async (event) => {
    event.preventDefault();

    if (!currentUserId || !token) {
      setStatus({ type: "error", message: "Session expired. Please login again." });
      return;
    }

    if (!form.firstName.trim() || !form.lastName.trim() || !form.email.trim() || !form.mobile.trim()) {
      setStatus({ type: "error", message: "All fields are required." });
      return;
    }

    try {
      setSaving(true);
      setStatus({ type: "", message: "" });

      const endpoint = currentRole === "vendor"
        ? `${API_BASE_URL}/api/v1/vendor/update/${currentUserId}`
        : `${API_BASE_URL}/api/v1/user/update/${currentUserId}`;

      const response = await axios.put(
        endpoint,
        {
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          email: form.email.trim().toLowerCase(),
          mobile: form.mobile.trim(),
          avatarUrl: form.avatarUrl || "",
          emergencyContactName: form.emergencyContactName.trim(),
          emergencyContactPhone: form.emergencyContactPhone.trim(),
        },
        {
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
        }
      );

      const payload = response.data;
      const currentUser = currentRole === "vendor" ? payload?.vendor : payload?.user;
      const displayName = `${currentUser?.firstName || form.firstName} ${currentUser?.lastName || form.lastName}`.trim();

      const updatedAuthUser = {
        id: currentUser?._id || currentUserId,
        name: displayName,
        email: currentUser?.email || form.email,
        mobile: currentUser?.mobile || form.mobile,
        role: currentRole,
        avatarUrl: currentUser?.avatarUrl || form.avatarUrl || "",
        emergencyContactName: currentUser?.emergencyContactName || form.emergencyContactName,
        emergencyContactPhone: currentUser?.emergencyContactPhone || form.emergencyContactPhone,
      };

      persistSession({ role: currentRole, token, authUser: updatedAuthUser });

      setForm((prev) => ({
        ...prev,
        firstName: currentUser?.firstName || prev.firstName,
        lastName: currentUser?.lastName || prev.lastName,
        email: currentUser?.email || prev.email,
        mobile: currentUser?.mobile || prev.mobile,
        avatarUrl: currentUser?.avatarUrl || prev.avatarUrl,
        emergencyContactName: currentUser?.emergencyContactName || prev.emergencyContactName,
        emergencyContactPhone: currentUser?.emergencyContactPhone || prev.emergencyContactPhone,
      }));

      setStatus({ type: "success", message: "Profile updated successfully." });
    } catch (error) {
      setStatus({
        type: "error",
        message: error.response?.status === 413
          ? "Image is too large for upload. Use a smaller file."
          : (error.response?.data?.message || "Profile update failed."),
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="profile-page">
      <div className="profile-topbar">
        <div className="profile-topbar-title">
          <h1>{currentRole === "vendor" ? "Vendor Workspace" : "User Workspace"}</h1>
          <p>
            {currentRole === "vendor"
              ? "Manage your account, safety contact, and vendor trust profile."
              : "Manage your account, security contact, and booking trust profile."}
          </p>
        </div>
        <div className="profile-topbar-actions">
          <span className="profile-role-badge">{currentRole}</span>
          <button type="button" className="profile-icon-btn" aria-label="Notifications">
            <FiBell />
          </button>
          <div className="profile-chip">
            <span className="profile-chip-icon"><FiUser /></span>
            <span>{`${form.firstName} ${form.lastName}`.trim() || "User"}</span>
          </div>
        </div>
      </div>

      <div className="profile-card">
        <div className="profile-card-head">
          <h2>My Profile</h2>
          <p>Keep your details up to date for a trusted booking experience.</p>
        </div>

        {!isVendor && (
          <div className="profile-journey" aria-label="Profile setup journey">
            <div className="profile-journey-item active">
              <span className="profile-journey-dot">1</span>
              <div>
                <strong>Account details</strong>
                <small>Name, email, and phone</small>
              </div>
            </div>
            <div className="profile-journey-item">
              <span className="profile-journey-dot">2</span>
              <div>
                <strong>Emergency contact</strong>
                <small>Safety fallback contact</small>
              </div>
            </div>
            <div className="profile-journey-item">
              <span className="profile-journey-dot">3</span>
              <div>
                <strong>Trust signals</strong>
                <small>Fraud and safety monitoring</small>
              </div>
            </div>
          </div>
        )}

        {loadingProfile && (
          <p className="profile-status">Loading profile details...</p>
        )}

        <form className="profile-form" onSubmit={handleSubmit}>
          <div className="profile-avatar-wrap">
            {form.avatarUrl ? (
              <img src={form.avatarUrl} alt="profile" className="profile-photo" />
            ) : (
              <div className="profile-photo-fallback">{initials}</div>
            )}
            <label className="upload-btn">
              Upload Photo
              <input type="file" accept="image/*" onChange={handleImageUpload} />
            </label>
          </div>

          <div className="profile-grid">
            <div className="field">
              <label>First Name</label>
              <input name="firstName" value={form.firstName} onChange={handleChange} />
            </div>

            <div className="field">
              <label>Last Name</label>
              <input name="lastName" value={form.lastName} onChange={handleChange} />
            </div>

            <div className="field">
              <label>Email</label>
              <input type="email" name="email" value={form.email} onChange={handleChange} />
            </div>

            <div className="field">
              <label>Mobile Number</label>
              <input name="mobile" value={form.mobile} onChange={handleChange} />
            </div>

            <div className="field">
              <label>Emergency Contact Name</label>
              <input name="emergencyContactName" value={form.emergencyContactName} onChange={handleChange} />
            </div>

            <div className="field">
              <label>Emergency Contact Phone</label>
              <input name="emergencyContactPhone" value={form.emergencyContactPhone} onChange={handleChange} />
            </div>
          </div>

          {status.message && (
            <p className={`profile-status ${status.type}`}>{status.message}</p>
          )}

          <button type="submit" className="save-btn" disabled={saving}>
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </form>

        {!isVendor && (
          <div className="profile-fraud-card">
            <div className="profile-fraud-head">
              <h2>Fraud alerts</h2>
              <p>Live fraud and safety signals.</p>
            </div>
            <div className="profile-fraud-list">
              {userFraudSignals.map((signal) => (
                <div key={signal.label} className={`profile-fraud-item ${signal.severity}`}>
                  {signal.label}
                </div>
              ))}
            </div>
          </div>
        )}

      </div>
    </section>
  );
};

export default Profile;
