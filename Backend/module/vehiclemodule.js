import mongoose from "mongoose";

const vehicleTypes = ["car", "auto", "bike", "ev", "other"];

const vehicleSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true,
    },
    vehicleType: {
      type: String,
      enum: vehicleTypes,
      required: true,
      lowercase: true,
      trim: true,
    },
    model: {
      type: String,
      required: true,
      trim: true,
    },
    color: {
      type: String,
      required: true,
      trim: true,
    },
    numberPlate: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

const vehicle = mongoose.model("Vehicle", vehicleSchema);

export { vehicleTypes };
export default vehicle;
