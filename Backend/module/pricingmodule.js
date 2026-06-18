import mongoose from "mongoose";

const pricingSchema = new mongoose.Schema(
  {
    city: { type: String, default: "global", lowercase: true, trim: true },
    vehicleType: { type: String, default: "car", lowercase: true, trim: true },
    base: { type: Number, default: 40 },
    perKm: { type: Number, default: 12 },
    perMin: { type: Number, default: 1.7 },
    surgeFloor: { type: Number, default: 1 },
    surgeCap: { type: Number, default: 3 },
    active: { type: Boolean, default: true },
    label: { type: String, default: "" },
  },
  { timestamps: true }
);

const PricingConfig = mongoose.model("PricingConfig", pricingSchema);
export default PricingConfig;
