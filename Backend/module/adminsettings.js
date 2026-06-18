import mongoose from "mongoose";

const adminSettingsSchema = new mongoose.Schema(
  {
    commissionRate: { type: Number, default: 0.2 },
    surgeMultiplier: { type: Number, default: 1 },
    fareMultiplier: { type: Number, default: 1 },
    incentiveRidesTarget: { type: Number, default: 10 },
    incentiveBonusAmount: { type: Number, default: 500 },
    peakHourBonusAmount: { type: Number, default: 50 },
    peakHourWindows: {
      type: [new mongoose.Schema({ startHour: Number, endHour: Number }, { _id: false })],
      default: [
        { startHour: 7, endHour: 10 },
        { startHour: 17, endHour: 20 },
      ],
    },
    updatedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const AdminSettings = mongoose.model("AdminSettings", adminSettingsSchema);
export default AdminSettings;
