import mongoose from "mongoose";

const adminAuditSchema = new mongoose.Schema({
  adminId: { type: mongoose.Schema.Types.ObjectId, ref: "Admin", required: true, index: true },
  action: { type: String, required: true, trim: true, index: true },
  targetType: { type: String, default: "", trim: true },
  targetId: { type: String, default: "", trim: true, index: true },
  note: { type: String, default: "", trim: true },
  meta: { type: mongoose.Schema.Types.Mixed, default: {} },
  ip: { type: String, default: "" },
}, { timestamps: true });

adminAuditSchema.index({ createdAt: -1 });
adminAuditSchema.index({ adminId: 1, createdAt: -1 });
adminAuditSchema.index({ action: 1, createdAt: -1 });

const AdminAudit = mongoose.model("AdminAudit", adminAuditSchema);
export default AdminAudit;
