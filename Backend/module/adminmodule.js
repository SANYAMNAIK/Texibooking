import mongoose from "mongoose";

const adminSchema = new mongoose.Schema({
  firstName: { type: String, required: true, trim: true },
  lastName: { type: String, default: "", trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true, select: false },
  role: { type: String, enum: ["super_admin", "support_admin", "finance_admin"], default: "super_admin" },
  avatarUrl: { type: String, default: "" },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

const Admin = mongoose.model("Admin", adminSchema);
export default Admin;
