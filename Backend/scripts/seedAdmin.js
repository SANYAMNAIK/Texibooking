import "dotenv/config";
import bcrypt from "bcrypt";
import mongoose from "mongoose";
import dbconnection from "../db.js";
import Admin from "../module/adminmodule.js";

const parseArgs = () => {
  const args = process.argv.slice(2);
  const params = {};
  args.forEach((arg) => {
    const [key, value] = arg.split("=");
    if (key && value) {
      params[key] = value;
    }
  });
  return params;
};

const run = async () => {
  const params = parseArgs();
  const email = (params.email || process.env.SEED_ADMIN_EMAIL || "").trim().toLowerCase();
  const password = params.password || process.env.SEED_ADMIN_PASSWORD || "";
  const firstName = params.firstName || process.env.SEED_ADMIN_FIRSTNAME || "Admin";
  const lastName = params.lastName || process.env.SEED_ADMIN_LASTNAME || "";
  const role = params.role || process.env.SEED_ADMIN_ROLE || "super_admin";

  if (!email || !password) {
    console.error("Usage: node scripts/seedAdmin.js email=admin@example.com password=StrongPass123");
    process.exit(1);
  }

  await dbconnection();

  const hash = await bcrypt.hash(password, 10);
  const update = { firstName, lastName, role, email, password: hash, isActive: true };

  const existing = await Admin.findOne({ email });
  if (existing) {
    await Admin.updateOne({ email }, update);
    console.log(`Updated admin ${email}`);
  } else {
    await Admin.create(update);
    console.log(`Created admin ${email}`);
  }

  await mongoose.connection.close();
};

run().catch((err) => {
  console.error("Failed to seed admin", err);
  process.exit(1);
});
