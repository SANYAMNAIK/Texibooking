import mongoose from "mongoose";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^([+]?[0-9]{8,15}|social-[\w-]+)$/;

const stopSchema = new mongoose.Schema({
    address: { type: String, default: "" },
    lat: { type: Number, default: null },
    lon: { type: Number, default: null },
    sequence: { type: Number, default: 0 },
    reachedAt: { type: Date, default: null },
}, { _id: false });

const splitShareSchema = new mongoose.Schema({
    participant: { type: String, required: true },
    amount: { type: Number, required: true },
    status: { type: String, enum: ["pending", "paid", "failed", "refunded"], default: "pending" },
    paymentRef: { type: String, default: "" },
}, { _id: false });

const paymentMethodSchema = new mongoose.Schema({
    id: { type: String, required: true },
    type: { type: String, enum: ["cash", "upi", "upi_app", "card", "wallet"], required: true },
    label: { type: String, default: "" },
    last4: { type: String, default: "" },
    upiHandle: { type: String, default: "" },
    appName: { type: String, default: "" },
    brand: { type: String, default: "" },
    addedAt: { type: Date, default: Date.now },
}, { _id: false });

const walletTransactionSchema = new mongoose.Schema({
    id: { type: String, required: true },
    type: { type: String, enum: ["topup", "debit", "refund"], required: true },
    amount: { type: Number, required: true },
    method: { type: String, default: "" },
    ref: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
}, { _id: false });

const savedPlaceSchema = new mongoose.Schema({
    id: { type: String, default: () => new mongoose.Types.ObjectId().toString() },
    type: { type: String, enum: ["home", "work", "other"], default: "other" },
    label: { type: String, default: "" },
    address: { type: String, default: "" },
    lat: { type: Number, default: null },
    lon: { type: Number, default: null },
    placeId: { type: String, default: "" },
    note: { type: String, default: "" },
    updatedAt: { type: Date, default: Date.now },
}, { _id: false });

const favoriteDriverSchema = new mongoose.Schema({
    driverId: { type: String, required: true },
    name: { type: String, default: "" },
    vehicle: { type: String, default: "" },
    rating: { type: Number, default: null },
    note: { type: String, default: "" },
    addedAt: { type: Date, default: Date.now },
}, { _id: false });

const trustedContactSchema = new mongoose.Schema({
    id: { type: String, default: () => new mongoose.Types.ObjectId().toString() },
    name: { type: String, required: true },
    phone: { type: String, required: true },
    relation: { type: String, default: "" },
    notifyBy: { type: [String], default: ["sms"] },
    addedAt: { type: Date, default: Date.now },
}, { _id: false });

const rideEventSchema = new mongoose.Schema({
    type: { type: String, required: true },
    note: { type: String, default: "" },
    ts: { type: Date, default: Date.now },
}, { _id: false });

const rideSosSchema = new mongoose.Schema({
    reason: { type: String, default: "" },
    lat: { type: Number, default: null },
    lon: { type: Number, default: null },
    status: { type: String, enum: ["active", "resolved"], default: "active" },
    createdAt: { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    note: { type: String, default: "" },
}, { _id: false });

const supportTicketMessageSchema = new mongoose.Schema({
    from: { type: String, enum: ["user", "agent"], default: "user" },
    text: { type: String, default: "" },
    createdAt: { type: Date, default: Date.now },
}, { _id: false });

const supportTicketSchema = new mongoose.Schema({
    id: { type: String, default: () => `tkt_${Date.now()}` },
    bookingId: { type: String, default: "" },
    category: { type: String, default: "general" },
    description: { type: String, default: "" },
    status: { type: String, enum: ["open", "in_progress", "resolved"], default: "open" },
    messages: { type: [supportTicketMessageSchema], default: [] },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
}, { _id: false });

const chatbotMessageSchema = new mongoose.Schema({
    id: { type: String, required: true },
    role: { type: String, enum: ["user", "bot"], required: true },
    text: { type: String, default: "" },
    quickReplies: { type: [String], default: [] },
    estimate: { type: mongoose.Schema.Types.Mixed, default: null },
    createdAt: { type: Date, default: Date.now },
}, { _id: false });

const chatbotSessionSchema = new mongoose.Schema({
    id: { type: String, required: true },
    title: { type: String, default: "New chat" },
    isPinned: { type: Boolean, default: false },
    status: { type: String, enum: ["active", "archived"], default: "active" },
    context: {
        pendingIntent: { type: String, default: "" },
        pendingFrom: { type: String, default: "" },
    },
    messages: { type: [chatbotMessageSchema], default: [] },
    createdAt: { type: Date, default: Date.now },
    updatedAt: { type: Date, default: Date.now },
    lastMessageAt: { type: Date, default: Date.now },
}, { _id: false });

const rideSchema = new mongoose.Schema({
    bookingId: { type: String, required: true, trim: true },
    fromAddress: { type: String, required: true, trim: true },
    toAddress: { type: String, required: true, trim: true },
    fromLat: { type: Number, default: null },
    fromLon: { type: Number, default: null },
    toLat: { type: Number, default: null },
    toLon: { type: Number, default: null },
    distanceKm: { type: Number, required: true },
    durationMinutes: { type: Number, required: true },
    routeSource: { type: String, enum: ["road", "fallback"], default: "fallback" },
    vehicleId: { type: String, required: true, trim: true },
    vehicleName: { type: String, required: true, trim: true },
    vehicleType: { type: String, default: "car" },
    fare: { type: Number, required: true },
    etaMinutes: { type: Number, required: true },
    etaPredictionSec: { type: Number, default: null },
    pickupTiming: { type: String, enum: ["now", "schedule"], default: "now" },
    scheduledFor: { type: Date, default: null },
    scheduledStatus: { type: String, enum: ["pending", "queued", "dispatched", "late", "cancelled"], default: "pending" },
    scheduledDispatchedAt: { type: Date, default: null },
    rideFor: { type: String, enum: ["me", "other"], default: "me" },
    stops: { type: [stopSchema], default: [] },
    surgeMultiplier: { type: Number, default: 1 },
    preferences: {
        ac: { type: Boolean, default: false },
        femaleDriver: { type: Boolean, default: false },
    },
    pinCode: { type: String, default: "" },
    dropPinCode: { type: String, default: "" },
    pinVerifiedAt: { type: Date, default: null },
    pickupOtpAttempts: { type: Number, default: 0 },
    pickupOtpLockedUntil: { type: Date, default: null },
    paymentType: { type: String, enum: ["cash", "upi", "upi_app", "card", "wallet"], default: "cash" },
    paymentMethodId: { type: String, default: null, trim: true },
    paymentStatus: { type: String, enum: ["pending", "authorized", "paid", "failed", "refunded"], default: "pending" },
    paymentRef: { type: String, default: "", trim: true },
    paymentIntentId: { type: String, default: "", trim: true },
    splitFare: {
        enabled: { type: Boolean, default: false },
        shares: { type: [splitShareSchema], default: [] },
    },
    promo: {
        code: { type: String, default: "" },
        discountAmount: { type: Number, default: 0 },
        description: { type: String, default: "" },
    },
    receipt: {
        subtotal: { type: Number, default: null },
        tax: { type: Number, default: null },
        total: { type: Number, default: null },
        currency: { type: String, default: "INR" },
        paidAt: { type: Date, default: null },
        method: { type: String, default: "" },
        invoiceUrl: { type: String, default: "" },
        refundAmount: { type: Number, default: null },
        refundRef: { type: String, default: "" },
        refundedAt: { type: Date, default: null },
    },
    fareBreakdown: {
        baseFare: { type: Number, default: 0 },
        distanceFare: { type: Number, default: 0 },
        timeFare: { type: Number, default: 0 },
        surgeAmount: { type: Number, default: 0 },
        taxes: { type: Number, default: 0 },
        total: { type: Number, default: 0 },
        surgeMultiplier: { type: Number, default: 1 },
    },
    shareLink: {
        token: { type: String, default: "" },
        expiresAt: { type: Date, default: null },
    },
    chatMessages: {
        type: [
            {
                from: { type: String, enum: ["user", "driver"], default: "user" },
                text: { type: String, default: "" },
                sentAt: { type: Date, default: Date.now },
            },
        ],
        default: [],
    },
    routeDeviationFlags: {
        type: [
            {
                at: { type: Date, default: Date.now },
                distanceKm: { type: Number, default: 0 },
                note: { type: String, default: "" },
                lat: { type: Number, default: null },
                lon: { type: Number, default: null },
            },
        ],
        default: [],
    },
    sosEvents: { type: [rideSosSchema], default: [] },
    sosActive: { type: Boolean, default: false },
    events: { type: [rideEventSchema], default: [] },
    status: {
        type: String,
        enum: ["searching", "driver_assigned", "arriving", "ongoing", "completed", "cancelled", "confirmed", "en_route", "no_driver"],
        default: "searching",
    },
    cancellationReason: { type: String, default: "", trim: true },
    cancellationFee: { type: Number, default: 0 },
    cancelledAt: { type: Date, default: null },
    driver: {
        name: { type: String, default: "" },
        phone: { type: String, default: "" },
        vehicle: { type: String, default: "" },
        plate: { type: String, default: "" },
        photoUrl: { type: String, default: "" },
        rating: { type: Number, default: null },
        vendorId: { type: String, default: "" },
        verified: { type: Boolean, default: false },
        verifiedAt: { type: Date, default: null },
    },
    currentPosition: {
        lat: { type: Number, default: null },
        lon: { type: Number, default: null },
        updatedAt: { type: Date, default: null },
    },
    route: { type: [{ lat: Number, lon: Number }], default: [] },
    riderRating: { type: Number, min: 1, max: 5, default: null },
    riderFeedback: { type: String, default: "", trim: true },
    issueReported: { type: Boolean, default: false },
    issueCategory: { type: String, default: "", trim: true },
    issueNote: { type: String, default: "", trim: true },
    issueTags: { type: [String], default: [] },
    issueReportedAt: { type: Date, default: null },
    bookedAt: { type: Date, default: Date.now },
}, { _id: true });

const registerschema = new mongoose.Schema({
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, match: emailPattern },
    mobile: { type: String, required: true, trim: true, match: phonePattern },
    password: { type: String, required: true, select: false, minlength: 8 },
    avatarUrl: { type: String, default: "", trim: true },
    emergencyContactName: { type: String, default: "", trim: true },
    emergencyContactPhone: { type: String, default: "", trim: true },
    resetPasswordTokenHash: { type: String, default: null },
    resetPasswordExpiresAt: { type: Date, default: null },
    language: { type: String, default: "en" },
    savedPlaces: { type: [savedPlaceSchema], default: [] },
    favoriteDrivers: { type: [favoriteDriverSchema], default: [] },
    rideHistoryFilters: {
        statuses: { type: [String], default: [] },
        vehicleTypes: { type: [String], default: [] },
        paymentMethods: { type: [String], default: [] },
        fromDate: { type: Date, default: null },
        toDate: { type: Date, default: null },
    },
    trustedContacts: { type: [trustedContactSchema], default: [] },
    paymentMethods: { type: [paymentMethodSchema], default: [] },
    walletBalance: { type: Number, default: 0 },
    walletTransactions: { type: [walletTransactionSchema], default: [] },
    supportTickets: { type: [supportTicketSchema], default: [] },
    chatbotSessions: { type: [chatbotSessionSchema], default: [] },
    rides: { type: [rideSchema], default: [] },
    status: { type: String, enum: ["active", "suspended", "blocked"], default: "active", index: true },
}, {
    timestamps: true,
});

registerschema.index({ "rides.driver.vendorId": 1, "rides.bookedAt": -1 });
registerschema.index({ "rides.bookingId": 1 });
registerschema.index({ "rides.status": 1, "rides.bookedAt": -1 });
registerschema.index({ "rides.scheduledStatus": 1, "rides.scheduledFor": 1 });
registerschema.index({ "rides.paymentStatus": 1, "rides.bookedAt": -1 });
registerschema.index({ "rides.status": 1, "rides.pickupTiming": 1, "rides.bookedAt": -1 });
registerschema.index({ mobile: 1 });
registerschema.index({ status: 1, createdAt: -1 });

const User = mongoose.model("User", registerschema);
export default User;