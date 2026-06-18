import bcrypt from "bcrypt";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import appleSigninAuth from "apple-signin-auth";
import { OAuth2Client } from "google-auth-library";
import PDFDocument from "pdfkit";
import User from "../module/registermodule.js";
import vendor from "../module/vendormodule.js";
import vehicle from "../module/vehiclemodule.js";
import { publishRideEvent, subscribeRideEvents } from "../utils/rideEvents.js";
import { dispatchRideRequest, markRideUnavailable, broadcastRideUpdate, markRideAssigned, getIo, emitUserEvent, emitVendorEvent } from "../utils/socket.js";
import { createEmailTransport, isEmailTransportConfigured } from "../utils/emailTransport.js";
import PricingConfig from "../module/pricingmodule.js";
import AdminSettings from "../module/adminsettings.js";
import { getRazorpayClient, verifyRazorpaySignature } from "../utils/razorpay.js";
import { checkForgotAllowed, checkResetAllowed, clearResetFailures, recordForgotAttempt, recordResetFailure } from "../utils/otpGuard.js";

const JWT_SECRET = process.env.JWT_SECRET;
const USER_READ_CACHE_TTL_MS = Math.max(1000, Number(process.env.USER_READ_CACHE_TTL_MS || 3000));
const USER_QUERY_TIMEOUT_MS = Math.max(1000, Number(process.env.USER_QUERY_TIMEOUT_MS || 4500));
const userReadCache = new Map();

const getUserCache = (key) => {
    const row = userReadCache.get(key);
    if (!row) return null;
    if (row.expiresAt <= Date.now()) {
        userReadCache.delete(key);
        return null;
    }
    return row.value;
};

const setUserCache = (key, value, ttlMs = USER_READ_CACHE_TTL_MS) => {
    userReadCache.set(key, {
        value,
        expiresAt: Date.now() + Math.max(1000, Number(ttlMs) || USER_READ_CACHE_TTL_MS),
    });
};

const getOrBuildUserCache = async ({ key, ttlMs = USER_READ_CACHE_TTL_MS, build }) => {
    const cached = getUserCache(key);
    if (cached) return cached;
    const payload = await build();
    setUserCache(key, payload, ttlMs);
    return payload;
};

const createToken = (user) => {
    if (!JWT_SECRET) {
        throw new Error("JWT_SECRET is not configured");
    }
    return jwt.sign(
        {
            sub: user._id.toString(),
            email: user.email,
            role: "user",
        },
        JWT_SECRET,
        { expiresIn: "7d" }
    );
};

const sanitizeUser = (userDoc) => {
    const user = userDoc.toObject();
    delete user.password;
    return user;
};

const validateProfileInput = (payload) => {
    const errors = [];

    if (payload.firstName !== undefined && !String(payload.firstName || "").trim()) {
        errors.push("firstName cannot be empty");
    }

    if (payload.lastName !== undefined && !String(payload.lastName || "").trim()) {
        errors.push("lastName cannot be empty");
    }

    if (payload.mobile !== undefined && !String(payload.mobile || "").trim()) {
        errors.push("mobile cannot be empty");
    }

    if (payload.language !== undefined && !String(payload.language || "").trim()) {
        errors.push("language cannot be empty");
    }

    return { valid: errors.length === 0, errors };
};

const validateSavedPlaceInput = (payload) => {
    const errors = [];
    const type = String(payload?.type || "other").toLowerCase();
    const allowedTypes = ["home", "work", "other"];

    if (!allowedTypes.includes(type)) {
        errors.push("type must be home, work, or other");
    }

    const hasAddress = String(payload?.address || "").trim();
    const hasCoords = Number.isFinite(Number(payload?.lat)) && Number.isFinite(Number(payload?.lon));
    if (!hasAddress && !hasCoords) {
        errors.push("address or coordinates are required");
    }

    return { valid: errors.length === 0, errors };
};

const validateFavoriteDriverInput = (payload) => {
    const errors = [];

    if (!String(payload?.driverId || "").trim()) {
        errors.push("driverId is required");
    }

    return { valid: errors.length === 0, errors };
};

const validateTrustedContactInput = (payload) => {
    const errors = [];

    if (!String(payload?.name || "").trim()) {
        errors.push("name is required");
    }

    if (!String(payload?.phone || "").trim()) {
        errors.push("phone is required");
    }

    return { valid: errors.length === 0, errors };
};

const generatePinCode = () => `${Math.floor(1000 + Math.random() * 9000)}`;
const generateBookingId = () => {
    const ts = Date.now().toString(36).toUpperCase();
    const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
    return `SAM-${ts}-${rand}`;
};
const generateDistinctDropPin = (pickupPinCode = "") => {
    const pickup = String(pickupPinCode || "").trim();
    let next = generatePinCode();
    let attempts = 0;
    while (pickup && next === pickup && attempts < 5) {
        next = generatePinCode();
        attempts += 1;
    }
    return next;
};

const appendRideEvent = (ride, type, note = "") => {
    if (!ride) return;
    ride.events = ride.events || [];
    ride.events.unshift({ type, note, ts: new Date() });
    ride.events = ride.events.slice(0, 50);
};

const sendPushNotification = async (userId, title, body, data = {}) => {
    // Placeholder: plug FCM/APNS here
    console.log("[push]", { userId, title, body, data });
};

const sendSmsNotification = async (phone, text) => {
    // Placeholder: integrate SMS gateway
    if (!phone) return;
    console.log("[sms]", { phone, text });
};

const sendEmailNotification = async (email, subject, text) => {
    if (!email) return;
    try {
        const transporter = createEmailTransport();
        if (!transporter) return;
        await transporter.sendMail({
            from: `SamCab Alerts <${process.env.SMTP_USER}>`,
            to: email,
            subject,
            text,
        });
    } catch (err) {
        console.error("email notify failed", err?.message || err);
    }
};

const notifyRideEventChannels = async ({ user, ride, type, note = "" }) => {
    if (!user || !ride) return;
    const title = `Ride ${type.replace(/_/g, " ")}`;
    const body = `${note || "Ride update"} (${ride.bookingId})`;

    await sendPushNotification(user._id, title, body, { bookingId: ride.bookingId, type });
    await sendEmailNotification(user.email, title, body);
    await sendSmsNotification(user.mobile, `${title}: ${note || ride.status || "update"}. Booking ${ride.bookingId}`);

    // Trip share upgrade: ensure share link exists and notify trusted contacts when driver assigned/ongoing
    if (["driver_assigned", "ongoing"].includes(type)) {
        let shareLink = ride.shareLink || { token: "", expiresAt: null };
        if (!shareLink.token) {
            shareLink = {
                token: `share_${Date.now()}_${Math.floor(Math.random() * 1e4)}`,
                expiresAt: new Date(Date.now() + 2 * 60 * 60 * 1000),
            };
            await User.updateOne({ _id: user._id, "rides.bookingId": ride.bookingId }, { $set: { "rides.$.shareLink": shareLink } });
        }

        const shareUrl = `${process.env.FRONTEND_URL || "http://localhost"}/share/${shareLink.token}`;
        (user.trustedContacts || []).forEach((contact) => {
            sendSmsNotification(contact.phone, `Live trip share: ${shareUrl}`);
        });
    }
};

const autoAssignDriver = async ({ user, rideIndex, candidate }) => {
    if (!user || rideIndex === undefined || rideIndex === null || !candidate?.vendorId) return null;

    const ride = user.rides[rideIndex];
    const vendorUser = await vendor.findById(candidate.vendorId);
    if (!vendorUser) return null;

    let chosenVehicle = null;
    if (candidate.vehicleId) {
        chosenVehicle = await vehicle.findOne({ _id: candidate.vehicleId, vendorId: candidate.vendorId, isActive: true });
    }
    if (!chosenVehicle) {
        chosenVehicle = await vehicle.findOne({ vendorId: candidate.vendorId, isActive: true }).sort({ updatedAt: -1 });
    }

    ride.status = "driver_assigned";
    ride.driver = {
        name: `${vendorUser.firstName || ""} ${vendorUser.lastName || ""}`.trim(),
        phone: vendorUser.mobile || "",
        vehicle: chosenVehicle?.model || ride.driver?.vehicle || "",
        plate: chosenVehicle?.numberPlate || ride.driver?.plate || "",
        photoUrl: vendorUser.avatarUrl || "",
        rating: vendorUser.rating || null,
        vendorId: String(candidate.vendorId),
        verified: true,
        verifiedAt: new Date(),
    };

    if (ride.pickupTiming === "schedule") {
        ride.scheduledStatus = "dispatched";
    }

    user.rides[rideIndex] = ride;
    await user.save();

    publishRideEvent(user._id, {
        type: "ride_status",
        bookingId: ride.bookingId,
        status: ride.status,
        ride,
        note: "Auto-assigned to nearest driver",
        etaToPickupMinutes: candidate.etaMinutes,
    });

    await notifyRideEventChannels({ user, ride, type: "driver_assigned", note: "Auto-assigned" });

    emitUserEvent(user._id, "driver_assigned", { bookingId: ride.bookingId, ride });

    broadcastRideUpdate(buildAdminRidePayload(ride, user._id, {
        status: ride.status,
        autoAssigned: true,
        etaToPickupMinutes: candidate.etaMinutes,
        distanceToPickupKm: candidate.distance,
    }));

    markRideAssigned(ride.bookingId, candidate.vendorId);
    getIo()?.to(`vendor:${candidate.vendorId}`).emit("ride_auto_assigned", { bookingId: ride.bookingId, ride });

    return ride;
};

let scheduledWorkerStarted = false;
// Manual acceptance-only mode: rides must be accepted by vendor from request panel.
const SHOULD_AUTO_ASSIGN_RIDES = false;
export const startScheduledRideWorker = () => {
    if (scheduledWorkerStarted) return;
    scheduledWorkerStarted = true;
    const INTERVAL_MS = 30000;
    const LEAD_TIME_MS = 15 * 60 * 1000;

    setInterval(async () => {
        try {
            const cutoff = new Date(Date.now() + LEAD_TIME_MS);
            const users = await User.find({
                rides: {
                    $elemMatch: {
                        pickupTiming: "schedule",
                        scheduledStatus: { $in: ["pending", "queued"] },
                        scheduledFor: { $lte: cutoff },
                        status: { $in: ["pending", "queued", "searching"] },
                    },
                },
            })
                .select("rides firstName lastName email mobile")
                .limit(20);

            for (const user of users) {
                const rides = (user.rides || []).filter(
                    (r) => r.pickupTiming === "schedule" && ["pending", "queued"].includes(r.scheduledStatus) && r.scheduledFor && new Date(r.scheduledFor) <= cutoff
                );
                if (!rides.length) continue;

                rides.sort((a, b) => new Date(a.scheduledFor) - new Date(b.scheduledFor));

                for (const ride of rides) {
                    const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === ride.bookingId);
                    if (rideIndex === -1) continue;

                    const acceptWindowSec = 10;

                    const handleTimeout = async () => {
                        try {
                            const freshUser = await User.findById(user._id).select("rides");
                            if (!freshUser) return;
                            const idx = (freshUser.rides || []).findIndex((r) => r.bookingId === ride.bookingId);
                            if (idx === -1) return;
                            const freshRide = freshUser.rides[idx];
                            if (freshRide.status && freshRide.status !== "searching") return;

                            freshRide.status = "no_driver";
                            freshRide.scheduledStatus = "late";
                            freshUser.rides[idx] = freshRide;
                            await freshUser.save();

                            publishRideEvent(user._id, {
                                type: "ride_status",
                                bookingId: freshRide.bookingId,
                                status: freshRide.status,
                                ride: freshRide,
                                note: "Scheduled ride: no driver accepted",
                            });

                            broadcastRideUpdate(buildAdminRidePayload(freshRide, user._id, { status: "no_driver" }));
                            markRideUnavailable(freshRide.bookingId);
                        } catch (err) {
                            console.error("scheduled ride timeout", err?.message || err);
                        }
                    };

                    const dispatchResult = await dispatchRideRequest({
                        bookingId: ride.bookingId,
                        userId: user._id,
                        pickup: { lat: ride.fromLat, lon: ride.fromLon },
                        drop: { lat: ride.toLat, lon: ride.toLon },
                        fare: ride.fare,
                        distanceKm: ride.distanceKm,
                        etaMinutes: ride.etaMinutes,
                        surgeMultiplier: ride.fareBreakdown?.surgeMultiplier || 1,
                        radiusKm: 5,
                        limit: 6,
                        acceptWindowSec,
                        sequential: true,
                        onTimeout: handleTimeout,
                    });

                    const shortlist = dispatchResult.shortlisted || [];
                    const candidates = dispatchResult.candidates || [];

                    // Update ride state to queued/dispatched
                    const userToUpdate = await User.findById(user._id).select("rides");
                    if (userToUpdate) {
                        const idx = (userToUpdate.rides || []).findIndex((r) => r.bookingId === ride.bookingId);
                        if (idx !== -1) {
                            const r = userToUpdate.rides[idx];
                            if (shortlist.length) {
                                r.status = "searching";
                                r.scheduledStatus = "queued";
                                r.scheduledDispatchedAt = new Date();
                            }
                            userToUpdate.rides[idx] = r;
                            await userToUpdate.save();
                        }
                    }

                    if (SHOULD_AUTO_ASSIGN_RIDES && shortlist.length && candidates.length) {
                        const best = candidates[0];
                        await autoAssignDriver({ user, rideIndex, candidate: best });
                    }
                }
            }
        } catch (err) {
            console.error("scheduled ride worker error", err?.message || err);
        }
    }, INTERVAL_MS);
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
        const fallback = fallbackEmail.split("@")[0] || "User";
        return { firstName: fallback, lastName: "" };
    }

    const parts = trimmed.split(" ").filter(Boolean);
    return {
        firstName: parts[0] || "User",
        lastName: parts.slice(1).join(" "),
    };
};

const getOrCreateSocialUser = async ({ email, fullName = "", avatarUrl = "", provider = "social" }) => {
    const normalizedEmail = email?.trim().toLowerCase();

    if (!normalizedEmail) {
        return null;
    }

    const existing = await User.findOne({ email: normalizedEmail }).select("+password");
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

    const created = await User.create({
        firstName,
        lastName,
        email: normalizedEmail,
        mobile: `social-${provider}-${Date.now()}`,
        password: hashpassword,
        avatarUrl: avatarUrl || "",
    });

    return created;
};

const toFiniteNumber = (value, fallback = 0) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
};

const rideTypePricing = {
    bike: { base: 20, perKm: 7, perMin: 1, surgeFloor: 1 },
    auto: { base: 25, perKm: 9, perMin: 1.2, surgeFloor: 1 },
    mini: { base: 35, perKm: 11, perMin: 1.5, surgeFloor: 1 },
    sedan: { base: 50, perKm: 14, perMin: 2, surgeFloor: 1 },
    suv: { base: 70, perKm: 18, perMin: 2.5, surgeFloor: 1 },
    ev: { base: 30, perKm: 9, perMin: 1.2, surgeFloor: 1, ecoDiscount: 0.05 },
    car: { base: 40, perKm: 12, perMin: 1.7, surgeFloor: 1 },
    other: { base: 30, perKm: 10, perMin: 1.2, surgeFloor: 1 },
};

const computeDynamicFactors = ({
    demandIndex = 1,
    weatherIndex = 1,
    timeOfDayIndex = 1,
    surgeMultiplier = 1,
}) => {
    const demandFactor = Math.max(0.8, Math.min(2, demandIndex));
    const weatherFactor = Math.max(0.9, Math.min(1.5, weatherIndex));
    const timeFactor = Math.max(0.8, Math.min(1.5, timeOfDayIndex));
    const surge = Math.max(1, surgeMultiplier);
    return { demandFactor, weatherFactor, timeFactor, surge };
};

const buildFareBreakdown = ({ fare, fareBreakdown, context = {} }) => {
    const {
        vehicleType = "car",
        distanceKm = 0,
        durationMinutes = 0,
        demandIndex = 1,
        weatherIndex = 1,
        timeOfDayIndex = 1,
        surgeMultiplier = fareBreakdown?.surgeMultiplier || context?.surgeMultiplier || 1,
        fareMultiplier = context?.fareMultiplier || 1,
    } = context;

    const pricingOverride = context.pricingOverride;
    const pricing = pricingOverride || rideTypePricing[vehicleType] || rideTypePricing.car;
    const factors = computeDynamicFactors({ demandIndex, weatherIndex, timeOfDayIndex, surgeMultiplier });

    const baseFare = toFiniteNumber(fareBreakdown?.baseFare, pricing.base);
    const distanceFare = toFiniteNumber(
        fareBreakdown?.distanceFare,
        distanceKm * pricing.perKm * factors.demandFactor * factors.weatherFactor * factors.timeFactor
    );
    const timeFare = toFiniteNumber(
        fareBreakdown?.timeFare,
        durationMinutes * pricing.perMin * factors.demandFactor * factors.timeFactor
    );

    const rawSubtotal = baseFare + distanceFare + timeFare;
    const surgeAmount = toFiniteNumber(fareBreakdown?.surgeAmount, (Math.max(factors.surge, pricing.surgeFloor || 1) - 1) * rawSubtotal);
    const ecoDiscount = pricing.ecoDiscount ? Math.max(0, rawSubtotal * pricing.ecoDiscount) : 0;
    const subtotal = Math.max(0, rawSubtotal + surgeAmount - ecoDiscount);
    const taxes = toFiniteNumber(fareBreakdown?.taxes, Math.round(subtotal * 0.05));
    const total = toFiniteNumber(fareBreakdown?.total, Math.round(subtotal + taxes));
    const adjustedTotal = Math.round(total * Math.max(0.5, fareMultiplier));

    return {
        baseFare: Math.round(baseFare),
        distanceFare: Math.round(distanceFare),
        timeFare: Math.round(timeFare),
        surgeAmount: Math.round(surgeAmount),
        taxes: Math.round(taxes),
        total: adjustedTotal,
        surgeMultiplier: Math.max(1, factors.surge),
        vehicleType,
        fareMultiplier: Math.max(0.5, fareMultiplier),
    };
};

const computeEtaSeconds = ({ distanceKm = 0, isPeak = false }) => {
    const speedKmph = isPeak ? 18 : 28;
    const seconds = Math.max(60, Math.round((Number(distanceKm || 0) / speedKmph) * 3600));
    return seconds;
};

const formatCurrency = (amount) => {
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        minimumFractionDigits: 2,
    }).format(Number(amount || 0));
};

const getInvoiceAmounts = (ride) => {
    const subtotal = toFiniteNumber(ride?.receipt?.subtotal, toFiniteNumber(ride?.fare, 0));
    const tax = Number.isFinite(Number(ride?.receipt?.tax))
        ? toFiniteNumber(ride?.receipt?.tax, 0)
        : Math.round(subtotal * 0.05);
    const total = toFiniteNumber(ride?.receipt?.total, subtotal + tax);
    const gstPercent = subtotal > 0 ? Math.round((tax / subtotal) * 100) : 0;

    return { subtotal, tax, total, gstPercent: gstPercent || 5 };
};

const generateInvoicePdf = async ({ ride, user }) => {
    const doc = new PDFDocument({ margin: 50 });
    const buffers = [];

    doc.on("data", (data) => buffers.push(data));

    const { subtotal, tax, total, gstPercent } = getInvoiceAmounts(ride);
    const rideDate = ride?.bookedAt ? new Date(ride.bookedAt) : new Date();
    const customerName = `${String(user?.firstName || "").trim()} ${String(user?.lastName || "").trim()}`.trim()
        || user?.email
        || "SamCab Rider";

    doc.fontSize(18).text("SamCab Ride Invoice", { align: "center" });
    doc.moveDown();

    doc.fontSize(12).text(`Invoice #: INV-${ride?.bookingId || "-"}`);
    doc.text(`Booking ID: ${ride?.bookingId || "-"}`);
    doc.text(`Date: ${rideDate.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}`);
    doc.text(`Rider: ${customerName}`);
    doc.moveDown();

    doc.fontSize(12).text("Trip Details");
    doc.text(`From: ${ride?.fromAddress || "-"}`);
    doc.text(`To: ${ride?.toAddress || "-"}`);
    doc.text(`Distance: ${Number(ride?.distanceKm || 0).toFixed(1)} km`);
    doc.text(`Duration: ${Number(ride?.durationMinutes || 0).toFixed(0)} min`);
    doc.text(`Vehicle: ${ride?.vehicleName || "-"}`);
    doc.moveDown();

    doc.text("Fare Summary");
    doc.text(`Subtotal: ${formatCurrency(subtotal)}`);
    doc.text(`GST (${gstPercent}%): ${formatCurrency(tax)}`);
    doc.text(`Total: ${formatCurrency(total)}`);
    doc.moveDown();

    doc.text("Payment");
    doc.text(`Status: ${String(ride?.paymentStatus || "pending").toUpperCase()}`);
    doc.text(`Method: ${ride?.receipt?.method || ride?.paymentType || "cash"}`);
    if (ride?.paymentRef) {
        doc.text(`Reference: ${ride.paymentRef}`);
    }
    if (ride?.paymentIntentId) {
        doc.text(`Order ID: ${ride.paymentIntentId}`);
    }
    doc.moveDown();

    doc.text("Thank you for riding with SamCab.", { align: "center" });

    doc.end();

    await new Promise((resolve) => doc.on("end", resolve));
    const buffer = Buffer.concat(buffers);
    return { buffer, subtotal, tax, total, gstPercent };
};

const promoCatalog = [
    { code: "NEW50", type: "percent", value: 50, maxDiscount: 100, minFare: 100, description: "50% off up to ₹100 for new rides" },
    { code: "SAVE20", type: "percent", value: 20, maxDiscount: 80, minFare: 200, description: "20% off up to ₹80" },
    { code: "FLAT30", type: "flat", value: 30, minFare: 120, description: "Flat ₹30 off" },
];

const computePromoDiscount = (code, subtotal) => {
    if (!code || !subtotal || subtotal <= 0) return { discount: 0, description: "" };

    const promo = promoCatalog.find((p) => p.code.toLowerCase() === String(code).toLowerCase());
    if (!promo) return { discount: 0, description: "Invalid promo" };

    if (promo.minFare && subtotal < promo.minFare) {
        return { discount: 0, description: `Minimum fare ${formatCurrency(promo.minFare)} required` };
    }

    let discount = 0;
    if (promo.type === "percent") {
        discount = (subtotal * promo.value) / 100;
        if (promo.maxDiscount) {
            discount = Math.min(discount, promo.maxDiscount);
        }
    } else if (promo.type === "flat") {
        discount = promo.value;
    }

    discount = Math.max(0, Math.min(discount, subtotal));
    return { discount, description: promo.description || promo.code };
};

const getRideTotals = (ride) => {
    const promoDiscount = toFiniteNumber(ride?.promo?.discountAmount, 0);
    const rawSubtotal = toFiniteNumber(ride?.receipt?.subtotal, toFiniteNumber(ride?.fare, 0));
    const netSubtotal = Math.max(0, rawSubtotal - promoDiscount);
    const tax = Math.round(netSubtotal * 0.05);
    const total = netSubtotal + tax;
    return { rawSubtotal, netSubtotal, tax, total };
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

const getCancellationFeeForRide = (ride, now = new Date()) => {
    const fare = toFiniteNumber(ride?.fare, 0);
    const bookedAt = ride?.bookedAt ? new Date(ride.bookedAt) : now;
    const minutesSinceBooking = Math.max(0, (now.getTime() - bookedAt.getTime()) / 60000);

    if (ride?.status === "searching") {
        return { fee: 0, rule: "No fee while searching for drivers" };
    }

    if (minutesSinceBooking <= 2) {
        return { fee: 0, rule: "No fee within first 2 minutes" };
    }

    const statusFeeFactor = ride?.status === "ongoing" ? 0.25 : ride?.status === "arriving" ? 0.15 : 0.1;
    const fee = Math.min(Math.max(20, Math.round(fare * statusFeeFactor)), Math.round(fare * 0.4));
    return { fee, rule: "Driver assignment/progress fee applied" };
};

const maybeAdvanceRideLifecycle = (ride) => {
    if (!ride || ["cancelled", "completed"].includes(ride.status)) {
        return { changed: false, ride };
    }

    const bookedAt = ride?.bookedAt ? new Date(ride.bookedAt) : new Date();
    const elapsedMinutes = Math.max(0, (Date.now() - bookedAt.getTime()) / 60000);
    const expectedDuration = Math.max(6, toFiniteNumber(ride?.durationMinutes, 12));

    let nextStatus = ride.status;
    if (elapsedMinutes < 0.75) {
        nextStatus = "searching";
    } else if (elapsedMinutes < 2.25) {
        nextStatus = "driver_assigned";
    } else if (elapsedMinutes < 6) {
        nextStatus = "arriving";
    } else if (elapsedMinutes < expectedDuration + 8) {
        nextStatus = "ongoing";
    } else {
        nextStatus = "completed";
    }

    const prevEta = toFiniteNumber(ride.etaMinutes, Math.max(1, Math.round(expectedDuration / 2)));
    const computedEta = nextStatus === "completed"
        ? 0
        : Math.max(1, Math.round(expectedDuration - elapsedMinutes));

    let changed = false;
    if (nextStatus !== ride.status) {
        ride.status = nextStatus;
        changed = true;
    }

    if (computedEta !== prevEta) {
        ride.etaMinutes = computedEta;
        changed = true;
    }

    if (nextStatus === "driver_assigned" || nextStatus === "arriving" || nextStatus === "ongoing") {
        if (!ride.driver?.name) {
            ride.driver = {
                ...(ride.driver || {}),
                name: "Aman Verma",
                phone: "+91 90000 12345",
                vehicle: ride.vehicleName || "SamCab",
                plate: "GJ01AB1234",
                rating: 4.8,
            };
            changed = true;
        }
    }

    return { changed, ride };
};

export const register = async (req, res) => {

    try {

        const { firstName, lastName, email, mobile, password } = req.body;
        const normalizedEmail = email?.trim().toLowerCase();

        if (!firstName || !lastName || !mobile || !email || !password) {
            return res.status(400).json({
                message: "All fields are required"
            });
        }

        const existuser = await User.findOne({ email: normalizedEmail });

        if (existuser) {
            return res.status(400).json({
                message: "User already exists"
            });
        }

        const hashpassword = await bcrypt.hash(password, 10);

        const usercreate = await User.create({
            firstName,
            lastName,
            email: normalizedEmail,
            mobile,
            password: hashpassword
        });

        const safeUser = await User.findById(usercreate._id);
        const token = createToken(usercreate);

        return res.status(201).json({
            message: "User register successful",
            user: safeUser,
            token,
        });

    } catch (error) {

        console.error("internal server error", error);

        return res.status(500).json({
            message: "Server error"
        });
    }
};


export const login = async (req, res) => {
    try {

        const { email, password } = req.body;
        const normalizedEmail = email?.trim().toLowerCase();

        if (!email || !password) {
            return res.status(400).json({
                message: "All fields are required"
            });
        }

        const existuser = await User.findOne({ email: normalizedEmail }).select(
            "+password firstName lastName email mobile avatarUrl emergencyContactName emergencyContactPhone status"
        );

        if (!existuser) {
            return res.status(404).json({
                message: "User Not Found"
            });
        }

        if (existuser.status && existuser.status !== "active") {
            return res.status(403).json({ message: `Account ${existuser.status}` });
        }

        const matchpassword = await bcrypt.compare(password, existuser.password);

        if (!matchpassword) {
            return res.status(401).json({
                message: "Invalid Password"
            });
        }

        const token = createToken(existuser);
        const safeUser = {
            _id: existuser._id,
            firstName: existuser.firstName,
            lastName: existuser.lastName,
            email: existuser.email,
            mobile: existuser.mobile,
            avatarUrl: existuser.avatarUrl || "",
            emergencyContactName: existuser.emergencyContactName || "",
            emergencyContactPhone: existuser.emergencyContactPhone || "",
            status: existuser.status || "active",
        };

        return res.status(200).json({
            message: "Login successful",
            user: safeUser,
            token,
        });

    } catch (error) {

        console.log("login error", error);

        return res.status(500).json({
            message: "Server error"
        });
    }
};

export const googleOAuthLogin = async (req, res) => {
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

        const user = await getOrCreateSocialUser({
            email,
            fullName: payload?.name || "",
            avatarUrl: payload?.picture || "",
            provider: "google",
        });

        if (!user) {
            return res.status(400).json({ message: "Unable to login with Google" });
        }

        const token = createToken(user);
        const safeUser = sanitizeUser(user);

        return res.status(200).json({
            message: "Google login successful",
            user: safeUser,
            token,
        });
    } catch (error) {
        console.log("google oauth login error", error?.response?.data || error?.message || error);
        return res.status(400).json({ message: error?.response?.data?.error_description || error?.message || "Google login failed" });
    }
};

export const appleOAuthLogin = async (req, res) => {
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

        const user = await getOrCreateSocialUser({
            email,
            fullName: fullName || "",
            avatarUrl: "",
            provider: "apple",
        });

        if (!user) {
            return res.status(400).json({ message: "Unable to login with Apple" });
        }

        const token = createToken(user);
        const safeUser = sanitizeUser(user);

        return res.status(200).json({
            message: "Apple login successful",
            user: safeUser,
            token,
        });
    } catch (error) {
        console.log("apple oauth login error", error?.message || error);
        return res.status(400).json({ message: "Apple login failed" });
    }
};

export const forgotPassword = async (req, res) => {
    try {
        const { email } = req.body;
        const normalizedEmail = email?.trim().toLowerCase();

        if (!normalizedEmail) {
            return res.status(400).json({
                message: "Email is required"
            });
        }

        const forgotCheck = checkForgotAllowed("user", normalizedEmail);
        if (!forgotCheck.allowed) {
            res.setHeader("Retry-After", String(forgotCheck.retryAfterSec));
            return res.status(429).json({ message: "Too many OTP requests. Please try again later." });
        }

        if (!isEmailTransportConfigured()) {
            return res.status(503).json({
                message: "Email service is not configured yet. Please set SMTP variables in backend .env"
            });
        }

        recordForgotAttempt("user", normalizedEmail);

        const user = await User.findOne({ email: normalizedEmail });

        if (user) {
            const resetToken = createResetToken();
            user.resetPasswordTokenHash = resetToken.tokenHash;
            user.resetPasswordExpiresAt = resetToken.expiresAt;
            await user.save();

            const fullName = `${user.firstName || ""} ${user.lastName || ""}`.trim() || "User";
            try {
                await sendResetPasswordEmail(user.email, fullName, resetToken.otp, "user");
            } catch (mailError) {
                console.log("user forgot-password mail error", mailError?.message || mailError);
                if (mailError?.message === "EMAIL_SERVICE_UNAVAILABLE") {
                    return res.status(503).json({
                        message: "Email service is not configured yet. Please set SMTP variables in backend .env"
                    });
                }
            }
        }

        return res.status(200).json({
            message: "If this email is registered, an OTP has been sent."
        });
    } catch (error) {
        console.log("forgot password error", error);
        return res.status(500).json({
            message: "Unable to process forgot password request right now"
        });
    }
};

export const resetPassword = async (req, res) => {
    try {
        const { email, otp, password } = req.body;

        const normalizedEmail = email?.trim().toLowerCase();

        if (!normalizedEmail || !otp || !password) {
            return res.status(400).json({
                message: "Email, OTP and new password are required"
            });
        }

        const resetCheck = checkResetAllowed("user", normalizedEmail);
        if (!resetCheck.allowed) {
            res.setHeader("Retry-After", String(resetCheck.retryAfterSec));
            return res.status(429).json({ message: "Too many invalid attempts. Try again later." });
        }

        const tokenHash = crypto.createHash("sha256").update(String(otp)).digest("hex");

        const user = await User.findOne({
            email: normalizedEmail,
            resetPasswordTokenHash: tokenHash,
            resetPasswordExpiresAt: { $gt: new Date() },
        });

        if (!user) {
            recordResetFailure("user", normalizedEmail);
            return res.status(400).json({
                message: "Invalid or expired reset token"
            });
        }

        const hashedPassword = await bcrypt.hash(password, 10);
        user.password = hashedPassword;
        user.resetPasswordTokenHash = null;
        user.resetPasswordExpiresAt = null;
        await user.save();
        clearResetFailures("user", normalizedEmail);

        return res.status(200).json({
            message: "Password reset successful"
        });
    } catch (error) {
        console.log("reset password error", error);
        return res.status(400).json({
            message: "Invalid or expired reset token"
        });
    }
};

export const logout = async (req, res) => {
    return res.status(200).json({
        message: "Logout successful"
    });
};

export const me = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({
                message: "Unauthorized"
            });
        }

        const cacheKey = `user:me:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 3000,
            build: async () => {
                const user = await User.findById(req.auth.sub).select("-rides").maxTimeMS(USER_QUERY_TIMEOUT_MS).lean();
                if (!user) {
                    return { status: 404, body: { message: "User not found" } };
                }
                return { status: 200, body: { user } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.log("me endpoint error", error);
        return res.status(500).json({
            message: "Server error"
        });
    }
};

export const getProfile = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const cacheKey = `user:profile:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 5000,
            build: async () => {
                const user = await User.findById(req.auth.sub)
                    .select("firstName lastName email mobile avatarUrl emergencyContactName emergencyContactPhone language savedPlaces favoriteDrivers rideHistoryFilters")
                    .maxTimeMS(USER_QUERY_TIMEOUT_MS)
                    .lean();
                if (!user) {
                    return { status: 404, body: { message: "User not found" } };
                }
                return { status: 200, body: { user } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.log("get profile error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const updateProfile = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const payload = {
            firstName: req.body?.firstName,
            lastName: req.body?.lastName,
            mobile: req.body?.mobile,
            avatarUrl: req.body?.avatarUrl,
            emergencyContactName: req.body?.emergencyContactName,
            emergencyContactPhone: req.body?.emergencyContactPhone,
            language: req.body?.language,
        };

        const validation = validateProfileInput(payload);
        if (!validation.valid) {
            return res.status(400).json({ message: validation.errors.join(", ") });
        }

        const user = await User.findById(req.auth.sub);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const activeRideStatuses = new Set(["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);
        const searchingExpiryMs = 5 * 60 * 1000;
        let userPatched = false;

        // Self-heal stale searching rides so they do not keep user in "active ride" forever.
        (user.rides || []).forEach((ride) => {
            const status = String(ride?.status || "").trim().toLowerCase();
            if (status !== "searching") return;
            const bookedAtMs = new Date(ride?.bookedAt || 0).getTime();
            if (!Number.isFinite(bookedAtMs)) return;
            if ((Date.now() - bookedAtMs) <= searchingExpiryMs) return;
            ride.status = "no_driver";
            appendRideEvent(ride, "ride_status", "Auto-closed stale searching ride");
            userPatched = true;
        });

        if (userPatched) {
            await user.save();
        }

        const activeRide = (user.rides || []).find((ride) => activeRideStatuses.has(String(ride?.status || "").trim().toLowerCase()));
        if (activeRide) {
            return res.status(409).json({
                message: "You already have an active ride",
                activeRide,
            });
        }

        if (user.status && user.status !== "active") {
            return res.status(403).json({ message: `Account ${user.status}` });
        }

        if (payload.firstName !== undefined) user.firstName = String(payload.firstName).trim();
        if (payload.lastName !== undefined) user.lastName = String(payload.lastName).trim();
        if (payload.mobile !== undefined) user.mobile = String(payload.mobile).trim();
        if (payload.avatarUrl !== undefined) user.avatarUrl = String(payload.avatarUrl || "").trim();
        if (payload.emergencyContactName !== undefined) user.emergencyContactName = String(payload.emergencyContactName || "").trim();
        if (payload.emergencyContactPhone !== undefined) user.emergencyContactPhone = String(payload.emergencyContactPhone || "").trim();
        if (payload.language !== undefined) user.language = String(payload.language || "en").trim();

        if (req.body?.rideHistoryFilters && typeof req.body.rideHistoryFilters === "object") {
            const filters = req.body.rideHistoryFilters;
            user.rideHistoryFilters = {
                statuses: Array.isArray(filters.statuses) ? filters.statuses.map((s) => String(s)).filter(Boolean) : user.rideHistoryFilters?.statuses || [],
                vehicleTypes: Array.isArray(filters.vehicleTypes) ? filters.vehicleTypes.map((s) => String(s)).filter(Boolean) : user.rideHistoryFilters?.vehicleTypes || [],
                paymentMethods: Array.isArray(filters.paymentMethods) ? filters.paymentMethods.map((s) => String(s)).filter(Boolean) : user.rideHistoryFilters?.paymentMethods || [],
                fromDate: filters.fromDate ? new Date(filters.fromDate) : user.rideHistoryFilters?.fromDate || null,
                toDate: filters.toDate ? new Date(filters.toDate) : user.rideHistoryFilters?.toDate || null,
            };
        }

        await user.save();
        const safeUser = sanitizeUser(user);
        return res.status(200).json({ message: "Profile updated", user: safeUser });
    } catch (error) {
        console.log("update profile error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getSavedPlaces = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const user = await User.findById(req.auth.sub).select("savedPlaces");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        return res.status(200).json({ savedPlaces: user.savedPlaces || [] });
    } catch (error) {
        console.log("get saved places error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const upsertSavedPlace = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const validation = validateSavedPlaceInput(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ message: validation.errors.join(", ") });
        }

        const user = await User.findById(req.auth.sub).select("savedPlaces");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        user.savedPlaces = user.savedPlaces || [];

        const placePayload = {
            id: req.body?.id || undefined,
            type: String(req.body?.type || "other").toLowerCase(),
            label: String(req.body?.label || "").trim(),
            address: String(req.body?.address || "").trim(),
            lat: Number.isFinite(Number(req.body?.lat)) ? Number(req.body.lat) : null,
            lon: Number.isFinite(Number(req.body?.lon)) ? Number(req.body.lon) : null,
            placeId: String(req.body?.placeId || "").trim(),
            note: String(req.body?.note || "").trim(),
            updatedAt: new Date(),
        };

        // Enforce single home/work entry by replacing existing of same type when updating/adding
        if (["home", "work"].includes(placePayload.type)) {
            user.savedPlaces = user.savedPlaces.filter((p) => p.type !== placePayload.type || (placePayload.id && p.id === placePayload.id));
        }

        const idx = placePayload.id ? user.savedPlaces.findIndex((p) => p.id === placePayload.id) : -1;
        if (idx >= 0) {
            user.savedPlaces[idx] = { ...user.savedPlaces[idx], ...placePayload };
        } else {
            user.savedPlaces.unshift(placePayload);
        }

        user.savedPlaces = user.savedPlaces.slice(0, 10);
        await user.save();

        return res.status(200).json({ message: "Saved place stored", savedPlaces: user.savedPlaces });
    } catch (error) {
        console.log("upsert saved place error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const deleteSavedPlace = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { placeId } = req.params;
        if (!placeId) {
            return res.status(400).json({ message: "placeId is required" });
        }

        const user = await User.findById(req.auth.sub).select("savedPlaces");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const before = user.savedPlaces?.length || 0;
        user.savedPlaces = (user.savedPlaces || []).filter((p) => p.id !== placeId);

        if (user.savedPlaces.length === before) {
            return res.status(404).json({ message: "Saved place not found" });
        }

        await user.save();
        return res.status(200).json({ message: "Saved place removed", savedPlaces: user.savedPlaces });
    } catch (error) {
        console.log("delete saved place error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const updateLanguage = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const language = String(req.body?.language || "").trim();
        if (!language) {
            return res.status(400).json({ message: "language is required" });
        }

        const user = await User.findById(req.auth.sub).select("language");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        user.language = language;
        await user.save();

        return res.status(200).json({ message: "Language updated", language });
    } catch (error) {
        console.log("update language error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const listFavoriteDrivers = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const user = await User.findById(req.auth.sub).select("favoriteDrivers");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        return res.status(200).json({ favoriteDrivers: user.favoriteDrivers || [] });
    } catch (error) {
        console.log("list favorite drivers error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const addFavoriteDriver = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const validation = validateFavoriteDriverInput(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ message: validation.errors.join(", ") });
        }

        const user = await User.findById(req.auth.sub).select("favoriteDrivers");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        user.favoriteDrivers = user.favoriteDrivers || [];
        const driverId = String(req.body.driverId).trim();

        user.favoriteDrivers = user.favoriteDrivers.filter((f) => f.driverId !== driverId);
        user.favoriteDrivers.unshift({
            driverId,
            name: String(req.body?.name || "").trim(),
            vehicle: String(req.body?.vehicle || "").trim(),
            rating: Number.isFinite(Number(req.body?.rating)) ? Number(req.body.rating) : null,
            note: String(req.body?.note || "").trim(),
            addedAt: new Date(),
        });

        user.favoriteDrivers = user.favoriteDrivers.slice(0, 20);
        await user.save();

        return res.status(200).json({ message: "Driver added to favorites", favoriteDrivers: user.favoriteDrivers });
    } catch (error) {
        console.log("add favorite driver error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const removeFavoriteDriver = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { driverId } = req.params;
        if (!driverId) {
            return res.status(400).json({ message: "driverId is required" });
        }

        const user = await User.findById(req.auth.sub).select("favoriteDrivers");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const before = user.favoriteDrivers?.length || 0;
        user.favoriteDrivers = (user.favoriteDrivers || []).filter((f) => f.driverId !== driverId);

        if (user.favoriteDrivers.length === before) {
            return res.status(404).json({ message: "Favorite driver not found" });
        }

        await user.save();
        return res.status(200).json({ message: "Favorite driver removed", favoriteDrivers: user.favoriteDrivers });
    } catch (error) {
        console.log("remove favorite driver error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getTrustedContacts = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const user = await User.findById(req.auth.sub).select("trustedContacts");
        if (!user) return res.status(404).json({ message: "User not found" });

        return res.status(200).json({ trustedContacts: user.trustedContacts || [] });
    } catch (error) {
        console.log("get trusted contacts error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const upsertTrustedContact = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const validation = validateTrustedContactInput(req.body || {});
        if (!validation.valid) {
            return res.status(400).json({ message: validation.errors.join(", ") });
        }

        const user = await User.findById(req.auth.sub).select("trustedContacts");
        if (!user) return res.status(404).json({ message: "User not found" });

        user.trustedContacts = user.trustedContacts || [];
        const contactId = req.body?.id;
        const contactPayload = {
            id: contactId || undefined,
            name: String(req.body.name).trim(),
            phone: String(req.body.phone).trim(),
            relation: String(req.body.relation || "").trim(),
            notifyBy: Array.isArray(req.body.notifyBy) && req.body.notifyBy.length
                ? req.body.notifyBy.map((n) => String(n)).filter(Boolean)
                : ["sms"],
            addedAt: new Date(),
        };

        const idx = contactId ? user.trustedContacts.findIndex((c) => c.id === contactId) : -1;
        if (idx >= 0) {
            user.trustedContacts[idx] = { ...user.trustedContacts[idx], ...contactPayload };
        } else {
            user.trustedContacts.unshift(contactPayload);
        }

        user.trustedContacts = user.trustedContacts.slice(0, 8);
        await user.save();

        return res.status(200).json({ message: "Trusted contact saved", trustedContacts: user.trustedContacts });
    } catch (error) {
        console.log("upsert trusted contact error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const deleteTrustedContact = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { contactId } = req.params;
        if (!contactId) {
            return res.status(400).json({ message: "contactId is required" });
        }

        const user = await User.findById(req.auth.sub).select("trustedContacts");
        if (!user) return res.status(404).json({ message: "User not found" });

        const before = user.trustedContacts?.length || 0;
        user.trustedContacts = (user.trustedContacts || []).filter((c) => c.id !== contactId);

        if (user.trustedContacts.length === before) {
            return res.status(404).json({ message: "Trusted contact not found" });
        }

        await user.save();
        return res.status(200).json({ message: "Trusted contact removed", trustedContacts: user.trustedContacts });
    } catch (error) {
        console.log("delete trusted contact error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const triggerSos = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { reason, lat, lon, note } = req.body || {};
        if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });

        const user = await User.findById(req.auth.sub).select("rides trustedContacts");
        if (!user) return res.status(404).json({ message: "User not found" });

        const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
        if (rideIndex === -1) return res.status(404).json({ message: "Ride not found" });

        const ride = user.rides[rideIndex];
        const sosEntry = {
            reason: String(reason || "SOS triggered"),
            lat: Number.isFinite(Number(lat)) ? Number(lat) : null,
            lon: Number.isFinite(Number(lon)) ? Number(lon) : null,
            status: "active",
            createdAt: new Date(),
            note: String(note || "").trim(),
        };

        ride.sosEvents = ride.sosEvents || [];
        ride.sosEvents.unshift(sosEntry);
        ride.sosEvents = ride.sosEvents.slice(0, 10);
        ride.sosActive = true;
        appendRideEvent(ride, "sos_triggered", sosEntry.reason);

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(String(user._id), {
            type: "sos",
            bookingId: ride.bookingId,
            ride,
            contactsNotified: (user.trustedContacts || []).slice(0, 3).map((c) => ({ name: c.name, phone: c.phone })),
        });

        broadcastRideUpdate(buildAdminRidePayload(ride, user._id, { sosActive: true }));

        return res.status(200).json({ message: "SOS triggered", ride });
    } catch (error) {
        console.log("trigger SOS error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const verifyRidePin = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { pin } = req.body || {};

        if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });
        if (!String(pin || "").trim()) return res.status(400).json({ message: "PIN is required" });

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) return res.status(404).json({ message: "User not found" });

        const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
        if (rideIndex === -1) return res.status(404).json({ message: "Ride not found" });

        const ride = user.rides[rideIndex];
        if (!ride.pinCode) {
            return res.status(400).json({ message: "PIN not set for this ride" });
        }

        if (ride.pinVerifiedAt) {
            return res.status(200).json({ message: "PIN already verified", ride });
        }

        if (String(ride.pinCode) !== String(pin).trim()) {
            return res.status(401).json({ message: "Invalid PIN" });
        }

        ride.pinVerifiedAt = new Date();
        appendRideEvent(ride, "pin_verified", "Ride PIN verified by rider");
        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(String(user._id), { type: "pin_verified", bookingId: ride.bookingId, ride });

        return res.status(200).json({ message: "PIN verified", ride });
    } catch (error) {
        console.log("verify ride pin error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const createSupportTicket = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId, category, description } = req.body || {};
        if (!String(category || "").trim()) return res.status(400).json({ message: "Category is required" });

        const user = await User.findById(req.auth.sub).select("supportTickets rides");
        if (!user) return res.status(404).json({ message: "User not found" });

        const ticket = {
            id: `tkt_${Date.now()}`,
            bookingId: String(bookingId || ""),
            category: String(category).trim(),
            description: String(description || "").trim(),
            status: "open",
            messages: [{ from: "user", text: String(description || "").trim(), createdAt: new Date() }],
            createdAt: new Date(),
            updatedAt: new Date(),
        };

        user.supportTickets = user.supportTickets || [];
        user.supportTickets.unshift(ticket);
        user.supportTickets = user.supportTickets.slice(0, 30);
        await user.save();

        return res.status(201).json({ message: "Ticket created", ticket });
    } catch (error) {
        console.log("create support ticket error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const listSupportTickets = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const cacheKey = `user:supportTickets:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 5000,
            build: async () => {
                const user = await User.findById(req.auth.sub).select("supportTickets").maxTimeMS(USER_QUERY_TIMEOUT_MS).lean();
                if (!user) return { status: 404, body: { message: "User not found" } };
                return { status: 200, body: { tickets: user.supportTickets || [] } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.log("list support tickets error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const addSupportTicketMessage = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { ticketId } = req.params;
        const { text } = req.body || {};

        if (!ticketId) return res.status(400).json({ message: "ticketId is required" });
        if (!String(text || "").trim()) return res.status(400).json({ message: "Message text is required" });

        const user = await User.findById(req.auth.sub).select("supportTickets");
        if (!user) return res.status(404).json({ message: "User not found" });

        const idx = (user.supportTickets || []).findIndex((t) => t.id === ticketId);
        if (idx === -1) return res.status(404).json({ message: "Ticket not found" });

        const ticket = user.supportTickets[idx];
        ticket.messages = ticket.messages || [];
        ticket.messages.push({ from: "user", text: String(text).trim(), createdAt: new Date() });
        ticket.updatedAt = new Date();
        user.supportTickets[idx] = ticket;

        await user.save();

        return res.status(200).json({ message: "Message added", ticket });
    } catch (error) {
        console.log("add support ticket message error", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const createRide = async (req, res) => {
    let createdRide = null;
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const {
            fromAddress,
            toAddress,
            fromLat,
            fromLon,
            toLat,
            toLon,
            distanceKm,
            durationMinutes,
            routeSource,
            vehicleId,
            vehicleName,
            fare,
            etaMinutes,
            pickupTiming,
            scheduledFor,
            rideFor,
            paymentType,
            paymentMethodId,
            fareBreakdown,
            stops,
            preferences,
            vehicleType,
            demandIndex,
            weatherIndex,
            timeOfDayIndex,
            surgeMultiplier,
            city,
            pricingId,
        } = req.body;

        if (!fromAddress?.trim() || !toAddress?.trim()) {
            return res.status(400).json({ message: "Pickup and dropoff addresses are required" });
        }

        if (!vehicleId || !vehicleName || !Number.isFinite(Number(fare))) {
            return res.status(400).json({ message: "Valid vehicle and fare details are required" });
        }

        if (!Number.isFinite(Number(distanceKm)) || !Number.isFinite(Number(durationMinutes))) {
            return res.status(400).json({ message: "Valid trip distance and duration are required" });
        }

        const user = await User.findById(req.auth.sub).select("_id firstName lastName email mobile").lean();
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const vehicleDoc = await vehicle.findById(vehicleId).lean().catch(() => null);
        const normalizedVehicleType = String(vehicleDoc?.vehicleType || vehicleType || "car").toLowerCase();

        let pricingOverride = null;
        if (pricingId) {
            pricingOverride = await PricingConfig.findById(pricingId).lean().catch(() => null);
        }
        if (!pricingOverride && city) {
            pricingOverride = await PricingConfig.findOne({ city: String(city).toLowerCase(), vehicleType: normalizedVehicleType, active: true }).sort({ updatedAt: -1 }).lean();
        }
        if (!pricingOverride) {
            pricingOverride = await PricingConfig.findOne({ city: "global", vehicleType: normalizedVehicleType, active: true }).sort({ updatedAt: -1 }).lean();
        }

        const adminSettings = await AdminSettings.findOne().lean().catch(() => null);
        const globalSurge = Number(adminSettings?.surgeMultiplier || 1);
        const fareMultiplier = Number(adminSettings?.fareMultiplier || 1);

        const pricingContext = {
            vehicleType: normalizedVehicleType,
            distanceKm: Number(distanceKm),
            durationMinutes: Number(durationMinutes),
            demandIndex: toFiniteNumber(demandIndex, 1),
            weatherIndex: toFiniteNumber(weatherIndex, 1),
            timeOfDayIndex: toFiniteNumber(timeOfDayIndex, 1),
            surgeMultiplier: toFiniteNumber(surgeMultiplier, fareBreakdown?.surgeMultiplier || 1) * Math.max(1, globalSurge),
            fareMultiplier: Math.max(0.5, fareMultiplier),
            pricingOverride: pricingOverride
                ? {
                    base: pricingOverride.base,
                    perKm: pricingOverride.perKm,
                    perMin: pricingOverride.perMin,
                    surgeFloor: pricingOverride.surgeFloor,
                    surgeCap: pricingOverride.surgeCap,
                }
                : null,
        };

        const breakdown = buildFareBreakdown({ fare, fareBreakdown, context: pricingContext });
        const finalFare = breakdown.total;

        const rideDoc = {
            pinCode: generatePinCode(),
            bookingId: generateBookingId(),
            fromAddress: fromAddress.trim(),
            toAddress: toAddress.trim(),
            fromLat: Number.isFinite(Number(fromLat)) ? Number(fromLat) : null,
            fromLon: Number.isFinite(Number(fromLon)) ? Number(fromLon) : null,
            toLat: Number.isFinite(Number(toLat)) ? Number(toLat) : null,
            toLon: Number.isFinite(Number(toLon)) ? Number(toLon) : null,
            distanceKm: Number(distanceKm),
            durationMinutes: Number(durationMinutes),
            routeSource: routeSource === "road" ? "road" : "fallback",
            vehicleId: String(vehicleId).trim(),
            vehicleName: String(vehicleName).trim(),
            vehicleType: normalizedVehicleType,
            fare: Number(finalFare),
            fareBreakdown: breakdown,
            etaMinutes: Number.isFinite(Number(etaMinutes)) ? Number(etaMinutes) : 0,
            pickupTiming: pickupTiming === "schedule" ? "schedule" : "now",
            rideFor: rideFor === "other" ? "other" : "me",
            stops: Array.isArray(stops)
                ? stops
                    .map((s, idx) => ({
                        address: String(s?.address || "").trim(),
                        lat: Number.isFinite(Number(s?.lat)) ? Number(s.lat) : null,
                        lon: Number.isFinite(Number(s?.lon)) ? Number(s.lon) : null,
                        sequence: Number.isFinite(Number(s?.sequence)) ? Number(s.sequence) : idx + 1,
                        reachedAt: null,
                    }))
                    .filter((s) => s.address || (s.lat !== null && s.lon !== null))
                : [],
            scheduledFor: pickupTiming === "schedule" && scheduledFor ? new Date(scheduledFor) : null,
            scheduledStatus: pickupTiming === "schedule" ? "pending" : "queued",
            preferences: {
                ac: Boolean(preferences?.ac),
                femaleDriver: Boolean(preferences?.femaleDriver),
            },
            paymentType: ["cash", "upi", "upi_app", "card", "wallet"].includes(paymentType) ? paymentType : "cash",
            paymentMethodId: paymentMethodId ? String(paymentMethodId) : null,
            paymentStatus: "pending",
            dropPinCode: "",
            pinVerifiedAt: null,
            pickupOtpAttempts: 0,
            pickupOtpLockedUntil: null,
            receipt: {
                subtotal: Math.max(0, breakdown.total - breakdown.taxes),
                tax: breakdown.taxes,
                total: breakdown.total,
                currency: "INR",
                paidAt: null,
                method: "",
                invoiceUrl: "",
            },
            status: "pending",
            etaPredictionSec: computeEtaSeconds({ distanceKm, isPeak: false }),
            bookedAt: new Date(),
        };

        rideDoc.dropPinCode = generateDistinctDropPin(rideDoc.pinCode);

        appendRideEvent(rideDoc, "ride_created", "Ride created by user");

        await User.updateOne(
            { _id: req.auth.sub },
            {
                $push: {
                    rides: {
                        $each: [rideDoc],
                        $position: 0,
                        $slice: 20,
                    },
                },
            }
        );

        const latestRideRow = await User.findOne(
            { _id: req.auth.sub, "rides.bookingId": rideDoc.bookingId },
            { "rides.$": 1 }
        ).lean();

        const latestRide = latestRideRow?.rides?.[0] || rideDoc;
        createdRide = latestRide;

        publishRideEvent(req.auth.sub, {
            type: "ride_created",
            bookingId: latestRide.bookingId,
            ride: latestRide,
        });

        emitUserEvent(req.auth.sub, "ride_requested", { bookingId: latestRide.bookingId, ride: latestRide });

        try {
            const acceptWindowSec = pickupTiming === "schedule" ? 0 : 90;
            const autoAssign = false;
            const maxRedispatch = 2;
            let redispatchCount = 0;

            const handleNoDriverTimeout = async () => {
                try {
                    if (redispatchCount < maxRedispatch && pickupTiming !== "schedule") {
                        redispatchCount += 1;
                        const radiusKm = redispatchCount === 1 ? 5 : 9;
                        const limit = redispatchCount === 1 ? 6 : 10;
                        const retry = await dispatchRideRequest({
                            bookingId: latestRide.bookingId,
                            userId: req.auth.sub,
                            pickup: { lat: latestRide.fromLat, lon: latestRide.fromLon },
                            drop: { lat: latestRide.toLat, lon: latestRide.toLon },
                            fare: latestRide.fare,
                            distanceKm: latestRide.distanceKm,
                            etaMinutes: latestRide.etaMinutes,
                            surgeMultiplier: latestRide.fareBreakdown?.surgeMultiplier || 1,
                            radiusKm,
                            limit,
                            sequential: false,
                            acceptWindowSec,
                            onTimeout: handleNoDriverTimeout,
                        });

                        if ((retry.shortlisted || []).length) {
                            publishRideEvent(req.auth.sub, {
                                type: "ride_status",
                                bookingId: latestRide.bookingId,
                                status: "searching",
                                ride: latestRide,
                                note: `Redispatch attempt ${redispatchCount} started`,
                            });
                            return;
                        }
                    }

                    const freshUser = await User.findOne(
                        { _id: req.auth.sub, "rides.bookingId": latestRide.bookingId },
                        { "rides.$": 1 }
                    ).lean();
                    if (!freshUser || !freshUser.rides?.[0]) return;
                    const ride = freshUser.rides[0];
                    if (ride.status && ride.status !== "searching") return;

                    const newStatus = pickupTiming === "schedule" ? "queued" : "no_driver";
                    await User.updateOne(
                        { _id: req.auth.sub, "rides.bookingId": latestRide.bookingId },
                        { $set: { "rides.$.status": newStatus } }
                    );
                    ride.status = newStatus;

                    publishRideEvent(req.auth.sub, {
                        type: "ride_status",
                        bookingId: latestRide.bookingId,
                        status: ride.status,
                        ride,
                        note: pickupTiming === "schedule" ? "Scheduled ride queued" : "No driver accepted in time",
                    });

                    broadcastRideUpdate(buildAdminRidePayload(ride, req.auth.sub, { status: "no_driver" }));
                    markRideUnavailable(latestRide.bookingId);
                } catch (timeoutErr) {
                    console.error("ride dispatch timeout", timeoutErr?.message || timeoutErr);
                }
            };

            const firstPass = pickupTiming === "schedule" ? { shortlisted: [], candidates: [] } : await dispatchRideRequest({
                bookingId: latestRide.bookingId,
                userId: req.auth.sub,
                pickup: { lat: latestRide.fromLat, lon: latestRide.fromLon },
                drop: { lat: latestRide.toLat, lon: latestRide.toLon },
                fare: latestRide.fare,
                distanceKm: latestRide.distanceKm,
                etaMinutes: latestRide.etaMinutes,
                surgeMultiplier: latestRide.fareBreakdown?.surgeMultiplier || 1,
                radiusKm: 5, // Increased from 3 to 5 for better vendor coverage
                limit: 8, // Increased from 5 to 8 for more options
                sequential: false,
                acceptWindowSec,
                onTimeout: handleNoDriverTimeout,
            });

            let shortlist = firstPass.shortlisted || [];
            let candidates = firstPass.candidates || [];
            if (!shortlist.length) {
                const secondPass = await dispatchRideRequest({
                    bookingId: latestRide.bookingId,
                    userId: req.auth.sub,
                    pickup: { lat: latestRide.fromLat, lon: latestRide.fromLon },
                    drop: { lat: latestRide.toLat, lon: latestRide.toLon },
                    fare: latestRide.fare,
                    distanceKm: latestRide.distanceKm,
                    etaMinutes: latestRide.etaMinutes,
                    surgeMultiplier: latestRide.fareBreakdown?.surgeMultiplier || 1,
                    radiusKm: 7,
                    limit: 8,
                    sequential: false,
                    acceptWindowSec,
                    onTimeout: handleNoDriverTimeout,
                });
                shortlist = secondPass.shortlisted || [];
                candidates = secondPass.candidates || [];
            }

            if (shortlist.length) {
                await User.updateOne(
                    { _id: req.auth.sub, "rides.bookingId": latestRide.bookingId },
                    { $set: { "rides.$.status": "searching" } }
                );

                publishRideEvent(req.auth.sub, {
                    type: "ride_status",
                    bookingId: latestRide.bookingId,
                    status: "searching",
                    note: "Matching started with nearest vendor",
                });
            }

            if (!shortlist.length) {
                await User.updateOne(
                    { _id: req.auth.sub, "rides.bookingId": latestRide.bookingId },
                    { $set: { "rides.$.status": "no_driver" } }
                );

                publishRideEvent(req.auth.sub, {
                    type: "ride_status",
                    bookingId: latestRide.bookingId,
                    status: "no_driver",
                    note: "No nearby drivers",
                });

                broadcastRideUpdate(buildAdminRidePayload({ ...latestRide, status: "no_driver" }, req.auth.sub, { status: "no_driver" }));

                markRideUnavailable(latestRide.bookingId);
            }

            // Auto-assign is opt-in. Default flow requires vendor to accept explicitly.
            if (autoAssign && candidates.length) {
                const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === latestRide.bookingId);
                if (rideIndex !== -1) {
                    const best = candidates[0];
                    await autoAssignDriver({ user, rideIndex, candidate: best });
                }
            }
        } catch (dispatchError) {
            console.error("ride dispatch failed", dispatchError?.message || dispatchError);
            publishRideEvent(req.auth.sub, {
                type: "ride_status",
                bookingId: latestRide.bookingId,
                status: latestRide.status || "searching",
                ride: latestRide,
                note: "Dispatch delayed. Retrying in background.",
            });
        }

        return res.status(201).json({
            message: "Ride booked successfully",
            ride: latestRide,
        });
    } catch (error) {
        console.log("create ride fail", error);
        if (createdRide) {
            return res.status(201).json({
                message: "Ride booked. Driver assignment is delayed.",
                ride: createdRide,
            });
        }
        return res.status(500).json({ message: "Server error" });
    }
};

export const getMyRides = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { status, paymentType, from, to, vehicleId, driverId } = req.query || {};

        const cacheKey = `user:rides:${String(req.auth.sub)}:${String(status || "")}:${String(paymentType || "")}:${String(from || "")}:${String(to || "")}:${String(vehicleId || "")}:${String(driverId || "")}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 3000,
            build: async () => {
                const user = await User.findById(req.auth.sub, { rides: { $slice: -50 } }).maxTimeMS(15000).lean();
                if (!user) {
                    return { status: 404, body: { message: "User not found" } };
                }

                let rides = [...(user.rides || [])].sort((a, b) => new Date(b.bookedAt) - new Date(a.bookedAt));

                if (status) {
                    const statuses = String(status)
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                    rides = rides.filter((r) => statuses.includes(r.status));
                }

                if (paymentType) {
                    const methods = String(paymentType)
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                    rides = rides.filter((r) => methods.includes(r.paymentType));
                }

                if (vehicleId) {
                    rides = rides.filter((r) => String(r.vehicleId) === String(vehicleId));
                }

                if (driverId) {
                    rides = rides.filter((r) => String(r?.driver?.vendorId || r?.driver?.id || "") === String(driverId));
                }

                if (from || to) {
                    const fromDate = from ? new Date(from) : null;
                    const toDate = to ? new Date(to) : null;
                    rides = rides.filter((r) => {
                        const booked = r.bookedAt ? new Date(r.bookedAt) : null;
                        if (!booked) return false;
                        const afterFrom = fromDate ? booked >= fromDate : true;
                        const beforeTo = toDate ? booked <= toDate : true;
                        return afterFrom && beforeTo;
                    });
                }

                return { status: 200, body: { rides } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.log("get rides fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const pickRideByBookingId = (rides, bookingId) => {
    const normalizedBookingId = String(bookingId || "").trim();
    if (!normalizedBookingId) return null;

    const matches = (rides || []).filter((ride) => String(ride?.bookingId || "").trim() === normalizedBookingId);
    if (!matches.length) return null;

    return matches.find((ride) => ["completed", "cancelled"].includes(String(ride?.status || "").toLowerCase())) || matches[0];
};

export const getRideDetail = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides").maxTimeMS(USER_QUERY_TIMEOUT_MS);
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const ride = pickRideByBookingId(user.rides || [], bookingId);
        if (!ride) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const rideIndex = (user.rides || []).findIndex((item) => item === ride);
        const lifecycle = maybeAdvanceRideLifecycle(ride);

        // Basic ETA refresh for in-progress rides
        let mutated = lifecycle.changed;
        if (["arriving", "ongoing"].includes(ride.status)) {
            ride.etaMinutes = Math.max(1, Math.round(computeEtaSeconds({ distanceKm: ride.distanceKm, isPeak: false }) / 60));
            ride.etaPredictionSec = computeEtaSeconds({ distanceKm: ride.distanceKm, isPeak: false });
            mutated = true;
        }

        if (mutated) {
            user.rides[rideIndex] = ride;
            await user.save();
        }

        return res.status(200).json({ ride });
    } catch (error) {
        console.log("get ride detail fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const streamRideEvents = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();

        const unsubscribe = subscribeRideEvents(req.auth.sub, res);

        res.write(`data: ${JSON.stringify({ type: "connected", ts: Date.now() })}\n\n`);

        const heartbeat = setInterval(() => {
            res.write(`data: ${JSON.stringify({ type: "heartbeat", ts: Date.now() })}\n\n`);
        }, 25000);

        req.on("close", () => {
            clearInterval(heartbeat);
            unsubscribe();
        });
    } catch (error) {
        console.log("stream ride events fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const sendRideChatMessage = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { text } = req.body || {};
        if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });
        if (!String(text || "").trim()) return res.status(400).json({ message: "Message text is required" });

        const user = await User.findById(req.auth.sub).select("rides trustedContacts email mobile");
        if (!user) return res.status(404).json({ message: "User not found" });

        const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
        if (rideIndex === -1) return res.status(404).json({ message: "Ride not found" });

        const ride = user.rides[rideIndex];
        if (!ride?.driver?.vendorId) {
            return res.status(400).json({ message: "Chat available only after driver assignment" });
        }

        ride.chatMessages = ride.chatMessages || [];
        ride.chatMessages.push({ from: "user", text: String(text).trim(), sentAt: new Date() });
        ride.chatMessages = ride.chatMessages.slice(-50);
        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(user._id, {
            type: "chat_message",
            bookingId,
            from: "user",
            text: text.trim(),
            sentAt: new Date(),
        });

        return res.status(200).json({ message: "Message sent", chat: ride.chatMessages });
    } catch (error) {
        console.error("sendRideChatMessage error", error);
        return res.status(500).json({ message: "Unable to send chat" });
    }
};

export const getMaskedCallNumber = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) return res.status(400).json({ message: "Booking ID is required" });

        const user = await User.findById(req.auth.sub).select("rides mobile");
        if (!user) return res.status(404).json({ message: "User not found" });

        const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
        if (rideIndex === -1) return res.status(404).json({ message: "Ride not found" });
        const ride = user.rides[rideIndex];
        if (!ride?.driver?.phone) return res.status(400).json({ message: "Driver not assigned" });

        // Placeholder masked number logic
        const maskNumber = process.env.MASK_NUMBER || "+911234567890";

        return res.status(200).json({
            maskNumber,
            driverNumber: ride.driver.phone,
            note: "Dial maskNumber; system should bridge to driver",
        });
    } catch (error) {
        console.error("getMaskedCallNumber error", error);
        return res.status(500).json({ message: "Unable to get masked number" });
    }
};

export const cancelRide = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { reason } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];

        if (ride.status === "cancelled") {
            return res.status(400).json({ message: "Ride is already cancelled" });
        }

        if (ride.status === "completed") {
            return res.status(400).json({ message: "Completed rides cannot be cancelled" });
        }

        const cancellationPreview = getCancellationFeeForRide(ride, new Date());

        ride.status = "cancelled";
        ride.cancellationReason = String(reason || "User changed plan").trim();
        ride.cancellationFee = cancellationPreview.fee;
        ride.cancelledAt = new Date();
        user.rides[rideIndex] = ride;

        await user.save();

        publishRideEvent(req.auth.sub, {
            type: "ride_cancelled",
            bookingId: ride.bookingId,
            ride,
        });

        emitUserEvent(req.auth.sub, "ride_cancelled", { bookingId: ride.bookingId, ride });
        if (ride?.driver?.vendorId) {
            emitVendorEvent(ride.driver.vendorId, "ride_cancelled", { bookingId: ride.bookingId, ride });
        }

        broadcastRideUpdate(buildAdminRidePayload(ride, req.auth.sub));

        return res.status(200).json({
            message: "Ride cancelled",
            ride,
        });
    } catch (error) {
        console.log("cancel ride fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getCancelPreview = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const ride = (user.rides || []).find((item) => item.bookingId === bookingId);
        if (!ride) {
            return res.status(404).json({ message: "Ride not found" });
        }

        if (["cancelled", "completed"].includes(ride.status)) {
            return res.status(400).json({ message: "Cancellation not allowed for this ride" });
        }

        const preview = getCancellationFeeForRide(ride, new Date());
        return res.status(200).json({
            bookingId,
            cancellationFee: preview.fee,
            rule: preview.rule,
            currency: "INR",
        });
    } catch (error) {
        console.log("cancel preview fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const updateRideStatus = async (req, res) => {
    try {
        if (!req.auth?.sub || !["user", "vendor"].includes(req.auth.role)) {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { status, etaMinutes, driver, currentPosition, route, userId } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const allowedStatuses = ["searching", "driver_assigned", "arriving", "ongoing", "completed", "cancelled", "confirmed", "en_route"];
        if (status && !allowedStatuses.includes(status)) {
            return res.status(400).json({ message: "Invalid ride status" });
        }

        const targetUserId = req.auth.role === "vendor" ? String(userId || "").trim() : req.auth.sub;
        if (req.auth.role === "vendor" && !targetUserId) {
            return res.status(400).json({ message: "userId is required for vendor status updates" });
        }

        const user = await User.findById(targetUserId).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];

        if (ride.status === "completed" || ride.status === "cancelled") {
            return res.status(400).json({ message: "Ride is no longer active" });
        }

        if (req.auth.role === "vendor") {
            const assignedVendorId = String(ride?.driver?.vendorId || "").trim();
            if (!assignedVendorId || assignedVendorId !== String(req.auth.sub)) {
                return res.status(403).json({ message: "You are not allowed to update this ride" });
            }
        }

        if (status) {
            ride.status = status;
        }

        if (Number.isFinite(Number(etaMinutes))) {
            ride.etaMinutes = Number(etaMinutes);
        }

        if (driver && typeof driver === "object") {
            ride.driver = {
                name: driver.name ?? ride.driver?.name ?? "",
                phone: driver.phone ?? ride.driver?.phone ?? "",
                vehicle: driver.vehicle ?? ride.driver?.vehicle ?? "",
                plate: driver.plate ?? ride.driver?.plate ?? "",
                photoUrl: driver.photoUrl ?? ride.driver?.photoUrl ?? "",
                rating: driver.rating ?? ride.driver?.rating ?? null,
            };
        }

        if (currentPosition && Number.isFinite(Number(currentPosition.lat)) && Number.isFinite(Number(currentPosition.lon))) {
            ride.currentPosition = {
                lat: Number(currentPosition.lat),
                lon: Number(currentPosition.lon),
                updatedAt: new Date(),
            };
        }

        if (Array.isArray(route)) {
            ride.route = route
                .map((pt) => ({ lat: Number(pt.lat), lon: Number(pt.lon) }))
                .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lon));
        }

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(String(user._id), {
            type: "ride_status",
            bookingId: ride.bookingId,
            ride,
        });

        broadcastRideUpdate(buildAdminRidePayload(ride, user._id));

        return res.status(200).json({
            message: "Ride updated",
            ride,
        });
    } catch (error) {
        console.log("update ride status fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getPaymentMethods = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const cacheKey = `user:paymentMethods:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 5000,
            build: async () => {
                const user = await User.findById(req.auth.sub).select("paymentMethods").maxTimeMS(USER_QUERY_TIMEOUT_MS).lean();
                if (!user) {
                    return { status: 404, body: { message: "User not found" } };
                }
                return { status: 200, body: { methods: user.paymentMethods || [] } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.log("get payment methods fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getWallet = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const cacheKey = `user:wallet:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 3000,
            build: async () => {
                const user = await User.findById(req.auth.sub).select("walletBalance walletTransactions").maxTimeMS(USER_QUERY_TIMEOUT_MS).lean();
                if (!user) return { status: 404, body: { message: "User not found" } };
                return {
                    status: 200,
                    body: {
                        balance: Number(user.walletBalance || 0),
                        recent: (user.walletTransactions || []).slice(-20).reverse(),
                    },
                };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.error("getWallet fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getWalletTransactions = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const cacheKey = `user:walletTx:${String(req.auth.sub)}`;
        const payload = await getOrBuildUserCache({
            key: cacheKey,
            ttlMs: 3000,
            build: async () => {
                const user = await User.findById(req.auth.sub).select("walletTransactions").maxTimeMS(USER_QUERY_TIMEOUT_MS).lean();
                if (!user) return { status: 404, body: { message: "User not found" } };
                const list = [...(user.walletTransactions || [])].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
                return { status: 200, body: { transactions: list.slice(0, 50) } };
            }
        });

        return res.status(payload.status).json(payload.body);
    } catch (error) {
        console.error("getWalletTransactions fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const createWalletTopupOrder = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const amount = Number(req.body?.amount || 0);
        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({ message: "Valid amount is required" });
        }

        if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
            return res.status(503).json({ message: "Payment gateway is not configured" });
        }

        const user = await User.findById(req.auth.sub).select("_id");
        if (!user) return res.status(404).json({ message: "User not found" });

        const client = getRazorpayClient();
        const order = await client.orders.create({
            amount: Math.round(amount * 100),
            currency: "INR",
            receipt: `WT-${Date.now()}`,
            notes: {
                userId: String(user._id),
                type: "wallet_topup",
            },
        });

        return res.status(201).json({
            message: "Wallet top-up order created",
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            key: process.env.RAZORPAY_KEY_ID,
            receipt: order.receipt,
        });
    } catch (error) {
        console.error("createWalletTopupOrder error", error?.message || error);
        return res.status(500).json({ message: "Unable to create wallet top-up order" });
    }
};

export const createPaymentOrder = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.body || {};
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) {
            return res.status(503).json({ message: "Payment gateway is not configured" });
        }

        const user = await User.findById(req.auth.sub).select("rides firstName lastName email");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];

        if (["paid", "refunded"].includes(ride.paymentStatus)) {
            return res.status(400).json({ message: "Ride already settled" });
        }

        if (ride.status === "cancelled") {
            return res.status(400).json({ message: "Cancelled rides cannot be paid" });
        }

        const total = Math.max(1, Number(ride?.receipt?.total ?? ride?.fare ?? 0));

        const client = getRazorpayClient();
        const order = await client.orders.create({
            amount: Math.round(total * 100),
            currency: "INR",
            receipt: ride.bookingId,
            notes: {
                bookingId: ride.bookingId,
                userId: String(user._id),
                type: "ride_payment",
            },
        });

        ride.paymentIntentId = order.id;
        ride.paymentStatus = "pending";
        ride.paymentRef = order.receipt || order.id;
        user.rides[rideIndex] = ride;
        await user.save();

        return res.status(201).json({
            message: "Payment order created",
            orderId: order.id,
            amount: order.amount,
            currency: order.currency,
            key: process.env.RAZORPAY_KEY_ID,
            bookingId: ride.bookingId,
            status: ride.paymentStatus,
        });
    } catch (error) {
        console.error("createPaymentOrder error", error?.message || error);
        return res.status(500).json({ message: "Unable to create payment order" });
    }
};

export const addPaymentMethod = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { type, label, last4, upiHandle, appName, brand } = req.body || {};

        if (!type || !["cash", "upi", "upi_app", "card", "wallet"].includes(type)) {
            return res.status(400).json({ message: "Valid payment type is required" });
        }

        if (type === "upi" && !String(upiHandle || "").trim()) {
            return res.status(400).json({ message: "UPI handle is required" });
        }

        if (type === "upi_app" && !String(appName || "").trim()) {
            return res.status(400).json({ message: "UPI app name is required" });
        }

        const user = await User.findById(req.auth.sub).select("paymentMethods");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        let autoLabel = "";
        if (type === "upi") {
            autoLabel = upiHandle;
        } else if (type === "upi_app") {
            autoLabel = upiHandle ? `${appName} (${upiHandle})` : String(appName);
        } else if (type === "card") {
            autoLabel = brand ? `${brand} ${last4 || ""}` : "";
        }

        const method = {
            id: `pm_${Date.now()}`,
            type,
            label: label || autoLabel,
            last4: last4 || "",
            upiHandle: upiHandle || "",
            appName: appName || "",
            brand: brand || "",
            addedAt: new Date(),
        };

        user.paymentMethods = user.paymentMethods || [];
        user.paymentMethods.unshift(method);
        user.paymentMethods = user.paymentMethods.slice(0, 8);

        await user.save();

        return res.status(201).json({ message: "Payment method added", method });
    } catch (error) {
        console.log("add payment method fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const deletePaymentMethod = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { methodId } = req.params;
        if (!methodId) {
            return res.status(400).json({ message: "Method ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("paymentMethods");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        user.paymentMethods = (user.paymentMethods || []).filter((m) => m.id !== methodId);
        await user.save();

        return res.status(200).json({ message: "Payment method removed" });
    } catch (error) {
        console.log("delete payment method fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

const findRideByPaymentIntent = async (paymentIntentId) => {
    if (!paymentIntentId) return null;
    const user = await User.findOne({ "rides.paymentIntentId": paymentIntentId }).select("rides");
    if (!user) return null;
    const rideIndex = (user.rides || []).findIndex((ride) => ride.paymentIntentId === paymentIntentId);
    if (rideIndex === -1) return null;
    return { user, rideIndex };
};

export const razorpayWebhook = async (req, res) => {
    try {
        const signature = req.headers["x-razorpay-signature"];
        const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));

        try {
            if (!signature || !verifyRazorpaySignature(rawBody, signature)) {
                return res.status(400).json({ message: "Invalid signature" });
            }
        } catch (sigErr) {
            console.error("razorpay signature error", sigErr?.message || sigErr);
            return res.status(400).json({ message: "Signature verification failed" });
        }

        const payload = JSON.parse(rawBody.toString());
        const eventName = payload?.event;
        const payment = payload?.payload?.payment?.entity;
        const order = payload?.payload?.order?.entity;
        const refund = payload?.payload?.refund?.entity;

        const notes = payment?.notes || order?.notes || refund?.notes || {};
        const paymentIntentId = payment?.order_id || order?.id || refund?.notes?.order_id;
        const paymentRef = payment?.id || refund?.id || order?.id;

        // Wallet top-up handling
        if (notes?.type === "wallet_topup" && notes?.userId) {
            const user = await User.findById(notes.userId).select("walletBalance walletTransactions");
            if (user) {
                const amount = Number(payment?.amount || order?.amount_paid || order?.amount || 0) / 100;
                const already = (user.walletTransactions || []).some((tx) => tx.id === paymentRef);
                if (!already && amount > 0) {
                    user.walletBalance = Number(user.walletBalance || 0) + amount;
                    user.walletTransactions = user.walletTransactions || [];
                    user.walletTransactions.push({
                        id: paymentRef,
                        type: "topup",
                        amount,
                        method: payment?.method || "razorpay",
                        ref: notes?.receipt || order?.receipt || paymentRef,
                        createdAt: new Date(),
                    });
                    await user.save();
                }
            }
            return res.status(200).json({ received: true });
        }

        if (!paymentIntentId) {
            return res.status(200).json({ received: true });
        }

        const match = await findRideByPaymentIntent(paymentIntentId);
        if (!match) {
            return res.status(200).json({ received: true });
        }

        const { user, rideIndex } = match;
        const ride = user.rides[rideIndex];

        if (eventName === "payment.authorized") {
            ride.paymentStatus = "authorized";
            ride.paymentRef = paymentRef || ride.paymentRef;
            ride.paymentType = payment?.method || ride.paymentType;
        } else if (eventName === "payment.captured" || eventName === "order.paid") {
            ride.paymentStatus = "paid";
            ride.paymentRef = paymentRef || ride.paymentRef;
            ride.paymentType = payment?.method || ride.paymentType;
            ride.receipt = {
                ...ride.receipt,
                total: Number(payment?.amount || order?.amount_paid || 0) / 100,
                currency: payment?.currency || order?.currency || ride?.receipt?.currency || "INR",
                paidAt: new Date(),
                method: payment?.method || ride?.paymentType || "upi",
                invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
            };
        } else if (eventName === "payment.failed") {
            ride.paymentStatus = "failed";
            ride.paymentRef = paymentRef || ride.paymentRef;
        } else if (eventName === "refund.processed") {
            ride.paymentStatus = "refunded";
            ride.paymentRef = paymentRef || ride.paymentRef;
        }

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(String(user._id), {
            type: "payment_status",
            bookingId: ride.bookingId,
            ride,
        });

        return res.status(200).json({ received: true });
    } catch (error) {
        console.error("razorpayWebhook error", error?.message || error);
        return res.status(500).json({ message: "Webhook processing failed" });
    }
};

export const payRide = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { paymentType, paymentMethodId, paymentRef } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides paymentMethods");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const ride = pickRideByBookingId(user.rides || [], bookingId);
        if (!ride) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const rideIndex = (user.rides || []).findIndex((item) => item === ride);

        if (["paid", "refunded"].includes(ride.paymentStatus)) {
            return res.status(400).json({ message: "Ride already settled" });
        }

        if (ride.status !== "completed" && ride.paymentStatus !== "authorized") {
            return res.status(400).json({ message: "Payment is available after ride completion" });
        }

        const resolvedType = ["cash", "upi", "upi_app", "card", "wallet"].includes(paymentType) ? paymentType : (ride.paymentType || "cash");

        const { netSubtotal, netTax, netTotal } = getRideTotals(ride);

        if (resolvedType === "wallet") {
            if ((user.walletBalance || 0) < netTotal) {
                return res.status(400).json({ message: "Insufficient wallet balance" });
            }

            const txId = `wt_${Date.now()}`;
            user.walletBalance = Number(user.walletBalance || 0) - netTotal;
            user.walletTransactions = user.walletTransactions || [];
            user.walletTransactions.push({
                id: txId,
                type: "debit",
                amount: netTotal,
                method: "wallet",
                ref: ride.bookingId,
                createdAt: new Date(),
            });

            ride.paymentType = "wallet";
            ride.paymentMethodId = paymentMethodId || ride.paymentMethodId || null;
            ride.paymentRef = paymentRef || ride.paymentRef || txId;
            ride.paymentStatus = "paid";
            ride.receipt = {
                subtotal: netSubtotal,
                tax: netTax,
                total: netTotal,
                currency: "INR",
                paidAt: new Date(),
                method: "wallet",
                invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
            };

            user.rides[rideIndex] = ride;
            await user.save();

            publishRideEvent(req.auth.sub, {
                type: "payment_status",
                bookingId: ride.bookingId,
                ride,
            });

            return res.status(200).json({ message: "Payment recorded via wallet", ride, walletDebit: netTotal });
        }

        ride.paymentType = resolvedType;
        ride.paymentMethodId = paymentMethodId || ride.paymentMethodId || null;
        ride.paymentRef = paymentRef || ride.paymentRef || `PAY-${Date.now()}`;
        ride.paymentStatus = "paid";
        ride.receipt = {
            subtotal: netSubtotal,
            tax: netTax,
            total: netTotal,
            currency: "INR",
            paidAt: new Date(),
            method: resolvedType,
            invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
        };

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(req.auth.sub, {
            type: "payment_status",
            bookingId: ride.bookingId,
            ride,
        });

        return res.status(200).json({
            message: "Payment recorded",
            ride,
        });
    } catch (error) {
        console.log("pay ride fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const applyPromo = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { code } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }
        if (!code) {
            return res.status(400).json({ message: "Promo code is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        if (["paid", "refunded"].includes(ride.paymentStatus)) {
            return res.status(400).json({ message: "Promo cannot be applied after payment" });
        }
        if (ride.status === "cancelled") {
            return res.status(400).json({ message: "Cancelled rides cannot use promos" });
        }

        const baseSubtotal = toFiniteNumber(ride?.receipt?.subtotal, toFiniteNumber(ride?.fare, 0));
        const { discount, description } = computePromoDiscount(code, baseSubtotal);

        if (!discount) {
            return res.status(400).json({ message: description || "Promo not applicable" });
        }

        const discountedSubtotal = Math.max(0, baseSubtotal - discount);
        const tax = Math.round(discountedSubtotal * 0.05);
        const total = discountedSubtotal + tax;

        ride.promo = {
            code: String(code).toUpperCase(),
            discountAmount: discount,
            description: description || String(code).toUpperCase(),
        };

        ride.receipt = {
            ...ride.receipt,
            subtotal: discountedSubtotal,
            tax,
            total,
        };

        ride.fareBreakdown = {
            ...(ride.fareBreakdown || {}),
            taxes: tax,
            total,
        };

        user.rides[rideIndex] = ride;
        await user.save();

        return res.status(200).json({
            message: "Promo applied",
            ride,
            discount,
            total,
        });
    } catch (error) {
        console.error("applyPromo fail", error?.message || error);
        return res.status(500).json({ message: "Unable to apply promo" });
    }
};

export const refundRide = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const requestedAmount = Number(req.body?.amount || 0);

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides walletBalance walletTransactions");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];

        if (ride.paymentStatus === "refunded") {
            return res.status(400).json({ message: "Ride already refunded" });
        }

        if (ride.paymentStatus !== "paid" && ride.paymentStatus !== "authorized") {
            return res.status(400).json({ message: "Refund available only for paid rides" });
        }

        const refundableTotal = toFiniteNumber(ride?.receipt?.total, toFiniteNumber(ride?.fare, 0));
        const amount = requestedAmount > 0 ? Math.min(requestedAmount, refundableTotal) : refundableTotal;

        if (!Number.isFinite(amount) || amount <= 0) {
            return res.status(400).json({ message: "Invalid refund amount" });
        }

        if (ride.paymentType === "cash") {
            return res.status(400).json({ message: "Cash rides cannot be refunded electronically" });
        }

        // Wallet refunds: credit back and record transaction
        if (ride.paymentType === "wallet") {
            const txId = `rf_${Date.now()}`;
            user.walletBalance = Number(user.walletBalance || 0) + amount;
            user.walletTransactions = user.walletTransactions || [];
            user.walletTransactions.push({
                id: txId,
                type: "refund",
                amount,
                method: "wallet",
                ref: ride.bookingId,
                createdAt: new Date(),
            });

            ride.paymentStatus = "refunded";
            ride.paymentRef = ride.paymentRef || txId;
            ride.receipt = {
                ...ride.receipt,
                refundAmount: amount,
                refundRef: txId,
                refundedAt: new Date(),
                method: ride?.receipt?.method || "wallet",
            };

            user.rides[rideIndex] = ride;
            await user.save();

            publishRideEvent(req.auth.sub, {
                type: "payment_status",
                bookingId: ride.bookingId,
                ride,
            });

            return res.status(200).json({ message: "Refund issued to wallet", ride, walletCredit: amount });
        }

        // Gateway refunds via Razorpay
        let client;
        try {
            client = getRazorpayClient();
        } catch (cfgErr) {
            return res.status(503).json({ message: "Payment gateway not configured" });
        }

        const paymentId = ride.paymentRef || ride?.receipt?.razorpayPaymentId || "";
        if (!paymentId) {
            return res.status(400).json({ message: "Payment reference not available for refund" });
        }

        const refund = await client.payments.refund(paymentId, {
            amount: Math.round(amount * 100),
            speed: "normal",
            notes: { bookingId: ride.bookingId, userId: String(user._id || req.auth.sub) },
        });

        ride.paymentStatus = "refunded";
        ride.paymentRef = refund?.id || ride.paymentRef;
        ride.receipt = {
            ...ride.receipt,
            refundAmount: amount,
            refundRef: refund?.id || ride.paymentRef,
            refundedAt: new Date(),
        };

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(req.auth.sub, {
            type: "payment_status",
            bookingId: ride.bookingId,
            ride,
        });

        return res.status(200).json({
            message: "Refund initiated",
            ride,
            refundId: refund?.id || null,
            refundStatus: refund?.status || "processed",
        });
    } catch (error) {
        console.error("refundRide fail", error?.message || error);
        return res.status(500).json({ message: "Unable to process refund" });
    }
};

export const configureSplitFare = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { shares } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        if (!Array.isArray(shares) || !shares.length) {
            return res.status(400).json({ message: "Shares are required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        if (["paid", "refunded"].includes(ride.paymentStatus)) {
            return res.status(400).json({ message: "Cannot split after payment" });
        }

        const { netSubtotal, netTax, netTotal } = getRideTotals(ride);

        const normalizedShares = shares
            .filter((s) => s && Number.isFinite(Number(s.amount)) && s.amount > 0 && s.participant)
            .map((s) => ({
                participant: String(s.participant).trim(),
                amount: Number(s.amount),
                status: "pending",
                paymentRef: "",
            }));

        if (!normalizedShares.length) {
            return res.status(400).json({ message: "Valid shares are required" });
        }

        const sum = normalizedShares.reduce((acc, s) => acc + Number(s.amount || 0), 0);
        if (Math.round(sum) !== Math.round(netTotal)) {
            return res.status(400).json({ message: "Shares must sum to total fare" });
        }

        ride.splitFare = {
            enabled: true,
            shares: normalizedShares,
        };

        user.rides[rideIndex] = ride;
        await user.save();

        return res.status(200).json({ message: "Split fare configured", ride });
    } catch (error) {
        console.error("configureSplitFare fail", error?.message || error);
        return res.status(500).json({ message: "Unable to configure split fare" });
    }
};

export const paySplitShare = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { participant } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }
        if (!participant) {
            return res.status(400).json({ message: "Participant is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides walletBalance walletTransactions");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        if (!ride.splitFare?.enabled || !Array.isArray(ride.splitFare.shares)) {
            return res.status(400).json({ message: "Split fare is not configured" });
        }

        const shareIndex = ride.splitFare.shares.findIndex((s) => String(s.participant).toLowerCase() === String(participant).toLowerCase());
        if (shareIndex === -1) {
            return res.status(404).json({ message: "Participant not found in split" });
        }

        const share = ride.splitFare.shares[shareIndex];
        if (share.status === "paid") {
            return res.status(400).json({ message: "Share already paid" });
        }

        const amount = Number(share.amount || 0);
        if ((user.walletBalance || 0) < amount) {
            return res.status(400).json({ message: "Insufficient wallet balance" });
        }

        const txId = `sf_${Date.now()}`;
        user.walletBalance = Number(user.walletBalance || 0) - amount;
        user.walletTransactions = user.walletTransactions || [];
        user.walletTransactions.push({
            id: txId,
            type: "debit",
            amount,
            method: "wallet_split",
            ref: `${ride.bookingId}:${share.participant}`,
            createdAt: new Date(),
        });

        ride.splitFare.shares[shareIndex] = {
            ...share,
            status: "paid",
            paymentRef: txId,
        };

        const allPaid = ride.splitFare.shares.every((s) => s.status === "paid");
        if (allPaid) {
            ride.paymentStatus = "paid";
            const { netSubtotal, netTax, netTotal } = getRideTotals(ride);
            ride.receipt = {
                ...ride.receipt,
                subtotal: netSubtotal,
                tax: netTax,
                total: netTotal,
                paidAt: new Date(),
                method: "wallet_split",
                invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
            };
        }

        user.rides[rideIndex] = ride;
        await user.save();

        publishRideEvent(req.auth.sub, {
            type: "payment_status",
            bookingId: ride.bookingId,
            ride,
        });

        return res.status(200).json({
            message: "Split share paid",
            ride,
            walletDebit: amount,
            participant: share.participant,
            allPaid,
        });
    } catch (error) {
        console.error("paySplitShare fail", error?.message || error);
        return res.status(500).json({ message: "Unable to pay split share" });
    }
};

export const emailRideInvoice = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("firstName lastName email rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((item) => item.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        const { subtotal, tax, total, gstPercent } = getInvoiceAmounts(ride);

        const invoiceNumber = `INV-${bookingId}`;
        const customerName = `${String(user.firstName || "").trim()} ${String(user.lastName || "").trim()}`.trim() || "SamCab Customer";
        const transporter = createEmailTransport();

        const { buffer } = await generateInvoicePdf({ ride, user });
        ride.receipt = {
            ...ride.receipt,
            subtotal,
            tax,
            total,
            invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
        };
        user.rides[rideIndex] = ride;
        await user.save();

        if (transporter) {
        await transporter.sendMail({
            from: `SamCab Billing <${process.env.SMTP_USER}>`,
            to: user.email,
            subject: `SamCab Invoice ${invoiceNumber}`,
            text: [
                `Hi ${customerName},`,
                "",
                `Your invoice for ride ${bookingId} is ready.`,
                "",
                `Invoice No: ${invoiceNumber}`,
                `Booked At: ${ride?.bookedAt ? new Date(ride.bookedAt).toLocaleString() : "-"}`,
                `From: ${ride?.fromAddress || "-"}`,
                `To: ${ride?.toAddress || "-"}`,
                `Vehicle: ${ride?.vehicleName || "-"}`,
                `Distance: ${Number(ride?.distanceKm || 0).toFixed(1)} km`,
                `Duration: ${Number(ride?.durationMinutes || 0)} min`,
                `Payment Type: ${String(ride?.paymentType || "cash").toUpperCase()}`,
                `Payment Status: ${String(ride?.paymentStatus || "pending").toUpperCase()}`,
                `Subtotal: ${formatCurrency(subtotal)}`,
                `GST (${gstPercent}%): ${formatCurrency(tax)}`,
                `Grand Total: ${formatCurrency(total)}`,
                "",
                "Thank you for riding with SamCab.",
            ].join("\n"),
            html: `
                <div style="font-family: Arial, sans-serif; color: #1f2937; line-height: 1.5;">
                    <h2 style="margin-bottom: 4px;">SamCab Ride Invoice</h2>
                    <p style="margin-top: 0; color: #6b7280;">Invoice No: <strong>${invoiceNumber}</strong></p>
                    <p>Hi ${customerName}, your ride invoice is below.</p>
                    <table style="border-collapse: collapse; width: 100%; margin: 14px 0;">
                        <tr><td style="padding: 6px 0; width: 160px;"><strong>Booking ID</strong></td><td style="padding: 6px 0;">${ride?.bookingId || "-"}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Booked At</strong></td><td style="padding: 6px 0;">${ride?.bookedAt ? new Date(ride.bookedAt).toLocaleString() : "-"}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>From</strong></td><td style="padding: 6px 0;">${ride?.fromAddress || "-"}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>To</strong></td><td style="padding: 6px 0;">${ride?.toAddress || "-"}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Vehicle</strong></td><td style="padding: 6px 0;">${ride?.vehicleName || "-"}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Distance</strong></td><td style="padding: 6px 0;">${Number(ride?.distanceKm || 0).toFixed(1)} km</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Duration</strong></td><td style="padding: 6px 0;">${Number(ride?.durationMinutes || 0)} min</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Payment Type</strong></td><td style="padding: 6px 0;">${String(ride?.paymentType || "cash").toUpperCase()}</td></tr>
                        <tr><td style="padding: 6px 0;"><strong>Payment Status</strong></td><td style="padding: 6px 0;">${String(ride?.paymentStatus || "pending").toUpperCase()}</td></tr>
                    </table>
                    <hr style="border: 0; border-top: 1px solid #e5e7eb;" />
                    <p><strong>Subtotal:</strong> ${formatCurrency(subtotal)}</p>
                    <p><strong>GST (${gstPercent}%):</strong> ${formatCurrency(tax)}</p>
                    <p style="font-size: 16px;"><strong>Grand Total:</strong> ${formatCurrency(total)}</p>
                    <p style="color: #6b7280;">Thank you for riding with SamCab.</p>
                </div>
            `,
            attachments: [
                {
                    filename: `invoice-${bookingId}.pdf`,
                    content: buffer,
                },
            ],
        });
        } else {
            console.warn("Invoice email skipped: SMTP is not configured");
        }

        return res.status(200).json({ message: "Invoice emailed successfully" });
    } catch (error) {
        console.log("email ride invoice fail", error);
        if (error.message === "EMAIL_SERVICE_UNAVAILABLE") {
            return res.status(503).json({ message: "Email service is not configured yet" });
        }
        return res.status(500).json({ message: "Server error" });
    }
};

export const downloadRideInvoice = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("firstName lastName email rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((item) => item.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        const { buffer, subtotal, tax, total } = await generateInvoicePdf({ ride, user });

        ride.receipt = {
            ...ride.receipt,
            subtotal,
            tax,
            total,
            invoiceUrl: ride?.receipt?.invoiceUrl || `/rides/${ride.bookingId}/receipt`,
        };
        user.rides[rideIndex] = ride;
        await user.save();

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename=invoice-${bookingId}.pdf`);
        return res.status(200).send(buffer);
    } catch (error) {
        console.error("downloadRideInvoice fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const createRideShareLink = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) return res.status(404).json({ message: "User not found" });

        const rideIndex = (user.rides || []).findIndex((r) => r.bookingId === bookingId);
        if (rideIndex === -1) return res.status(404).json({ message: "Ride not found" });

        const ride = user.rides[rideIndex];
        const token = crypto.randomBytes(12).toString("hex");
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

        ride.shareLink = { token, expiresAt };
        user.rides[rideIndex] = ride;
        await user.save();

        const url = `${process.env.FRONTEND_URL || "http://localhost:5173"}/share/${token}`;
        return res.status(200).json({ message: "Share link created", token, expiresAt, url });
    } catch (error) {
        console.error("createRideShareLink fail", error?.message || error);
        return res.status(500).json({ message: "Unable to create share link" });
    }
};

export const rateRide = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { rating, feedback } = req.body || {};
        const ratingValue = Number(rating);

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        if (!Number.isFinite(ratingValue) || ratingValue < 1 || ratingValue > 5) {
            return res.status(400).json({ message: "Rating must be between 1 and 5" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        user.rides[rideIndex].riderRating = Math.round(ratingValue);
        user.rides[rideIndex].riderFeedback = String(feedback || "").trim();

        await user.save();

        // Update vendor rating if vendorId present
        const vendorId = user.rides[rideIndex]?.driver?.vendorId;
        if (vendorId) {
            try {
                const VendorModel = (await import("../module/vendormodule.js")).default;
                const vendorDoc = await VendorModel.findById(vendorId);
                if (vendorDoc) {
                    const prevCount = Number(vendorDoc.ratingCount || 0);
                    const prevRating = Number(vendorDoc.rating || 0);
                    const newCount = prevCount + 1;
                    const newRating = newCount > 0 ? ((prevRating * prevCount) + ratingValue) / newCount : ratingValue;

                    vendorDoc.ratingCount = newCount;
                    vendorDoc.rating = Number(newRating.toFixed(2));
                    vendorDoc.recentRatings = vendorDoc.recentRatings || [];
                    vendorDoc.recentRatings.unshift({
                        score: ratingValue,
                        rideId: bookingId,
                        tags: [],
                        note: String(feedback || "").trim(),
                        ts: new Date(),
                    });
                    vendorDoc.recentRatings = vendorDoc.recentRatings.slice(0, 20);
                    await vendorDoc.save();
                }
            } catch (ratingErr) {
                console.log("vendor rating update error", ratingErr?.message || ratingErr);
            }
        }

        return res.status(200).json({
            message: "Ride rated successfully",
            ride: user.rides[rideIndex],
        });
    } catch (error) {
        console.log("rate ride fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const reportRideIssue = async (req, res) => {
    try {
        if (!req.auth?.sub || req.auth.role !== "user") {
            return res.status(401).json({ message: "Unauthorized" });
        }

        const { bookingId } = req.params;
        const { category, note, tags } = req.body || {};

        if (!bookingId) {
            return res.status(400).json({ message: "Booking ID is required" });
        }

        if (!String(category || "").trim()) {
            return res.status(400).json({ message: "Issue category is required" });
        }

        const user = await User.findById(req.auth.sub).select("rides");
        if (!user) {
            return res.status(404).json({ message: "User not found" });
        }

        const rideIndex = (user.rides || []).findIndex((ride) => ride.bookingId === bookingId);
        if (rideIndex === -1) {
            return res.status(404).json({ message: "Ride not found" });
        }

        const ride = user.rides[rideIndex];
        ride.issueReported = true;
        ride.issueCategory = String(category).trim();
        ride.issueNote = String(note || "").trim();
        ride.issueReportedAt = new Date();
        ride.issueTags = Array.isArray(tags) ? tags.map((t) => String(t)).filter(Boolean).slice(0, 8) : [];
        appendRideEvent(ride, "issue_reported", ride.issueCategory);

        user.rides[rideIndex] = ride;
        await user.save();

        return res.status(200).json({
            message: "Trip issue reported",
            ride,
        });
    } catch (error) {
        console.log("report ride issue fail", error);
        return res.status(500).json({ message: "Server error" });
    }
};

export const getall = async (req,res)=>{
    try {
        const alluser = await User.find({})

        return res.status(200).json({
            message:"all user find successfuly",
            alluser
        })
    } catch (error) {
        console.log("Fetching data Fail",error)
        return res.status(500).json({
            message: "Server error"
        });
    }
}



export const getone = async (req,res)=>{
    try {

        const {id} = req.params;
        const user = await User.findById(id)

        if(!user){
             return res.status(404).json({
            message:"User Not Found",
            user: null
        })

        }

        return res.status(200).json({
            message:"user find successfuly",
            user
        })
    } catch (error) {
        console.log("fetch fail",error)
        return res.status(500).json({
            message: "Server error"
        });
    }
}

export const getmobile = async (req,res)=>{
    try {
        const {mobile} =  req.query;

        if (!mobile) {
            return res.status(400).json({
                message: "Mobile is required"
            });
        }

        const user = await User.findOne({mobile})

        if (!user) {
            return res.status(404).json({
                message:"User Not Found",
                user: null
            })
        }

        return res.status(200).json({
            message:"User Found",
            user
        })

    } catch (error) {
        console.log("user Not Found",error)
        return res.status(500).json({
            message: "Server error"
        });
    }
}


export const deelete = async(req,res)=>{
try {
    const {id} = req.params
    const user = await User.findByIdAndDelete(id)

    if(!user){
        return res.status(404).json({
            message:"User Not Found",
        })
    }

    return res.status(200).json({
            message:"Delete Successfuly",
            user
        })
    
} catch (error) {
    console.log("User Not Found",error)
    return res.status(500).json({
        message: "Server error"
    });
}
}

export const updateuser = async(req,res)=>{
    try {
        const {id} = req.params;

        if (!req.auth || req.auth.sub !== id || req.auth.role !== "user") {
            return res.status(403).json({
                message: "You are not allowed to update this profile"
            });
        }

        const updates = { ...req.body };

        if (updates.password) {
            updates.password = await bcrypt.hash(updates.password, 10);
        }

        if (updates.email) {
            updates.email = updates.email.trim().toLowerCase();
        }

        const user = await User.findByIdAndUpdate(id, updates, {new:true, runValidators: true})
        if(!user)
        {
           return res.status(404).json({
            message:"User not Found",
            user: null
        })
        }
        return res.status(200).json({
            message:"Update Successfuly",
            user
        })
    } catch (error) {
        console.log("update fail",error)
        return res.status(500).json({
            message: "Server error"
        });
    }
}


export const updatenewway = async (req,res)=>{

    try {
        
        const {id} = req.params
        const {password}= req.body

        if (!req.auth || req.auth.sub !== id || req.auth.role !== "user") {
            return res.status(403).json({
                message: "You are not allowed to update this profile"
            });
        }

        if (!password) {
            return res.status(400).json({
                message: "Password is required"
            });
        }

        const hashedPassword = await bcrypt.hash(password,10);

        const user = await User.findByIdAndUpdate(
            id,
            { password: hashedPassword },
            {new:true, runValidators: true}
        )

        if (!user) {
            return res.status(404).json({
                message:"user not found"
            })
        }

        return res.status(200).json({
            message:"user Update successfuly",
            user
        })
        
    } catch (error) {
        console.log("update fail",error)
        return res.status(500).json({
            message: "Server error"
        });
    }
}


