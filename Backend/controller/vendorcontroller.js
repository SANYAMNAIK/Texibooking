import bcrypt from "bcrypt";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import appleSigninAuth from "apple-signin-auth";
import { OAuth2Client } from "google-auth-library";
import mongoose from "mongoose";
import vendor from '../module/vendormodule.js';
import vendorDocument, { kycDocTypes } from "../module/vendordocumentmodule.js";
import vehicle, { vehicleTypes } from "../module/vehiclemodule.js";
import User from "../module/registermodule.js";
import AdminSettings from "../module/adminsettings.js";
import { createEmailTransport, isEmailTransportConfigured } from "../utils/emailTransport.js";
import { publishRideEvent } from "../utils/rideEvents.js";
import { setDriverOffline, setDriverOnline, setDriverLocation, dispatchRideRequest, markRideAssigned, markRideUnavailable, broadcastRideUpdate, emitUserEvent, emitVendorEvent, getPendingRideRequestsForVendor } from "../utils/socket.js";
import { advanceRideDispatch } from "../utils/socket.js";
import { checkForgotAllowed, checkResetAllowed, clearResetFailures, recordForgotAttempt, recordResetFailure } from "../utils/otpGuard.js";

const REQUIRED_KYC_DOC_TYPES = ["license", "rc", "insurance", "id_proof"];
const DEFAULT_VENDOR_SETTINGS = {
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

const sanitizeVendorSettings = (incoming = {}) => {
  const maxPickupRaw = Number(incoming.maxPickupKm);
  const maxPickupKm = Number.isFinite(maxPickupRaw)
    ? Math.min(30, Math.max(1, Math.round(maxPickupRaw)))
    : DEFAULT_VENDOR_SETTINGS.maxPickupKm;

  const payoutModeRaw = String(incoming.payoutMode || "").trim().toLowerCase();
  const payoutMode = ["daily", "weekly", "manual"].includes(payoutModeRaw)
    ? payoutModeRaw
    : DEFAULT_VENDOR_SETTINGS.payoutMode;

  return {
    maxPickupKm,
    nightRides: Boolean(incoming.nightRides),
    cashRides: Boolean(incoming.cashRides),
    quietHours: Boolean(incoming.quietHours),
    pushNotifications: Boolean(incoming.pushNotifications),
    smsNotifications: Boolean(incoming.smsNotifications),
    emailSummary: Boolean(incoming.emailSummary),
    payoutMode,
    upiId: String(incoming.upiId || "").trim(),
  };
};

let cachedCommissionRate = Number(process.env.ADMIN_COMMISSION_RATE || 0.2);
const getCommissionRate = async () => {
  try {
    const settings = await AdminSettings.findOne();
    if (settings && Number.isFinite(settings.commissionRate)) {
      cachedCommissionRate = settings.commissionRate;
    }
  } catch (err) {
    console.error("getCommissionRate failed", err?.message || err);
  }
  return cachedCommissionRate;
};
const RIDE_REDISPATCH_WINDOW_SEC = 10;
const MAX_PICKUP_OTP_ATTEMPTS = 3;
const PICKUP_OTP_LOCK_MINUTES = 5;
const VENDOR_READ_CACHE_TTL_MS = Math.max(1000, Number(process.env.VENDOR_READ_CACHE_TTL_MS || 3000));
const VENDOR_QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.VENDOR_QUERY_TIMEOUT_MS || 4500));
const PENDING_FALLBACK_COOLDOWN_MS = Math.max(2000, Number(process.env.PENDING_FALLBACK_COOLDOWN_MS || 3000));
const PENDING_FALLBACK_LOOKBACK_MS = Math.max(30000, Number(process.env.PENDING_FALLBACK_LOOKBACK_MS || 180000));
const vendorReadCache = new Map();
const pendingFallbackCache = new Map();

const getVendorCache = (key) => {
  const row = vendorReadCache.get(key);
  if (!row) return null;
  if (row.expiresAt <= Date.now()) {
    vendorReadCache.delete(key);
    return null;
  }
  return row.value;
};

const setVendorCache = (key, value, ttlMs = VENDOR_READ_CACHE_TTL_MS) => {
  vendorReadCache.set(key, {
    value,
    expiresAt: Date.now() + Math.max(1000, Number(ttlMs) || VENDOR_READ_CACHE_TTL_MS),
  });
};

const getOrBuildVendorCache = async ({ key, ttlMs = VENDOR_READ_CACHE_TTL_MS, build }) => {
  const cached = getVendorCache(key);
  if (cached) return cached;
  const payload = await build();
  setVendorCache(key, payload, ttlMs);
  return payload;
};

const clearVendorCacheByPrefix = (...prefixes) => {
  const validPrefixes = prefixes.filter(Boolean);
  if (!validPrefixes.length) {
    vendorReadCache.clear();
    return;
  }
  for (const key of vendorReadCache.keys()) {
    if (validPrefixes.some((prefix) => key.startsWith(prefix))) {
      vendorReadCache.delete(key);
    }
  }
};

const normalizeOtpValue = (value) => String(value || "").trim().replace(/\D/g, "");

const getVendorIdVariants = (vendorId) => {
  const normalized = String(vendorId || "").trim();
  if (!normalized) return [];
  const variants = [normalized];
  if (mongoose.isValidObjectId(normalized)) {
    variants.push(new mongoose.Types.ObjectId(normalized));
  }
  return variants;
};

const sanitizeRideForVendor = (ride) => {
  if (!ride) return ride;

  const safeRide = typeof ride.toObject === "function" ? ride.toObject() : { ...ride };
  delete safeRide.pinCode;
  delete safeRide.dropPinCode;
  delete safeRide.pickupOtpAttempts;
  delete safeRide.pickupOtpLockedUntil;

  return safeRide;
};

const computeEarningFromRide = async (ride) => {
  const rate = await getCommissionRate();
  const grossFare = Number(ride?.receipt?.total ?? ride?.fare ?? 0) || 0;
  const commission = Math.max(0, Number((grossFare * rate).toFixed(2)));
  const incentive = Number(ride?.driverIncentive || 0) || 0;
  const tip = Number(ride?.driverTip || 0) || 0;
  const netEarning = Math.max(0, Number((grossFare - commission + incentive + tip).toFixed(2)));
  return { grossFare, commission, incentive, tip, netEarning, commissionRate: rate };
};

const recordVendorEarning = async (vendorId, ride) => {
  if (!vendorId || !ride?.bookingId) return null;
  const vendorDoc = await vendor.findById(vendorId);
  if (!vendorDoc) return null;

  vendorDoc.earningsLedger = vendorDoc.earningsLedger || [];
  const already = vendorDoc.earningsLedger.some((row) => row.bookingId === ride.bookingId);
  if (already) return vendorDoc;

  const earning = await computeEarningFromRide(ride);
  vendorDoc.earningsLedger.unshift({
    id: `leg_${Date.now()}`,
    bookingId: ride.bookingId,
    grossFare: earning.grossFare,
    commission: earning.commission,
    incentive: earning.incentive,
    tip: earning.tip,
    netEarning: earning.netEarning,
    note: "Ride completed",
    createdAt: new Date(),
  });
  vendorDoc.earningsLedger = vendorDoc.earningsLedger.slice(0, 200);

  vendorDoc.payoutBalance = Number(vendorDoc.payoutBalance || 0) + earning.netEarning;
  vendorDoc.walletBalance = Number(vendorDoc.walletBalance || 0) + earning.netEarning;
  vendorDoc.walletTransactions = vendorDoc.walletTransactions || [];
  vendorDoc.walletTransactions.unshift({
    id: `wtx_${Date.now()}`,
    type: "credit",
    amount: earning.netEarning,
    note: `Ride earning ${ride.bookingId}`,
    createdAt: new Date(),
    balanceAfter: vendorDoc.walletBalance,
    ref: ride.bookingId,
  });
  vendorDoc.walletTransactions = vendorDoc.walletTransactions.slice(0, 200);
  await vendorDoc.save();
  return vendorDoc;
};

const ensureVendorAuth = (req, res) => {
  if (!req.auth?.sub || req.auth.role !== "vendor") {
    res.status(401).json({ message: "Unauthorized" });
    return false;
  }

  return true;
};

const ensureVendorIsActive = async (vendorId) => {
  if (!vendorId) return null;
  const vendorDoc = await vendor.findById(vendorId).select("status kycStatus");
  if (!vendorDoc || vendorDoc.status !== "active") return null;
  return vendorDoc;
};

const buildAdminRidePayload = (ride, userId, extra = {}) => ({
  bookingId: ride?.bookingId,
  status: ride?.status,
  userId: String(userId),
  driver: ride?.driver,
  from: { lat: ride?.fromLat, lon: ride?.fromLon, address: ride?.fromAddress },
  to: { lat: ride?.toLat, lon: ride?.toLon, address: ride?.toAddress },
  fare: ride?.fare,
  etaMinutes: ride?.etaMinutes,
  currentPosition: ride?.currentPosition,
  route: ride?.route,
  ...extra,
});

const ensureAdminAuth = (req, res) => {
  if (!req.auth?.sub || req.auth.role !== "admin") {
    res.status(403).json({ message: "Admin access is required" });
    return false;
  }

  return true;
};

const computeVendorKycStatusFromDocs = (docs = []) => {
  const docByType = new Map(docs.map((doc) => [doc.docType, doc.status]));

  let nextStatus = "not_submitted";

  if (REQUIRED_KYC_DOC_TYPES.every((docType) => docByType.has(docType))) {
    const statuses = REQUIRED_KYC_DOC_TYPES.map((docType) => docByType.get(docType));

    if (statuses.every((status) => status === "approved")) {
      nextStatus = "approved";
    } else if (statuses.some((status) => status === "rejected")) {
      nextStatus = "rejected";
    } else {
      nextStatus = "pending";
    }
  } else if (docs.length > 0) {
    nextStatus = "pending";
  }

  return nextStatus;
};

const recalculateVendorKycStatus = async (vendorId, options = {}) => {
  try {
    const { docs: providedDocs = null, persist = true } = options;

    // If SKIP_KYC_CHECK is enabled, always return "approved"
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    if (skipKycCheck) {
      if (persist) {
        await vendor.findByIdAndUpdate(vendorId, { kycStatus: "approved" }).catch(err => {
          console.error("Failed to persist KYC status (skipped):", err?.message);
        });
      }
      return "approved";
    }

    const docs = Array.isArray(providedDocs)
      ? providedDocs
      : await vendorDocument
          .find({ vendorId, docType: { $in: REQUIRED_KYC_DOC_TYPES } })
          .select("docType status")
          .lean();

    const nextStatus = computeVendorKycStatusFromDocs(docs);

    if (persist) {
      await vendor.findByIdAndUpdate(vendorId, { kycStatus: nextStatus });
      clearVendorCacheByPrefix(
        `vendor:me:${String(vendorId)}`,
        `vendor:settings:${String(vendorId)}`
      );
    }

    return nextStatus;
  } catch (error) {
    console.error("recalculateVendorKycStatus error:", error?.message || error);

    // Fallback to "pending" on error, or "approved" if SKIP_KYC_CHECK is true
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    return skipKycCheck ? "approved" : "pending";
  }
};

const normalizeNumberPlate = (numberPlate) => String(numberPlate || "").replace(/\s+/g, "").toUpperCase();

const createToken = (vendorUser) => {
  if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is not configured");
  }

  return jwt.sign(
    {
      sub: vendorUser._id.toString(),
      email: vendorUser.email,
      role: "vendor",
    },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );
};

const sanitizeVendor = (vendorDoc) => {
  const vendorUser = vendorDoc.toObject();
  delete vendorUser.password;
  return vendorUser;
};

const createResetToken = () => {
  const otp = `${Math.floor(100000 + Math.random() * 900000)}`;
  const tokenHash = crypto.createHash("sha256").update(otp).digest("hex");

  return {
    otp,
    tokenHash,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  };
};

const sendResetPasswordEmail = async (targetEmail, fullName, otp, role) => {
  const transporter = createEmailTransport();
  if (!transporter) {
    throw new Error("EMAIL_SERVICE_UNAVAILABLE");
  }

  await transporter.sendMail({
    from: `SamCab Security <${process.env.SMTP_USER}>`,
    to: targetEmail,
    subject: "Your SamCab password reset OTP",
    text: `Hi ${fullName},\n\nYour OTP for password reset is: ${otp}\nRole: ${role}\nThis OTP expires in 10 minutes.`,
    html: `
      <p>Hi ${fullName},</p>
      <p>Your OTP for password reset is:</p>
      <h2 style="letter-spacing: 4px;">${otp}</h2>
      <p>Role: <strong>${role}</strong></p>
      <p>This OTP expires in 10 minutes.</p>
    `,
  });
};

const getDisplayNameParts = (fullName, fallbackEmail = "") => {
  const trimmed = String(fullName || "").trim();

  if (!trimmed) {
    const fallback = fallbackEmail.split("@")[0] || "Vendor";
    return { firstName: fallback, lastName: "" };
  }

  const parts = trimmed.split(" ").filter(Boolean);
  return {
    firstName: parts[0] || "Vendor",
    lastName: parts.slice(1).join(" "),
  };
};

const getOrCreateSocialVendor = async ({ email, fullName = "", avatarUrl = "", provider = "social" }) => {
  const normalizedEmail = email?.trim().toLowerCase();

  if (!normalizedEmail) {
    return null;
  }

  const existing = await vendor.findOne({ email: normalizedEmail }).select("+password");
  if (existing) {
    let changed = false;

    if (!existing.avatarUrl && avatarUrl) {
      existing.avatarUrl = avatarUrl;
      changed = true;
    }

    if (changed) {
      await existing.save();
    }

    return existing;
  }

  const { firstName, lastName } = getDisplayNameParts(fullName, normalizedEmail);
  const generatedPassword = crypto.randomBytes(24).toString("hex");
  const hashpassword = await bcrypt.hash(generatedPassword, 10);

  const created = await vendor.create({
    firstName,
    lastName,
    email: normalizedEmail,
    mobile: `social-${provider}-${Date.now()}`,
    password: hashpassword,
    avatarUrl: avatarUrl || "",
  });

  return created;
};

export const register = async (req, res) => {
  try {
    const { firstName, lastName, email, mobile, password } = req.body;
    const normalizedEmail = email?.trim().toLowerCase();

    //console.log("Request Body:", req.body);

    // Validation
    if (!firstName || !lastName || !email || !mobile || !password) {
      return res.status(400).json({
        message: "All fields are required",
      });
    }

    const existingUser = await vendor.findOne({ email: normalizedEmail });

    if (existingUser) {
      return res.status(409).json({
        message: "User already exists",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = await vendor.create({
      firstName,
      lastName,
      email: normalizedEmail,
      mobile,
      password: hashedPassword,
    });

    const safeVendor = await vendor.findById(newUser._id);
    const token = createToken(newUser);

    return res.status(201).json({
      message: "Registration successful",
      vendor: safeVendor,
      token,
    });

  } catch (error) {
    console.error("Register Error:", error);

    return res.status(500).json({
      message: "Internal Server Error",
    });
  }
};


export const login = async (req, res) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = email?.trim().toLowerCase();

    // Validation
    if (!email || !password) {
      return res.status(400).json({
        message: "Email and password are required",
      });
    }

    // Check user exists
    const existingUser = await vendor.findOne({ email: normalizedEmail }).select("+password");

    if (!existingUser) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    if (existingUser.status && existingUser.status !== "active") {
      return res.status(403).json({ message: `Account ${existingUser.status}` });
    }

    // Compare password (NO hashing here)
    const isMatch = await bcrypt.compare(password, existingUser.password);

    if (!isMatch) {
      return res.status(401).json({
        message: "Invalid password",
      });
    }

    const token = createToken(existingUser);
    const safeVendor = sanitizeVendor(existingUser);

    return res.status(200).json({
      message: "Login successful",
      vendor: safeVendor,
      token,
    });

  } catch (error) {
    console.error("Login Error:", error);

    return res.status(500).json({
      message: "Server Error",
    });
  }
};

export const googleOAuthVendorLogin = async (req, res) => {
  try {
    const { code } = req.body;

    if (!code) {
      return res.status(400).json({ message: "Authorization code is required" });
    }

    const clientId = process.env.GOOGLE_CLIENT_ID;
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET;

    if (!clientId || !clientSecret) {
      return res.status(500).json({ message: "Google OAuth is not configured" });
    }

    const oauthClient = new OAuth2Client(clientId, clientSecret, "postmessage");
    const tokenResponse = await oauthClient.getToken(code);
    const idToken = tokenResponse.tokens?.id_token;

    if (!idToken) {
      return res.status(400).json({ message: "Unable to validate Google token" });
    }

    const ticket = await oauthClient.verifyIdToken({
      idToken,
      audience: clientId,
    });

    const payload = ticket.getPayload();
    const email = payload?.email;

    if (!email) {
      return res.status(400).json({ message: "Google account email not available" });
    }

    const vendorUser = await getOrCreateSocialVendor({
      email,
      fullName: payload?.name || "",
      avatarUrl: payload?.picture || "",
      provider: "google-vendor",
    });

    if (!vendorUser) {
      return res.status(400).json({ message: "Unable to login vendor with Google" });
    }

    const token = createToken(vendorUser);
    const safeVendor = sanitizeVendor(vendorUser);

    return res.status(200).json({
      message: "Google vendor login successful",
      vendor: safeVendor,
      token,
    });
  } catch (error) {
    console.error("google oauth vendor login error:", error?.message || error);
    return res.status(400).json({ message: "Google vendor login failed" });
  }
};

export const appleOAuthVendorLogin = async (req, res) => {
  try {
    const { idToken, fullName } = req.body;

    if (!idToken) {
      return res.status(400).json({ message: "Apple identity token is required" });
    }

    const appleClientId = process.env.APPLE_CLIENT_ID;
    if (!appleClientId) {
      return res.status(500).json({ message: "Apple OAuth is not configured" });
    }

    const claims = await appleSigninAuth.verifyIdToken(idToken, {
      audience: appleClientId,
      ignoreExpiration: false,
    });

    const email = claims?.email;
    if (!email) {
      return res.status(400).json({ message: "Apple account email not available" });
    }

    const vendorUser = await getOrCreateSocialVendor({
      email,
      fullName: fullName || "",
      avatarUrl: "",
      provider: "apple-vendor",
    });

    if (!vendorUser) {
      return res.status(400).json({ message: "Unable to login vendor with Apple" });
    }

    const token = createToken(vendorUser);
    const safeVendor = sanitizeVendor(vendorUser);

    return res.status(200).json({
      message: "Apple vendor login successful",
      vendor: safeVendor,
      token,
    });
  } catch (error) {
    console.error("apple oauth vendor login error:", error?.message || error);
    return res.status(400).json({ message: "Apple vendor login failed" });
  }
};

export const me = async (req, res) => {
  try {
    if (!req.auth?.sub || req.auth.role !== "vendor") {
      return res.status(401).json({
        message: "Unauthorized",
      });
    }

    const cacheKey = `vendor:me:${String(req.auth.sub)}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 3000,
      build: async () => {
        const currentVendor = await vendor.findById(req.auth.sub).maxTimeMS(VENDOR_QUERY_TIMEOUT_MS).lean();

        if (!currentVendor) {
          return { status: 404, body: { message: "Vendor not found" } };
        }

        // Keep runtime dispatch presence aligned with persisted availability.
        if (currentVendor.status === "active" && currentVendor.isOnline) {
          setDriverOnline(req.auth.sub, currentVendor.activeVehicleId || null);
        }

        return { status: 200, body: { vendor: currentVendor } };
      },
    });

    return res.status(payload.status).json(payload.body);
  } catch (error) {
    console.error("Vendor me error:", error);
    return res.status(500).json({
      message: "Server Error",
    });
  }
};

export const getVendorSettings = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const cacheKey = `vendor:settings:${String(req.auth.sub)}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 5000,
      build: async () => {
        const currentVendor = await vendor.findById(req.auth.sub).select("vendorSettings").maxTimeMS(VENDOR_QUERY_TIMEOUT_MS).lean();
        if (!currentVendor) {
          return { status: 404, body: { message: "Vendor not found" } };
        }
        return {
          status: 200,
          body: {
            settings: {
              ...DEFAULT_VENDOR_SETTINGS,
              ...(currentVendor.vendorSettings || {}),
            },
          },
        };
      },
    });

    return res.status(payload.status).json(payload.body);
  } catch (error) {
    console.error("getVendorSettings error:", error);
    return res.status(500).json({ message: "Unable to fetch settings" });
  }
};

export const updateVendorSettings = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const payload = sanitizeVendorSettings(req.body || {});
    const updatedVendor = await vendor.findByIdAndUpdate(
      req.auth.sub,
      { vendorSettings: payload },
      { new: true, runValidators: true }
    ).select("vendorSettings");

    if (!updatedVendor) {
      return res.status(404).json({ message: "Vendor not found" });
    }

    return res.status(200).json({
      message: "Settings updated successfully",
      settings: {
        ...DEFAULT_VENDOR_SETTINGS,
        ...(updatedVendor.vendorSettings || {}),
      },
    });
  } catch (error) {
    console.error("updateVendorSettings error:", error);
    return res.status(500).json({ message: "Unable to update settings" });
  }
};

export const updateVendor = async (req, res) => {
  try {
    const { id } = req.params;

    if (!req.auth || req.auth.sub !== id || req.auth.role !== "vendor") {
      return res.status(403).json({
        message: "You are not allowed to update this profile",
      });
    }

    const updates = { ...req.body };
    delete updates.password;

    if (updates.email) {
      updates.email = updates.email.trim().toLowerCase();
    }

    const updatedVendor = await vendor.findByIdAndUpdate(
      id,
      updates,
      { new: true, runValidators: true }
    );

    if (!updatedVendor) {
      return res.status(404).json({
        message: "Vendor not found",
      });
    }

    clearVendorCacheByPrefix(
      `vendor:me:${String(req.auth.sub)}`,
      `vendor:settings:${String(req.auth.sub)}`
    );

    return res.status(200).json({
      message: "Profile updated successfully",
      vendor: updatedVendor,
    });
  } catch (error) {
    console.error("Update Vendor Error:", error);
    return res.status(500).json({
      message: "Server Error",
    });
  }
};

export const forgotPassword = async (req, res) => {
  try {
    const { email } = req.body;
    const normalizedEmail = email?.trim().toLowerCase();

    if (!normalizedEmail) {
      return res.status(400).json({
        message: "Email is required",
      });
    }

    const forgotCheck = checkForgotAllowed("vendor", normalizedEmail);
    if (!forgotCheck.allowed) {
      res.setHeader("Retry-After", String(forgotCheck.retryAfterSec));
      return res.status(429).json({ message: "Too many OTP requests. Please try again later." });
    }

    if (!isEmailTransportConfigured()) {
      return res.status(503).json({
        message: "Email service is not configured yet. Please set SMTP variables in backend .env",
      });
    }

    recordForgotAttempt("vendor", normalizedEmail);

    const existingUser = await vendor.findOne({ email: normalizedEmail });

    if (existingUser) {
      const resetToken = createResetToken();
      existingUser.resetPasswordTokenHash = resetToken.tokenHash;
      existingUser.resetPasswordExpiresAt = resetToken.expiresAt;
      await existingUser.save();

      const fullName = `${existingUser.firstName || ""} ${existingUser.lastName || ""}`.trim() || "Vendor";
      try {
        await sendResetPasswordEmail(existingUser.email, fullName, resetToken.otp, "vendor");
      } catch (mailError) {
        console.error("vendor forgot-password mail error:", mailError?.message || mailError);
        if (mailError?.message === "EMAIL_SERVICE_UNAVAILABLE") {
          return res.status(503).json({
            message: "Email service is not configured yet. Please set SMTP variables in backend .env",
          });
        }
      }
    }

    return res.status(200).json({
      message: "If this email is registered, an OTP has been sent.",
    });
  } catch (error) {
    console.error("Vendor forgot password error:", error);
    return res.status(500).json({
      message: "Unable to process forgot password request right now",
    });
  }
};

export const resetPassword = async (req, res) => {
  try {
    const { email, otp, password } = req.body;

    const normalizedEmail = email?.trim().toLowerCase();

    if (!normalizedEmail || !otp || !password) {
      return res.status(400).json({
        message: "Email, OTP and new password are required",
      });
    }

    const resetCheck = checkResetAllowed("vendor", normalizedEmail);
    if (!resetCheck.allowed) {
      res.setHeader("Retry-After", String(resetCheck.retryAfterSec));
      return res.status(429).json({ message: "Too many invalid attempts. Try again later." });
    }

    const tokenHash = crypto.createHash("sha256").update(String(otp)).digest("hex");

    const existingUser = await vendor.findOne({
      email: normalizedEmail,
      resetPasswordTokenHash: tokenHash,
      resetPasswordExpiresAt: { $gt: new Date() },
    });

    if (!existingUser) {
      recordResetFailure("vendor", normalizedEmail);
      return res.status(400).json({
        message: "Invalid or expired reset token",
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    existingUser.password = hashedPassword;
    existingUser.resetPasswordTokenHash = null;
    existingUser.resetPasswordExpiresAt = null;
    await existingUser.save();
    clearResetFailures("vendor", normalizedEmail);

    return res.status(200).json({
      message: "Password reset successful",
    });
  } catch (error) {
    console.error("Vendor reset password error:", error);
    return res.status(400).json({
      message: "Invalid or expired reset token",
    });
  }
};

export const uploadKycDocument = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { docType } = req.body;
    const file = req.file;

    if (!docType || !kycDocTypes.includes(docType)) {
      return res.status(400).json({
        message: "Invalid document type",
      });
    }

    if (!file) {
      return res.status(400).json({
        message: "Document file is required",
      });
    }

    const allowedMimeTypes = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp"]);
    if (!allowedMimeTypes.has(String(file.mimetype || "").toLowerCase())) {
      return res.status(400).json({
        message: "Unsupported file type. Use PDF, JPG, PNG, or WEBP",
      });
    }

    const existingDoc = await vendorDocument.findOne({ vendorId: req.auth.sub, docType });

    if (existingDoc) {
      existingDoc.fileUrl = "";
      existingDoc.publicId = "";
      existingDoc.fileData = file.buffer;
      existingDoc.mimeType = file.mimetype;
      existingDoc.status = existingDoc.status === "rejected" ? "resubmitted" : "pending";
      existingDoc.reviewNote = "";
      existingDoc.reviewedBy = "";
      existingDoc.reviewedAt = null;
      await existingDoc.save();
    } else {
      await vendorDocument.create({
        vendorId: req.auth.sub,
        docType,
        fileUrl: "",
        publicId: "",
        fileData: file.buffer,
        mimeType: file.mimetype,
        status: "pending",
      });
    }

    const kycStatus = await recalculateVendorKycStatus(req.auth.sub);

    return res.status(200).json({
      message: "Document uploaded successfully",
      kycStatus,
    });
  } catch (error) {
    console.error("uploadKycDocument error:", error);
    return res.status(500).json({
      message: error?.message || "Unable to upload document",
    });
  }
};

export const getMyKycDocuments = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    // If SKIP_KYC_CHECK is enabled, return empty documents with approved status
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    if (skipKycCheck) {
      return res.status(200).json({
        documents: [],
        kycStatus: "approved",
      });
    }

    const documents = await vendorDocument
      .find({ vendorId: req.auth.sub }, { fileData: 0 })
      .sort({ createdAt: -1 })
      .lean();

    const requiredDocs = documents.filter((doc) => REQUIRED_KYC_DOC_TYPES.includes(doc.docType));

    let kycStatus = "pending";
    try {
      const recalculated = await recalculateVendorKycStatus(req.auth.sub, { docs: requiredDocs, persist: false });
      if (recalculated) {
        kycStatus = recalculated;
      }
    } catch (recalcErr) {
      console.error("recalculateVendorKycStatus failed:", recalcErr?.message || recalcErr);
    }

    return res.status(200).json({
      documents,
      kycStatus,
    });
  } catch (error) {
    console.error("getMyKycDocuments error:", error);

    // Fallback: if SKIP_KYC_CHECK is true, return empty array with approved status
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    if (skipKycCheck) {
      return res.status(200).json({
        documents: [],
        kycStatus: "approved",
      });
    }

    return res.status(500).json({
      message: "Unable to fetch KYC documents",
      error: process.env.NODE_ENV === "production" ? undefined : error.message,
    });
  }
};

export const downloadMyKycDocument = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { docType } = req.params;

    if (!docType || !kycDocTypes.includes(docType)) {
      return res.status(400).json({ message: "Invalid document type" });
    }

    const document = await vendorDocument.findOne({ vendorId: req.auth.sub, docType });

    if (!document) {
      return res.status(404).json({ message: "Document not found" });
    }

    if (document.fileData) {
      const raw = document.fileData;
      const buffer = Buffer.isBuffer(raw)
        ? raw
        : Buffer.from(raw?.buffer || raw?.data || []);

      if (!buffer || buffer.length === 0) {
        return res.status(404).json({ message: "Document not found" });
      }

      res.setHeader("Content-Type", document.mimeType || "application/octet-stream");
      res.setHeader("Content-Disposition", `inline; filename=\"${docType}\"`);
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
      res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
      return res.end(buffer);
    }

    if (document.fileUrl) {
      return res.redirect(document.fileUrl);
    }

    return res.status(404).json({ message: "Document not found" });
  } catch (error) {
    console.error("downloadMyKycDocument error:", error);
    return res.status(500).json({ message: "Unable to download document" });
  }
};

export const getMyKycStatus = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const currentVendor = await vendor.findById(req.auth.sub).select("kycStatus").lean();

    if (!currentVendor) {
      return res.status(404).json({
        message: "Vendor not found",
      });
    }

    // If SKIP_KYC_CHECK is enabled, return approved status immediately
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    if (skipKycCheck) {
      return res.status(200).json({
        kycStatus: "approved",
      });
    }

    // Recalculate from documents but avoid DB write on every read for better latency.
    let effectiveKycStatus = currentVendor.kycStatus || "pending";
    try {
      const recalculated = await recalculateVendorKycStatus(req.auth.sub, { persist: false });
      if (recalculated) {
        effectiveKycStatus = recalculated;
      }
    } catch (recalcErr) {
      console.error("recalculateVendorKycStatus failed, using cached status:", recalcErr?.message || recalcErr);
    }

    return res.status(200).json({
      kycStatus: effectiveKycStatus,
    });
  } catch (error) {
    console.error("getMyKycStatus error:", error);

    // Fallback: if SKIP_KYC_CHECK is true, return approved even on error
    const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";
    if (skipKycCheck) {
      return res.status(200).json({
        kycStatus: "approved",
      });
    }

    return res.status(500).json({
      message: "Unable to fetch KYC status",
      error: process.env.NODE_ENV === "production" ? undefined : error.message,
    });
  }
};

export const adminListPendingKyc = async (req, res) => {
  try {
    if (!ensureAdminAuth(req, res)) {
      return;
    }

    const pendingDocs = await vendorDocument
      .find({ status: { $in: ["pending", "resubmitted"] } })
      .select("vendorId docType status reviewNote reviewedBy reviewedAt createdAt updatedAt fileUrl mimeType")
      .populate("vendorId", "firstName lastName email mobile kycStatus")
      .sort({ updatedAt: -1 })
      .lean();

    const vendorIds = [...new Set(
      pendingDocs
        .map((doc) => String(doc?.vendorId?._id || doc?.vendorId || "").trim())
        .filter(Boolean)
    )];

    const [vendorProfiles, vehicles] = await Promise.all([
      vendor
        .find({ _id: { $in: vendorIds } }, "firstName lastName email mobile kycStatus activeVehicleId")
        .populate("activeVehicleId", "model numberPlate vehicleType")
        .lean(),
      vehicle
        .find({ vendorId: { $in: vendorIds }, isActive: { $ne: false } })
        .select("vendorId model numberPlate vehicleType updatedAt")
        .sort({ updatedAt: -1 })
        .lean(),
    ]);

    const vehicleByVendorId = new Map();
    for (const item of vehicles) {
      const key = String(item?.vendorId || "").trim();
      if (key && !vehicleByVendorId.has(key)) {
        vehicleByVendorId.set(key, item);
      }
    }

    const profileByVendorId = new Map();
    for (const profile of vendorProfiles) {
      const key = String(profile?._id || "").trim();
      if (key) {
        profileByVendorId.set(key, profile);
      }
    }

    const enrichedDocs = pendingDocs.map((doc) => {
      const vendorId = String(doc?.vendorId?._id || doc?.vendorId || "").trim();
      const profile = profileByVendorId.get(vendorId);
      const selectedVehicle = profile?.activeVehicleId || vehicleByVendorId.get(vendorId) || null;

      return {
        ...doc,
        vendorId: {
          _id: vendorId,
          firstName: doc?.vendorId?.firstName || profile?.firstName || "",
          lastName: doc?.vendorId?.lastName || profile?.lastName || "",
          email: doc?.vendorId?.email || profile?.email || "",
          mobile: doc?.vendorId?.mobile || profile?.mobile || "",
          kycStatus: doc?.vendorId?.kycStatus || profile?.kycStatus || "pending",
        },
        vehicle: selectedVehicle
          ? {
              model: selectedVehicle.model || "",
              numberPlate: selectedVehicle.numberPlate || "",
              vehicleType: selectedVehicle.vehicleType || "",
            }
          : null,
      };
    });

    const vendorQueueMap = new Map();
    for (const doc of enrichedDocs) {
      const vendorId = String(doc?.vendorId?._id || "").trim();
      if (!vendorId) continue;

      if (!vendorQueueMap.has(vendorId)) {
        const name = `${doc?.vendorId?.firstName || ""} ${doc?.vendorId?.lastName || ""}`.trim() || "Vendor";
        vendorQueueMap.set(vendorId, {
          vendorId,
          vendorName: name,
          email: doc?.vendorId?.email || "",
          mobile: doc?.vendorId?.mobile || "",
          kycStatus: doc?.vendorId?.kycStatus || "pending",
          carName: doc?.vehicle?.model || "-",
          carNumber: doc?.vehicle?.numberPlate || "-",
          carType: doc?.vehicle?.vehicleType || "-",
          pendingCount: 0,
          lastSubmittedAt: null,
          documents: [],
        });
      }

      const entry = vendorQueueMap.get(vendorId);
      entry.pendingCount += 1;
      entry.documents.push(doc);

      const submittedAt = new Date(doc?.updatedAt || doc?.createdAt || 0).getTime();
      const latest = new Date(entry.lastSubmittedAt || 0).getTime();
      if (!entry.lastSubmittedAt || submittedAt > latest) {
        entry.lastSubmittedAt = doc?.updatedAt || doc?.createdAt || null;
      }
    }

    const vendors = [...vendorQueueMap.values()].sort(
      (a, b) => new Date(b.lastSubmittedAt || 0).getTime() - new Date(a.lastSubmittedAt || 0).getTime()
    );

    return res.status(200).json({
      documents: enrichedDocs,
      vendors,
    });
  } catch (error) {
    console.error("adminListPendingKyc error:", error);
    return res.status(500).json({
      message: "Unable to fetch pending KYC documents",
    });
  }
};

export const adminReviewKycDocument = async (req, res) => {
  try {
    if (!ensureAdminAuth(req, res)) {
      return;
    }

    const { documentId } = req.params;
    const { action, reviewNote = "" } = req.body;

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({
        message: "Action must be either approve or reject",
      });
    }

    if (action === "reject" && !String(reviewNote).trim()) {
      return res.status(400).json({
        message: "Review note is required for rejection",
      });
    }

    const nextStatus = action === "approve" ? "approved" : "rejected";
    const reviewedAt = new Date();
    const updatedDocument = await vendorDocument.findOneAndUpdate(
      { _id: documentId },
      {
        $set: {
          status: nextStatus,
          reviewNote: String(reviewNote || "").trim(),
          reviewedBy: req.auth.sub,
          reviewedAt,
        },
      },
      {
        new: true,
        runValidators: true,
        projection: "vendorId docType status reviewNote reviewedBy reviewedAt updatedAt",
      }
    ).lean();

    if (!updatedDocument) {
      return res.status(404).json({
        message: "KYC document not found",
      });
    }

    const kycStatus = await recalculateVendorKycStatus(updatedDocument.vendorId);
    clearVendorCacheByPrefix(
      `vendor:me:${String(updatedDocument.vendorId)}`,
      `vendor:settings:${String(updatedDocument.vendorId)}`
    );

    return res.status(200).json({
      message: `KYC document ${action}d successfully`,
      document: updatedDocument,
      kycStatus,
    });
  } catch (error) {
    console.error("adminReviewKycDocument error:", error);
    return res.status(500).json({
      message: "Unable to review KYC document",
    });
  }
};

export const adminViewKycDocument = async (req, res) => {
  try {
    if (!ensureAdminAuth(req, res)) {
      return;
    }

    const { documentId } = req.params;
    const document = await vendorDocument
      .findById(documentId)
      .select("docType mimeType fileData fileUrl");

    if (!document) {
      return res.status(404).json({
        message: "KYC document not found",
      });
    }

    const rawFileData = document.fileData;
    const buffer = Buffer.isBuffer(rawFileData)
      ? rawFileData
      : rawFileData?.buffer
        ? Buffer.from(rawFileData.buffer)
        : null;

    if (buffer?.length) {
      const mimeType = String(document.mimeType || "application/octet-stream").trim();
      const fileExt = mimeType.includes("/") ? mimeType.split("/").pop() : "bin";
      const safeExt = String(fileExt || "bin").replace(/[^a-zA-Z0-9]/g, "") || "bin";
      const filename = `kyc-${String(document.docType || "document")}-${String(documentId)}.${safeExt}`;

      res.setHeader("Content-Type", mimeType);
      res.setHeader("Content-Disposition", `inline; filename=\"${filename}\"`);
      res.setHeader("Cache-Control", "private, max-age=60");
      res.setHeader("Content-Length", String(buffer.length));
      return res.status(200).send(buffer);
    }

    if (document.fileUrl) {
      return res.status(302).redirect(document.fileUrl);
    }

    return res.status(404).json({
      message: "Document file content is unavailable",
    });
  } catch (error) {
    console.error("adminViewKycDocument error:", error);
    return res.status(500).json({
      message: "Unable to open KYC document",
    });
  }
};

export const addVehicle = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { vehicleType, model, color, numberPlate } = req.body;

    if (!vehicleType || !model || !color || !numberPlate) {
      return res.status(400).json({
        message: "vehicleType, model, color and numberPlate are required",
      });
    }

    const normalizedNumberPlate = normalizeNumberPlate(numberPlate);
    const normalizedType = String(vehicleType || "").trim().toLowerCase();

    if (!vehicleTypes.includes(normalizedType)) {
      return res.status(400).json({
        message: "Invalid vehicle type",
      });
    }
    const existingVehicle = await vehicle.findOne({ numberPlate: normalizedNumberPlate });

    if (existingVehicle) {
      return res.status(409).json({
        message: "Vehicle with this number plate already exists",
      });
    }

    const newVehicle = await vehicle.create({
      vendorId: req.auth.sub,
      vehicleType: normalizedType,
      model,
      color,
      numberPlate: normalizedNumberPlate,
      isActive: true,
    });

    return res.status(201).json({
      message: "Vehicle added successfully",
      vehicle: newVehicle,
    });
  } catch (error) {
    console.error("addVehicle error:", error?.message || error);

    if (error?.code === 11000) {
      return res.status(409).json({
        message: "Vehicle with this number plate already exists",
      });
    }

    if (error?.name === "ValidationError") {
      const firstKey = Object.keys(error.errors || {})[0];
      const detail = firstKey ? error.errors[firstKey]?.message : "Validation failed";
      return res.status(400).json({ message: detail || "Validation error" });
    }

    return res.status(500).json({
      message: error?.message || "Unable to add vehicle",
    });
  }
};

export const getMyVehicles = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const cacheKey = `vendor:vehicles:${String(req.auth.sub)}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 5000,
      build: async () => {
        const vehicles = await vehicle.find({ vendorId: req.auth.sub }).sort({ createdAt: -1 }).maxTimeMS(VENDOR_QUERY_TIMEOUT_MS).lean();
        return { vehicles };
      },
    });

    return res.status(200).json(payload);
  } catch (error) {
    console.error("getMyVehicles error:", error);
    return res.status(500).json({
      message: "Unable to fetch vehicles",
    });
  }
};

export const updateVehicle = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { vehicleId } = req.params;
    const updates = { ...req.body };

    if (updates.numberPlate) {
      updates.numberPlate = normalizeNumberPlate(updates.numberPlate);
      const plateCollision = await vehicle.findOne({
        _id: { $ne: vehicleId },
        numberPlate: updates.numberPlate,
      });

      if (plateCollision) {
        return res.status(409).json({
          message: "Vehicle with this number plate already exists",
        });
      }
    }

    const updatedVehicle = await vehicle.findOneAndUpdate(
      { _id: vehicleId, vendorId: req.auth.sub },
      updates,
      { new: true, runValidators: true }
    );

    if (!updatedVehicle) {
      return res.status(404).json({
        message: "Vehicle not found",
      });
    }

    return res.status(200).json({
      message: "Vehicle updated successfully",
      vehicle: updatedVehicle,
    });
  } catch (error) {
    console.error("updateVehicle error:", error);
    return res.status(500).json({
      message: "Unable to update vehicle",
    });
  }
};

export const deleteVehicle = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { vehicleId } = req.params;
    const removedVehicle = await vehicle.findOneAndDelete({ _id: vehicleId, vendorId: req.auth.sub });

    if (!removedVehicle) {
      return res.status(404).json({
        message: "Vehicle not found",
      });
    }

    const currentVendor = await vendor.findById(req.auth.sub);
    if (currentVendor && String(currentVendor.activeVehicleId || "") === String(vehicleId)) {
      currentVendor.activeVehicleId = null;
      currentVendor.isOnline = false;
      await currentVendor.save();
      setDriverOffline(req.auth.sub);
    }

    return res.status(200).json({
      message: "Vehicle removed successfully",
    });
  } catch (error) {
    console.error("deleteVehicle error:", error);
    return res.status(500).json({
      message: "Unable to remove vehicle",
    });
  }
};

export const setVendorAvailability = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const { isOnline, vehicleId } = req.body;

    if (typeof isOnline !== "boolean") {
      return res.status(400).json({
        message: "isOnline must be a boolean",
      });
    }

    const currentVendor = await vendor.findById(req.auth.sub);
    if (!currentVendor) {
      return res.status(404).json({
        message: "Vendor not found",
      });
    }

    if (currentVendor.status !== "active") {
      return res.status(403).json({ message: `Account ${currentVendor.status}` });
    }

    if (isOnline) {
      // Fast path: trust persisted KYC status.
      // Recovery path: if stale, recalculate once and persist before blocking.
      // RELAXED MODE: Allow vendors to go online even without KYC for testing
      const skipKycCheck = String(process.env.SKIP_KYC_CHECK || "false").toLowerCase() === "true";

      if (!skipKycCheck && currentVendor.kycStatus !== "approved") {
        const effectiveKycStatus = await recalculateVendorKycStatus(req.auth.sub, { persist: true });
        if (effectiveKycStatus !== "approved") {
          return res.status(400).json({
            message: "KYC must be approved before going online. Contact admin or set SKIP_KYC_CHECK=true in .env for testing",
          });
        }
        currentVendor.kycStatus = effectiveKycStatus;
      }

      let selectedVehicleId = vehicleId || currentVendor.activeVehicleId;

      if (selectedVehicleId) {
        const selectedVehicle = await vehicle.findOne({
          _id: selectedVehicleId,
          vendorId: req.auth.sub,
          isActive: { $ne: false },
        });

        if (!selectedVehicle) {
          return res.status(400).json({
            message: "Selected vehicle is not valid",
          });
        }
      } else {
        const firstVehicle = await vehicle.findOne({ vendorId: req.auth.sub, isActive: { $ne: false } });

        if (!firstVehicle) {
          return res.status(400).json({
            message: "At least one active vehicle is required to go online",
          });
        }

        selectedVehicleId = firstVehicle._id;
      }

      currentVendor.activeVehicleId = selectedVehicleId;
      setDriverOnline(req.auth.sub, selectedVehicleId);
    } else {
      setDriverOffline(req.auth.sub);
    }

    currentVendor.isOnline = isOnline;
    await currentVendor.save();
    clearVendorCacheByPrefix(
      `vendor:me:${String(req.auth.sub)}`,
      `vendor:settings:${String(req.auth.sub)}`,
      `vendor:requestGate:${String(req.auth.sub)}`
    );

    return res.status(200).json({
      message: isOnline ? "Vendor is online" : "Vendor is offline",
      isOnline: currentVendor.isOnline,
      activeVehicleId: currentVendor.activeVehicleId,
    });
  } catch (error) {
    console.error("setVendorAvailability error:", error);
    return res.status(500).json({
      message: "Unable to update availability",
    });
  }
};

export const updateLocation = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const vendorDoc = await ensureVendorIsActive(req.auth.sub);
    if (!vendorDoc) {
      return res.status(403).json({ message: "Account inactive" });
    }

    const { lat, lon } = req.body || {};

    if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lon))) {
      return res.status(400).json({ message: "lat and lon are required" });
    }

    const location = setDriverLocation(req.auth.sub, { lat: Number(lat), lon: Number(lon) });

    return res.status(200).json({
      message: "Location updated",
      location,
    });
  } catch (error) {
    console.error("updateLocation error:", error);
    return res.status(500).json({ message: "Unable to update location" });
  }
};

export const logout = async (req, res) => {
  return res.status(200).json({
    message: "Logout successful",
  });
};

const findRideForBooking = async (bookingId, options = {}) => {
  const normalizedBookingId = String(bookingId || "").trim();
  if (!normalizedBookingId) return null;

  const vendorId = String(options?.vendorId || "").trim();
  const vendorIdVariants = getVendorIdVariants(vendorId);
  const statusList = Array.isArray(options?.statuses) ? options.statuses.filter(Boolean) : [];

  const query = { "rides.bookingId": normalizedBookingId };
  if (vendorIdVariants.length) {
    query["rides.driver.vendorId"] = { $in: vendorIdVariants };
  }
  if (statusList.length) {
    query["rides.status"] = { $in: statusList };
  }

  const projection = { _id: 1, mobile: 1, email: 1, firstName: 1, lastName: 1, "rides.$": 1 };

  // Always query by bookingId first (indexed), then verify other conditions in-app
  let user = await User.findOne(
    { "rides.bookingId": normalizedBookingId },
    projection
  ).maxTimeMS(VENDOR_QUERY_TIMEOUT_MS);

  if (!user || !user.rides?.[0]) return null;

  const ride = user.rides[0];
  if (vendorIdVariants.length && !vendorIdVariants.includes(String(ride?.driver?.vendorId || ""))) {
    return null;
  }
  if (statusList.length && !statusList.includes(String(ride?.status || ""))) {
    return null;
  }

  return { user, rideIndex: 0 };
};

const redispatchRide = async ({ ride, userId }) => {
  if (!ride || !userId) return { shortlisted: [] };

  const acceptWindowSec = RIDE_REDISPATCH_WINDOW_SEC;
  const pickup = { lat: ride.fromLat, lon: ride.fromLon };
  const drop = { lat: ride.toLat, lon: ride.toLon };

  const handleNoDriverTimeout = async () => {
    try {
      const freshUser = await User.findById(userId).select("rides");
      if (!freshUser) return;
      const idx = (freshUser.rides || []).findIndex((r) => r.bookingId === ride.bookingId);
      if (idx === -1) return;
      const freshRide = freshUser.rides[idx];
      if (freshRide.status && freshRide.status !== "searching") return;

      freshRide.status = "no_driver";
      freshUser.rides[idx] = freshRide;
      await freshUser.save();

      publishRideEvent(userId, {
        type: "ride_status",
        bookingId: ride.bookingId,
        status: freshRide.status,
        ride: freshRide,
        note: "No driver accepted in time",
      });

      broadcastRideUpdate(buildAdminRidePayload(freshRide, userId, { status: "no_driver" }));
      markRideUnavailable(ride.bookingId);
    } catch (err) {
      console.error("ride redispatch timeout", err?.message || err);
    }
  };

  const attempt = async (radiusKm, limit) =>
    await dispatchRideRequest({
      bookingId: ride.bookingId,
      userId,
      pickup,
      drop,
      fare: ride.fare,
      distanceKm: ride.distanceKm,
      etaMinutes: ride.etaMinutes,
      radiusKm,
      limit,
      acceptWindowSec,
      sequential: true,
      onTimeout: handleNoDriverTimeout,
    }) || { shortlisted: [] };

  let shortlist = (await attempt(3, 5)).shortlisted || [];
  if (!shortlist.length) {
    shortlist = (await attempt(7, 8)).shortlisted || [];
  }

  if (!shortlist.length) {
    const userDoc = await User.findById(userId).select("rides");
    if (userDoc) {
      const idx = (userDoc.rides || []).findIndex((r) => r.bookingId === ride.bookingId);
      if (idx !== -1) {
        const noDriverRide = userDoc.rides[idx];
        noDriverRide.status = "no_driver";
        userDoc.rides[idx] = noDriverRide;
        await userDoc.save();

        publishRideEvent(userId, {
          type: "ride_status",
          bookingId: ride.bookingId,
          status: "no_driver",
          ride: noDriverRide,
          note: "No nearby drivers",
        });

        broadcastRideUpdate(buildAdminRidePayload(noDriverRide, userId, { status: "no_driver" }));
      }
    }
    markRideUnavailable(ride.bookingId);
  }

  return { shortlisted: shortlist };
};

export const acceptRideRequest = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const vendorDoc = await ensureVendorIsActive(req.auth.sub);
    if (!vendorDoc) return res.status(403).json({ message: "Account inactive" });

    const bookingId = String(req.params?.bookingId || "").trim();
    const { vehicleId } = req.body || {};

    const match = await findRideForBooking(bookingId);
    if (!match) {
      return res.status(404).json({ message: "Ride not found" });
    }

    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];
    const rideStatus = String(ride?.status || "").toLowerCase();

    // The socket pending queue is only an optimization. If it is stale or has been
    // rebuilt after a reconnect, the ride record in MongoDB should still be the
    // source of truth for accept/reject decisions.
    const pendingForVendor = getPendingRideRequestsForVendor(req.auth.sub);
    const hasPending = pendingForVendor.some((row) => String(row?.bookingId || "") === bookingId);
    const isAcceptableStatus = ["searching", "pending"].includes(rideStatus);
    if (!hasPending && !isAcceptableStatus) {
      if (String(ride?.driver?.vendorId || "") === String(req.auth.sub)) {
        return res.status(200).json({
          message: "Ride already accepted by you",
          ride,
        });
      }
      return res.status(409).json({ message: "Ride already assigned" });
    }

    if (!hasPending && isAcceptableStatus) {
      console.warn("acceptRideRequest proceeding without socket pending state", {
        bookingId,
        vendorId: String(req.auth.sub),
        rideStatus,
      });
    }

    if (ride.status && !["searching", "pending"].includes(String(ride.status))) {
      if (String(ride?.driver?.vendorId || "") === String(req.auth.sub)) {
        return res.status(200).json({
          message: "Ride already accepted by you",
          ride,
        });
      }
      return res.status(409).json({ message: "Ride already assigned" });
    }

    const vendorUser = await vendor.findById(req.auth.sub).select("firstName lastName mobile avatarUrl rating activeVehicleId").lean();
    if (!vendorUser) {
      return res.status(404).json({ message: "Vendor not found" });
    }

    const normalizedVehicleId = String(vehicleId || "").trim();
    let chosenVehicle = null;
    if (normalizedVehicleId) {
      if (!mongoose.isValidObjectId(normalizedVehicleId)) {
        return res.status(400).json({ message: "Invalid vehicle selection" });
      }
      chosenVehicle = await vehicle.findOne({ _id: normalizedVehicleId, vendorId: req.auth.sub, isActive: { $ne: false } });
    }
    const activeVehicleId = String(vendorUser.activeVehicleId || "").trim();
    if (!chosenVehicle && activeVehicleId && mongoose.isValidObjectId(activeVehicleId)) {
      chosenVehicle = await vehicle.findOne({ _id: activeVehicleId, vendorId: req.auth.sub, isActive: { $ne: false } });
    }

    if (!chosenVehicle) {
      return res.status(400).json({ message: "Active vehicle required to accept ride" });
    }

    ride.status = "driver_assigned";
    ride.driver = {
      name: `${vendorUser.firstName} ${vendorUser.lastName}`.trim(),
      phone: vendorUser.mobile || "",
      vehicle: chosenVehicle?.model || ride.driver?.vehicle || "",
      plate: chosenVehicle?.numberPlate || ride.driver?.plate || "",
      photoUrl: vendorUser.avatarUrl || "",
      rating: vendorUser.rating || null,
      vendorId: String(req.auth.sub),
    };

    if (ride.pickupTiming === "schedule") {
      ride.scheduledStatus = "dispatched";
    }

    const updatePayload = {
      "rides.$.status": "driver_assigned",
      "rides.$.driver": ride.driver,
    };
    if (ride.pickupTiming === "schedule") {
      updatePayload["rides.$.scheduledStatus"] = "dispatched";
    }

    // Atomic lock: only one vendor can move searching -> driver_assigned.
    const updateResult = await User.updateOne(
      {
        _id: user._id,
        rides: {
          $elemMatch: {
            bookingId,
            status: { $in: ["searching", "pending"] },
          },
        },
      },
      {
        $set: updatePayload,
      }
    );

    if (!updateResult?.modifiedCount) {
      const latest = await findRideForBooking(bookingId);
      const latestRide = latest?.user?.rides?.[latest?.rideIndex ?? -1];
      if (String(latestRide?.driver?.vendorId || "") === String(req.auth.sub || "")) {
        return res.status(200).json({ message: "Ride already accepted by you", ride: latestRide });
      }
      if (latestRide?.status && latestRide.status !== "searching") {
        return res.status(409).json({ message: "Ride already assigned" });
      }
      return res.status(409).json({ message: "Ride already assigned" });
    }

    const latest = await findRideForBooking(bookingId);
    const latestRide = latest?.user?.rides?.[latest?.rideIndex ?? -1];
    if (latestRide) {
      ride.status = latestRide.status;
      ride.driver = latestRide.driver;
      ride.scheduledStatus = latestRide.scheduledStatus;
    }

    // Side effects should never flip a successful accept into a failed API response.
    try {
      publishRideEvent(user._id, {
        type: "ride_status",
        bookingId,
        status: "driver_assigned",
        driver: ride.driver,
        ride,
      });

      emitUserEvent(user._id, "driver_assigned", { bookingId, ride });

      broadcastRideUpdate({
        bookingId,
        status: "driver_assigned",
        userId: String(user._id),
        driver: ride.driver,
        from: { lat: ride.fromLat, lon: ride.fromLon, address: ride.fromAddress },
        to: { lat: ride.toLat, lon: ride.toLon, address: ride.toAddress },
        fare: ride.fare,
      });

      markRideAssigned(bookingId, req.auth.sub);
    } catch (notifyError) {
      console.error("acceptRideRequest side-effects error:", notifyError?.message || notifyError);
    }

    clearVendorCacheByPrefix(
      `vendor:activeRide:${String(req.auth.sub)}`,
      `vendor:rides:${String(req.auth.sub)}`,
      `vendor:earnings:${String(req.auth.sub)}`
    );

    return res.status(200).json({
      message: "Ride accepted",
      ride,
    });
  } catch (error) {
    console.error("acceptRideRequest error:", error);

    // Concurrent accept/update race: convert ambiguous server error into deterministic status.
    if (error?.name === "VersionError") {
      try {
        const { bookingId } = req.params;
        const latest = await findRideForBooking(bookingId);
        if (latest) {
          const latestRide = latest.user?.rides?.[latest.rideIndex];
          if (String(latestRide?.driver?.vendorId || "") === String(req.auth?.sub || "")) {
            return res.status(200).json({ message: "Ride already accepted by you", ride: latestRide });
          }
          if (latestRide?.status && latestRide.status !== "searching") {
            return res.status(409).json({ message: "Ride already assigned" });
          }
        }
      } catch (raceResolveError) {
        console.error("acceptRideRequest race resolve failed:", raceResolveError?.message || raceResolveError);
      }
    }

    return res.status(500).json({ message: "Unable to accept ride" });
  }
};

export const rejectRideRequest = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) {
      return;
    }

    const vendorDoc = await ensureVendorIsActive(req.auth.sub);
    if (!vendorDoc) return res.status(403).json({ message: "Account inactive" });

    const { bookingId } = req.params;
    const pendingForVendor = getPendingRideRequestsForVendor(req.auth.sub);
    const hasPending = pendingForVendor.some((row) => String(row?.bookingId || "") === String(bookingId || ""));
    if (!hasPending) {
      return res.status(404).json({ message: "Ride not found" });
    }

    const match = await findRideForBooking(bookingId);
    if (!match) {
      return res.status(404).json({ message: "Ride not found" });
    }

    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];

    if (ride.status && ride.status !== "searching") {
      return res.status(400).json({ message: "Ride already assigned" });
    }

    ride.driver = {};
    ride.status = "searching";
    await User.updateOne(
      { _id: user._id, "rides.bookingId": bookingId },
      { $set: { "rides.$.status": "searching", "rides.$.driver": {} } }
    );

    publishRideEvent(user._id, {
      type: "ride_status",
      bookingId,
      status: ride.status,
      note: "Driver rejected, moving to next",
      ride,
    });

    broadcastRideUpdate(buildAdminRidePayload(ride, user._id, { status: ride.status }));

    advanceRideDispatch(bookingId);

    return res.status(200).json({
      message: "Ride rejected, next driver will be tried",
      ride,
    });
  } catch (error) {
    console.error("rejectRideRequest error:", error);
    return res.status(500).json({ message: "Unable to reject ride" });
  }
};

export const getPendingRideRequests = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
    res.set("Surrogate-Control", "no-store");

    const cacheKey = `vendor:requestGate:${String(req.auth.sub)}`;
    const vendorDoc = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 5000,
      build: async () => vendor.findById(req.auth.sub).select("status isOnline").lean(),
    });
    if (!vendorDoc || vendorDoc.status !== "active" || !vendorDoc.isOnline) {
      return res.status(200).json({ requests: [] });
    }

    let pending = getPendingRideRequestsForVendor(req.auth.sub);

    // Recovery fallback: if dispatch memory was cleared (server restart/hot reload),
    // surface only very recent searching rides so vendors can still accept.
    if (!pending.length) {
      const vendorKey = String(req.auth.sub || "").trim();
      const now = Date.now();
      const lastFallbackAt = Number(pendingFallbackCache.get(vendorKey) || 0);
      if (now - lastFallbackAt < PENDING_FALLBACK_COOLDOWN_MS) {
        return res.status(200).json({ requests: [], serverTs: now });
      }
      pendingFallbackCache.set(vendorKey, now);

      const lookback = new Date(now - PENDING_FALLBACK_LOOKBACK_MS);
      const fallbackRows = await User.aggregate([
        {
          $match: {
            rides: {
              $elemMatch: {
                status: { $in: ["searching", "pending"] },
                bookedAt: { $gte: lookback },
                pickupTiming: "now",
              },
            },
          },
        },
        { $unwind: "$rides" },
        {
          $match: {
            "rides.status": { $in: ["searching", "pending"] },
            "rides.bookedAt": { $gte: lookback },
            "rides.pickupTiming": "now",
            $or: [
              { "rides.driver.vendorId": { $exists: false } },
              { "rides.driver.vendorId": null },
              { "rides.driver.vendorId": "" },
            ],
          },
        },
        { $sort: { "rides.bookedAt": -1 } },
        { $limit: 8 },
        {
          $project: {
            bookingId: "$rides.bookingId",
            pickup: "$rides.fromAddress",
            drop: "$rides.toAddress",
            fare: "$rides.fare",
            distanceKm: "$rides.distanceKm",
            etaMinutes: "$rides.etaMinutes",
            bookedAt: "$rides.bookedAt",
          },
        },
      ]).option({ maxTimeMS: VENDOR_QUERY_TIMEOUT_MS });

      pending = (fallbackRows || [])
        .map((row) => ({
          bookingId: String(row.bookingId || ""),
          pickup: row.pickup || "-",
          drop: row.drop || "-",
          fare: Number(row.fare || 0),
          distanceKm: Number(row.distanceKm || 0),
          etaMinutes: Number(row.etaMinutes || 0),
          expiresInSec: Math.max(
            1,
            Math.floor(PENDING_FALLBACK_LOOKBACK_MS / 1000) -
              Math.floor((now - new Date(row.bookedAt || now).getTime()) / 1000)
          ),
        }))
        .filter((row) => row.bookingId);
    }

    return res.status(200).json({
      requests: pending,
      serverTs: Date.now(),
    });
  } catch (error) {
    console.error("getPendingRideRequests error:", error);
    return res.status(500).json({ message: "Unable to fetch pending ride requests" });
  }
};

export const getActiveRide = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    const vendorId = String(req.auth.sub);
    const activeStatuses = new Set(["driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);
    const terminalStatuses = new Set(["completed", "cancelled"]);
    const preStartStatuses = new Set(["driver_assigned", "arriving", "confirmed", "en_route"]);
    const preStartStaleMs = Math.max(120000, Number(process.env.PRESTART_STALE_MS || 20 * 60 * 1000));
    const vendorIdVariants = getVendorIdVariants(vendorId);

    const cacheKey = `vendor:activeRide:${vendorId}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 2500,
      build: async () => {
        const rows = await User.aggregate([
          { $match: { "rides.driver.vendorId": { $in: vendorIdVariants } } },
          { $unwind: "$rides" },
          {
            $match: {
              "rides.driver.vendorId": { $in: vendorIdVariants },
              "rides.status": { $in: [...Array.from(activeStatuses), ...Array.from(terminalStatuses)] },
            },
          },
          { $sort: { "rides.bookedAt": -1 } },
          { $limit: 40 },
          {
            $project: {
              firstName: 1,
              lastName: 1,
              email: 1,
              mobile: 1,
              ride: "$rides",
            },
          },
        ]).option({ maxTimeMS: VENDOR_QUERY_TIMEOUT_MS });

        if (!rows.length) {
          return { ride: null };
        }

        const terminalByBookingId = new Map();
        for (const row of rows) {
          const bookingId = String(row?.ride?.bookingId || "").trim();
          const status = String(row?.ride?.status || "").trim();
          if (!bookingId || !terminalStatuses.has(status)) continue;
          if (!terminalByBookingId.has(bookingId)) {
            terminalByBookingId.set(bookingId, status);
          }
        }

        // Self-heal stale active duplicates created by historical bookingId collisions.
        if (terminalByBookingId.size) {
          const bookingIds = [...terminalByBookingId.keys()];
          await User.updateMany(
            {
              "rides.bookingId": { $in: bookingIds },
              "rides.driver.vendorId": { $in: vendorIdVariants },
            },
            {
              $set: {
                "rides.$[r].status": "completed",
                "rides.$[r].completedAt": new Date(),
              },
            },
            {
              arrayFilters: [
                {
                  "r.bookingId": { $in: bookingIds },
                  "r.driver.vendorId": { $in: vendorIdVariants },
                  "r.status": { $in: Array.from(activeStatuses) },
                },
              ],
            }
          );
        }

        const stalePreStartBookingIds = [];
        rows.forEach((row) => {
          const status = String(row?.ride?.status || "").trim();
          if (!preStartStatuses.has(status)) return;
          if (row?.ride?.pinVerifiedAt) return;
          const bookedAtMs = new Date(row?.ride?.bookedAt || 0).getTime();
          if (!Number.isFinite(bookedAtMs)) return;
          if ((Date.now() - bookedAtMs) > preStartStaleMs) {
            const bookingId = String(row?.ride?.bookingId || "").trim();
            if (bookingId) stalePreStartBookingIds.push(bookingId);
          }
        });

        if (stalePreStartBookingIds.length) {
          await User.updateMany(
            {
              "rides.bookingId": { $in: stalePreStartBookingIds },
              "rides.driver.vendorId": { $in: vendorIdVariants },
            },
            {
              $set: {
                "rides.$[r].status": "no_driver",
              },
            },
            {
              arrayFilters: [
                {
                  "r.bookingId": { $in: stalePreStartBookingIds },
                  "r.driver.vendorId": { $in: vendorIdVariants },
                  "r.status": { $in: Array.from(preStartStatuses) },
                },
              ],
            }
          );
        }

        const staleSet = new Set(stalePreStartBookingIds.map(String));
        const activeRow = rows.find((row) => {
          const bookingId = String(row?.ride?.bookingId || "").trim();
          const status = String(row?.ride?.status || "").trim();
          if (!activeStatuses.has(status)) return false;
          if (bookingId && terminalByBookingId.has(bookingId)) return false;
          if (bookingId && staleSet.has(bookingId)) return false;
          return true;
        });

        if (!activeRow) {
          return { ride: null };
        }

        const row = activeRow;
        return {
          user: {
            id: String(row._id),
            name: `${row.firstName || ""} ${row.lastName || ""}`.trim(),
            email: row.email,
            mobile: row.mobile,
          },
          ride: sanitizeRideForVendor(row.ride),
        };
      },
    });

    return res.status(200).json(payload);
  } catch (error) {
    console.error("getActiveRide error:", error);
    return res.status(500).json({ message: "Unable to fetch active ride" });
  }
};

export const listVendorRides = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    const vendorId = String(req.auth.sub);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit) || 30));
    const cacheKey = `vendor:rides:${vendorId}:${limit}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 3000,
      build: async () => {
        const commissionRate = await getCommissionRate();
        const rows = await User.aggregate([
          { $match: { "rides.driver.vendorId": vendorId } },
          { $unwind: "$rides" },
          { $match: { "rides.driver.vendorId": vendorId } },
          { $sort: { "rides.bookedAt": -1 } },
          { $limit: limit },
          {
            $project: {
              firstName: 1,
              lastName: 1,
              email: 1,
              mobile: 1,
              ride: "$rides",
            },
          },
        ]).option({ maxTimeMS: VENDOR_QUERY_TIMEOUT_MS });

        return {
          rides: rows.map((row) => ({
            user: {
              id: String(row._id),
              name: `${row.firstName || ""} ${row.lastName || ""}`.trim(),
              email: row.email,
              mobile: row.mobile,
            },
            ride: sanitizeRideForVendor(row.ride),
          })),
          commissionRate,
        };
      },
    });

    return res.status(200).json(payload);
  } catch (error) {
    console.error("listVendorRides error:", error);
    return res.status(500).json({ message: "Unable to fetch rides" });
  }
};

export const updateRideStatusVendor = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    const vendorDoc = await ensureVendorIsActive(req.auth.sub);
    if (!vendorDoc) return res.status(403).json({ message: "Account inactive" });

    const { bookingId } = req.params;
    const { status, etaMinutes, currentPosition, pickupOtp, dropPin, reason } = req.body || {};

    if (!bookingId) {
      return res.status(400).json({ message: "Booking ID is required" });
    }

    const allowedStatuses = ["driver_assigned", "arriving", "ongoing", "completed", "cancelled", "confirmed", "en_route"];
    if (status && !allowedStatuses.includes(status)) {
      return res.status(400).json({ message: "Invalid ride status" });
    }

    const match = await findRideForBooking(bookingId, {
      vendorId: String(req.auth.sub),
    });
    if (!match) {
      return res.status(404).json({ message: "Ride not found" });
    }

    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];

    if (ride?.driver?.vendorId !== String(req.auth.sub)) {
      return res.status(403).json({ message: "Not your ride" });
    }

    if (ride.status === "completed" || ride.status === "cancelled") {
      clearVendorCacheByPrefix(
        `vendor:activeRide:${String(req.auth.sub)}`,
        `vendor:rides:${String(req.auth.sub)}`,
        `vendor:earnings:${String(req.auth.sub)}`
      );
      return res.status(200).json({
        message: "Ride is no longer active",
        ride: sanitizeRideForVendor(ride),
        closed: true,
      });
    }

    const nextStatus = status || ride.status;

    if (nextStatus === "ongoing" && !ride.pinVerifiedAt) {
      const now = new Date();
      if (ride.pickupOtpLockedUntil && new Date(ride.pickupOtpLockedUntil) > now) {
        const retryAfterSec = Math.max(1, Math.ceil((new Date(ride.pickupOtpLockedUntil).getTime() - now.getTime()) / 1000));
        return res.status(429).json({
          message: `Too many invalid OTP attempts. Try again after ${retryAfterSec} seconds.`,
          retryAfterSec,
        });
      }

      const providedOtp = normalizeOtpValue(pickupOtp);
      const expectedOtp = normalizeOtpValue(ride.pinCode);

      if (!providedOtp) {
        return res.status(400).json({ message: "Pickup OTP verification is required before starting ride" });
      }

      if (!expectedOtp) {
        return res.status(400).json({ message: "Pickup OTP is unavailable for this ride" });
      }

      if (expectedOtp !== providedOtp) {
        const nextAttempts = Number(ride.pickupOtpAttempts || 0) + 1;

        let retryAfterSec = 0;
        const otpUpdate = {
          "rides.$.pickupOtpAttempts": nextAttempts,
        };
        if (nextAttempts >= MAX_PICKUP_OTP_ATTEMPTS) {
          const lockedUntil = new Date(now.getTime() + PICKUP_OTP_LOCK_MINUTES * 60 * 1000);
          otpUpdate["rides.$.pickupOtpLockedUntil"] = lockedUntil;
          retryAfterSec = Math.ceil((lockedUntil.getTime() - now.getTime()) / 1000);
        }

        await User.updateOne(
          { _id: user._id, "rides.bookingId": bookingId },
          { $set: otpUpdate }
        );

        if (nextAttempts >= MAX_PICKUP_OTP_ATTEMPTS) {
          return res.status(429).json({
            message: `Too many invalid OTP attempts. Try again after ${retryAfterSec} seconds.`,
            retryAfterSec,
          });
        }

        const attemptsLeft = Math.max(0, MAX_PICKUP_OTP_ATTEMPTS - nextAttempts);
        return res.status(401).json({ message: `Invalid pickup OTP. ${attemptsLeft} attempt(s) left.` });
      }

      ride.pinVerifiedAt = new Date();
      ride.pickupOtpAttempts = 0;
      ride.pickupOtpLockedUntil = null;
    }

    if (nextStatus === "completed") {
      const providedDropPin = normalizeOtpValue(dropPin);
      const expectedDropPin = normalizeOtpValue(ride.dropPinCode || ride.pinCode);

      if (!providedDropPin) {
        return res.status(400).json({ message: "Drop PIN is required to end the ride" });
      }

      if (!expectedDropPin) {
        return res.status(400).json({ message: "Drop PIN is unavailable for this ride" });
      }

      if (providedDropPin !== expectedDropPin) {
        return res.status(401).json({ message: "Invalid drop PIN" });
      }

      // Allow the ride to complete even if the pickup OTP step was skipped in the vendor flow.
      // If the ride was already started, keep the original verification timestamp.
      ride.pinVerifiedAt = ride.pinVerifiedAt || new Date();
      ride.completedAt = ride.completedAt || new Date();

      const existingReceipt = ride.receipt || {};
      const subtotal = Number.isFinite(Number(existingReceipt.subtotal))
        ? Number(existingReceipt.subtotal)
        : Number(ride.fare || 0);
      const tax = Number.isFinite(Number(existingReceipt.tax))
        ? Number(existingReceipt.tax)
        : Math.round(subtotal * 0.05);
      const total = Number.isFinite(Number(existingReceipt.total))
        ? Number(existingReceipt.total)
        : subtotal + tax;

      ride.receipt = {
        ...existingReceipt,
        subtotal,
        tax,
        total,
        currency: existingReceipt.currency || "INR",
      };

      if (!ride.paymentType) {
        ride.paymentType = "cash";
      }
    }

    if (nextStatus === "cancelled") {
      ride.cancelledAt = ride.cancelledAt || new Date();
      ride.cancellationReason = String(reason || "Cancelled by vendor").trim();
    }

    const previousStatus = ride.status;
    if (nextStatus) ride.status = nextStatus;
    if (Number.isFinite(Number(etaMinutes))) {
      ride.etaMinutes = Number(etaMinutes);
    }
    if (currentPosition && Number.isFinite(Number(currentPosition.lat)) && Number.isFinite(Number(currentPosition.lon))) {
      ride.currentPosition = {
        lat: Number(currentPosition.lat),
        lon: Number(currentPosition.lon),
        updatedAt: new Date(),
      };
    }

    const setDoc = {
      "rides.$.status": ride.status,
      "rides.$.etaMinutes": Number.isFinite(Number(ride.etaMinutes)) ? Number(ride.etaMinutes) : 0,
      "rides.$.pinVerifiedAt": ride.pinVerifiedAt || null,
      "rides.$.pickupOtpAttempts": Number(ride.pickupOtpAttempts || 0),
      "rides.$.pickupOtpLockedUntil": ride.pickupOtpLockedUntil || null,
    };

    if (ride.currentPosition && Number.isFinite(Number(ride.currentPosition.lat)) && Number.isFinite(Number(ride.currentPosition.lon))) {
      setDoc["rides.$.currentPosition"] = {
        lat: Number(ride.currentPosition.lat),
        lon: Number(ride.currentPosition.lon),
        updatedAt: ride.currentPosition.updatedAt || new Date(),
      };
    }
    if (ride.completedAt) {
      setDoc["rides.$.completedAt"] = ride.completedAt;
    }
    if (ride.receipt) {
      setDoc["rides.$.receipt"] = ride.receipt;
    }
    if (ride.paymentStatus) {
      setDoc["rides.$.paymentStatus"] = ride.paymentStatus;
    }
    if (ride.paymentType) {
      setDoc["rides.$.paymentType"] = ride.paymentType;
    }
    if (ride.cancelledAt) {
      setDoc["rides.$.cancelledAt"] = ride.cancelledAt;
    }
    if (typeof ride.cancellationReason === "string") {
      setDoc["rides.$.cancellationReason"] = ride.cancellationReason;
    }

    await User.updateOne(
      {
        _id: user._id,
        rides: {
          $elemMatch: {
            bookingId,
            "driver.vendorId": String(req.auth.sub),
          },
        },
      },
      { $set: setDoc }
    );

    clearVendorCacheByPrefix(
      `vendor:activeRide:${String(req.auth.sub)}`,
      `vendor:rides:${String(req.auth.sub)}`,
      `vendor:earnings:${String(req.auth.sub)}`
    );

    // Send response immediately — side effects run in background
    res.status(200).json({
      message: "Ride updated",
      ride: sanitizeRideForVendor(ride),
    });

    if (["completed", "cancelled"].includes(String(nextStatus || ""))) {
      const terminalUpdate = {
        "rides.$[r].status": nextStatus,
      };
      if (nextStatus === "completed") {
        terminalUpdate["rides.$[r].completedAt"] = ride.completedAt || new Date();
      }
      if (nextStatus === "cancelled") {
        terminalUpdate["rides.$[r].cancelledAt"] = ride.cancelledAt || new Date();
        terminalUpdate["rides.$[r].cancellationReason"] = String(ride.cancellationReason || "Cancelled by vendor").trim();
      }

      User.updateMany(
        {
          "rides.bookingId": bookingId,
          "rides.driver.vendorId": String(req.auth.sub),
        },
        { $set: terminalUpdate },
        {
          arrayFilters: [
            {
              "r.bookingId": bookingId,
              "r.driver.vendorId": String(req.auth.sub),
              "r.status": { $in: ["driver_assigned", "arriving", "ongoing", "confirmed", "en_route"] },
            },
          ],
        }
      ).catch(e => console.error("terminal updateMany bg error:", e?.message));
    }

    // Background: record earnings, emit events, broadcast
    try {
      if (nextStatus === "completed") {
        recordVendorEarning(ride?.driver?.vendorId, ride).catch(e => console.error("recordVendorEarning bg error:", e?.message));
      }

      publishRideEvent(user._id, { type: "ride_status", bookingId, ride });

      if (nextStatus === "ongoing" && previousStatus !== "ongoing") {
        emitUserEvent(user._id, "ride_started", { bookingId, ride });
      }
      if (nextStatus === "completed" && previousStatus !== "completed") {
        emitUserEvent(user._id, "ride_completed", { bookingId, ride });
        emitVendorEvent(ride?.driver?.vendorId, "ride_completed", { bookingId, ride: sanitizeRideForVendor(ride) });
      }
      if (nextStatus === "cancelled") {
        emitUserEvent(user._id, "ride_cancelled", { bookingId, ride });
        emitVendorEvent(ride?.driver?.vendorId, "ride_cancelled", { bookingId, ride: sanitizeRideForVendor(ride) });
      }

      broadcastRideUpdate({
        bookingId,
        status: ride.status,
        userId: String(user._id),
        driver: ride.driver,
        from: { lat: ride.fromLat, lon: ride.fromLon, address: ride.fromAddress },
        to: { lat: ride.toLat, lon: ride.toLon, address: ride.toAddress },
        fare: ride.fare,
        currentPosition: ride.currentPosition,
        etaMinutes: ride.etaMinutes,
      });
    } catch (bgErr) {
      console.error("updateRideStatus background error:", bgErr?.message);
    }
    return;
  } catch (error) {
    console.error("updateRideStatusVendor error:", error);
    return res.status(500).json({ message: "Unable to update ride" });
  }
};

export const sendRideChatMessageVendor = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    const { bookingId } = req.params;
    const { text } = req.body || {};

    if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });
    if (!String(text || "").trim()) return res.status(400).json({ message: "Message text is required" });

    const match = await findRideForBooking(bookingId);
    if (!match) return res.status(404).json({ message: "Ride not found" });

    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];
    if (ride?.driver?.vendorId !== String(req.auth.sub)) {
      return res.status(403).json({ message: "Not your ride" });
    }

    const chatMsg = { from: "driver", text: String(text).trim(), sentAt: new Date() };
    await User.updateOne(
      { _id: user._id, "rides.bookingId": bookingId },
      { $push: { "rides.$.chatMessages": { $each: [chatMsg], $slice: -50 } } }
    );
    ride.chatMessages = [...(ride.chatMessages || []), chatMsg].slice(-50);

    publishRideEvent(user._id, {
      type: "chat_message",
      bookingId,
      from: "driver",
      text: text.trim(),
      sentAt: new Date(),
    });

    return res.status(200).json({ message: "Message sent", chat: ride.chatMessages });
  } catch (error) {
    console.error("sendRideChatMessageVendor error", error);
    return res.status(500).json({ message: "Unable to send chat" });
  }
};

export const getMaskedCallNumberVendor = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;

    const { bookingId } = req.params;
    if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });

    const match = await findRideForBooking(bookingId);
    if (!match) return res.status(404).json({ message: "Ride not found" });

    const { user, rideIndex } = match;
    const ride = user.rides[rideIndex];
    if (ride?.driver?.vendorId !== String(req.auth.sub)) {
      return res.status(403).json({ message: "Not your ride" });
    }

    const maskNumber = process.env.MASK_NUMBER || "+911234567890";

    return res.status(200).json({
      maskNumber,
      riderNumber: user.mobile,
      note: "Dial maskNumber; system should bridge to rider",
    });
  } catch (error) {
    console.error("getMaskedCallNumberVendor error", error);
    return res.status(500).json({ message: "Unable to get masked number" });
  }
};

export const getEarningsSummary = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;
    const vendorDoc = await ensureVendorIsActive(req.auth.sub);
    if (!vendorDoc) return res.status(403).json({ message: "Account inactive" });

    const cacheKey = `vendor:earnings:${String(req.auth.sub)}`;
    const payload = await getOrBuildVendorCache({
      key: cacheKey,
      ttlMs: 3000,
      build: async () => {
        const [doc, settings] = await Promise.all([
          vendor.findById(req.auth.sub).select("earningsLedger payoutBalance walletBalance walletTransactions payoutHistory").maxTimeMS(VENDOR_QUERY_TIMEOUT_MS).lean(),
          AdminSettings.findOne().maxTimeMS(VENDOR_QUERY_TIMEOUT_MS).lean(),
        ]);
    const now = new Date();
    const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfWeek = new Date(now);
    startOfWeek.setDate(startOfWeek.getDate() - startOfWeek.getDay());

    const ledger = doc?.earningsLedger || [];
    const today = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfDay).reduce((sum, r) => sum + (r.netEarning || 0), 0);
    const month = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfMonth).reduce((sum, r) => sum + (r.netEarning || 0), 0);
    const week = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfWeek).reduce((sum, r) => sum + (r.netEarning || 0), 0);
    const total = ledger.reduce((sum, r) => sum + (r.netEarning || 0), 0);
    const ridesToday = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfDay).length;
    const ridesWeek = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfWeek).length;

    const ridesThisWeek = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfWeek).length;
    const target = settings?.incentiveRidesTarget ?? 10;
    const incentiveBonus = ridesThisWeek >= target ? (settings?.incentiveBonusAmount ?? 500) : 0;

    const peakWindows = settings?.peakHourWindows || [];
    const peakBonusAmount = settings?.peakHourBonusAmount ?? 50;
    const peakBonusEarned = ledger
      .filter((r) => r.createdAt && peakWindows.some((w) => {
        const hr = new Date(r.createdAt).getHours();
        return hr >= Number(w.startHour || 0) && hr < Number(w.endHour || 24);
      }))
      .length * peakBonusAmount;

    const walletTransactions = (doc?.walletTransactions || []).slice(0, 50);
    const payoutHistory = (doc?.payoutHistory || []).slice(0, 20);

    const tipsTotal = ledger.reduce((sum, r) => sum + (r.tip || 0), 0);
    const tipsWeek = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfWeek).reduce((sum, r) => sum + (r.tip || 0), 0);
    const tipsToday = ledger.filter((r) => r.createdAt && new Date(r.createdAt) >= startOfDay).reduce((sum, r) => sum + (r.tip || 0), 0);

    const rides = ledger.slice(0, 10).map((r) => ({
      bookingId: r.bookingId || "",
      fare: r.grossFare || 0,
      commission: r.commission || 0,
      tip: r.tip || 0,
      incentive: r.incentive || 0,
      payout: r.netEarning || 0,
      createdAt: r.createdAt,
    }));

    const dailyMap = {};
    ledger.forEach((r) => {
      if (!r.createdAt) return;
      const key = new Date(r.createdAt).toISOString().slice(0, 10);
      dailyMap[key] = (dailyMap[key] || 0) + (r.netEarning || 0);
    });
    const daily = Object.entries(dailyMap).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 7).map(([date, total]) => ({ date, total }));

        return {
          earnings: {
            today,
            month,
            week,
            total,
            ridesToday,
            ridesWeek,
            tipsTotal,
            tipsWeek,
            tipsToday,
            payoutBalance: doc?.payoutBalance || 0,
            walletBalance: doc?.walletBalance || 0,
          },
          incentives: {
            ridesThisWeek,
            target,
            incentiveBonus,
            peakBonusEarned,
            peakBonusAmount,
          },
          rides,
          daily,
          walletTransactions,
          payoutHistory,
        };
      },
    });

    return res.json(payload);
  } catch (error) {
    console.error("getEarningsSummary error", error);
    return res.status(500).json({ message: "Unable to load earnings" });
  }
};

export const requestPayout = async (req, res) => {
  try {
    if (!ensureVendorAuth(req, res)) return;
    const vendorDoc = await vendor.findById(req.auth.sub);
    if (!vendorDoc || vendorDoc.status !== "active") return res.status(403).json({ message: "Account inactive" });

    const amount = Number(req.body?.amount || 0);
    const method = String(req.body?.method || "manual");
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ message: "Valid amount required" });
    }
    if (amount > Number(vendorDoc.walletBalance || 0)) {
      return res.status(400).json({ message: "Insufficient wallet balance" });
    }

    vendorDoc.walletBalance = Number(vendorDoc.walletBalance || 0) - amount;
    vendorDoc.payoutBalance = Math.max(0, Number(vendorDoc.payoutBalance || 0) - amount);
    vendorDoc.payoutHistory = vendorDoc.payoutHistory || [];
    const payout = {
      id: `pay_${Date.now()}`,
      amount,
      method,
      ref: req.body?.ref || "",
      status: "pending",
      requestedAt: new Date(),
      processedAt: null,
      note: req.body?.note || "",
    };
    vendorDoc.payoutHistory.unshift(payout);
    vendorDoc.payoutHistory = vendorDoc.payoutHistory.slice(0, 50);

    vendorDoc.walletTransactions = vendorDoc.walletTransactions || [];
    vendorDoc.walletTransactions.unshift({
      id: `wtx_${Date.now()}`,
      type: "debit",
      amount,
      note: "Payout requested",
      createdAt: new Date(),
      balanceAfter: vendorDoc.walletBalance,
      ref: payout.id,
    });
    vendorDoc.walletTransactions = vendorDoc.walletTransactions.slice(0, 200);
    await vendorDoc.save();

    return res.json({ message: "Payout requested", payout, walletBalance: vendorDoc.walletBalance });
  } catch (error) {
    console.error("requestPayout error", error);
    return res.status(500).json({ message: "Unable to request payout" });
  }
};
