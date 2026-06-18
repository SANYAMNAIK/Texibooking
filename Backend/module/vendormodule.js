import mongoose from "mongoose";

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^([+]?[0-9]{8,15}|social-[\w-]+)$/;

const vendorSchema = new mongoose.Schema({
  firstName: {
    type: String,
    required: true,
    trim: true,
  },

  lastName: {
    type: String,
    required: true,
    trim: true,
  },

  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    match: emailPattern,
  },

  mobile: {
    type: String,
    required: true,
    trim: true,
    match: phonePattern,
  },

  password: {
    type: String,
    required: true,
    select: false,
    minlength: 8,
  },

  avatarUrl: {
    type: String,
    default: "",
    trim: true,
  },

  emergencyContactName: {
    type: String,
    default: "",
    trim: true,
  },

  emergencyContactPhone: {
    type: String,
    default: "",
    trim: true,
  },

  resetPasswordTokenHash: {
    type: String,
    default: null,
  },

  resetPasswordExpiresAt: {
    type: Date,
    default: null,
  },

  rating: { type: Number, default: 5 },
  ratingCount: { type: Number, default: 0 },
  recentRatings: {
    type: [new mongoose.Schema({
      score: { type: Number, min: 1, max: 5 },
      rideId: { type: String, default: "" },
      tags: { type: [String], default: [] },
      note: { type: String, default: "" },
      ts: { type: Date, default: Date.now },
    }, { _id: false })],
    default: [],
  },

  kycStatus: {
    type: String,
    enum: ["not_submitted", "pending", "approved", "rejected"],
    default: "not_submitted",
    index: true,
  },

  status: {
    type: String,
    enum: ["active", "suspended", "blocked"],
    default: "active",
    index: true,
  },

  payoutBalance: { type: Number, default: 0 },
  walletBalance: { type: Number, default: 0 },
  walletTransactions: {
    type: [new mongoose.Schema({
      id: { type: String, default: () => `wtx_${Date.now()}` },
      type: { type: String, enum: ["credit", "debit"], default: "credit" },
      amount: { type: Number, required: true },
      note: { type: String, default: "" },
      createdAt: { type: Date, default: Date.now },
      balanceAfter: { type: Number, default: 0 },
      ref: { type: String, default: "" },
    }, { _id: false })],
    default: [],
  },
  earningsLedger: {
    type: [new mongoose.Schema({
      id: { type: String, default: () => `leg_${Date.now()}` },
      bookingId: { type: String, default: "" },
      grossFare: { type: Number, default: 0 },
      commission: { type: Number, default: 0 },
      incentive: { type: Number, default: 0 },
      tip: { type: Number, default: 0 },
      netEarning: { type: Number, default: 0 },
      note: { type: String, default: "" },
      createdAt: { type: Date, default: Date.now },
    }, { _id: false })],
    default: [],
  },
  payoutHistory: {
    type: [new mongoose.Schema({
      id: { type: String, default: () => `pay_${Date.now()}` },
      amount: { type: Number, required: true },
      method: { type: String, default: "manual" },
      ref: { type: String, default: "" },
      status: { type: String, enum: ["pending", "processing", "paid", "rejected"], default: "pending" },
      requestedAt: { type: Date, default: Date.now },
      processedAt: { type: Date, default: null },
      note: { type: String, default: "" },
    }, { _id: false })],
    default: [],
  },

  shiftSessions: {
    type: [new mongoose.Schema({
      id: { type: String, default: () => `shift_${Date.now()}` },
      startAt: { type: Date, required: true },
      endAt: { type: Date, default: null },
      durationMinutes: { type: Number, default: 0 },
      status: { type: String, enum: ["open", "closed"], default: "open" },
    }, { _id: false })],
    default: [],
  },

  vendorSettings: {
    type: new mongoose.Schema({
      maxPickupKm: { type: Number, min: 1, max: 30, default: 8 },
      nightRides: { type: Boolean, default: true },
      cashRides: { type: Boolean, default: true },
      quietHours: { type: Boolean, default: false },
      pushNotifications: { type: Boolean, default: true },
      smsNotifications: { type: Boolean, default: true },
      emailSummary: { type: Boolean, default: false },
      payoutMode: { type: String, enum: ["daily", "weekly", "manual"], default: "daily" },
      upiId: { type: String, default: "", trim: true },
    }, { _id: false }),
    default: () => ({
      maxPickupKm: 8,
      nightRides: true,
      cashRides: true,
      quietHours: false,
      pushNotifications: true,
      smsNotifications: true,
      emailSummary: false,
      payoutMode: "daily",
      upiId: "",
    }),
  },

  isOnline: {
    type: Boolean,
    default: false,
    index: true,
  },

  activeVehicleId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "Vehicle",
    default: null,
  }

}, {
  timestamps: true
});

vendorSchema.index({ status: 1, isOnline: 1, kycStatus: 1, activeVehicleId: 1 });
vendorSchema.index({ mobile: 1 });
vendorSchema.index({ status: 1, createdAt: -1 });
vendorSchema.index({ kycStatus: 1, updatedAt: -1 });

const vendor = mongoose.model("Vendor", vendorSchema);

export default vendor;