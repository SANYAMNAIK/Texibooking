import mongoose from "mongoose";

const kycDocTypes = ["license", "rc", "insurance", "id_proof", "profile_photo"];
const kycStatuses = ["pending", "approved", "rejected", "resubmitted"];

const vendorDocumentSchema = new mongoose.Schema(
  {
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Vendor",
      required: true,
      index: true,
    },
    docType: {
      type: String,
      enum: kycDocTypes,
      required: true,
      index: true,
    },
    fileUrl: {
      type: String,
      default: "",
      trim: true,
    },
    publicId: {
      type: String,
      default: "",
      trim: true,
    },
    fileData: {
      type: Buffer,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: kycStatuses,
      default: "pending",
      index: true,
    },
    reviewNote: {
      type: String,
      default: "",
      trim: true,
    },
    reviewedBy: {
      type: String,
      default: "",
      trim: true,
    },
    reviewedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

vendorDocumentSchema.index({ vendorId: 1, docType: 1 }, { unique: true });
vendorDocumentSchema.index({ status: 1, updatedAt: -1 });

const vendorDocument = mongoose.model("VendorDocument", vendorDocumentSchema);

export { kycDocTypes, kycStatuses };
export default vendorDocument;
