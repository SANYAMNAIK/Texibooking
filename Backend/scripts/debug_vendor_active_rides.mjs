import mongoose from "mongoose";
import dotenv from "dotenv";
import User from "../module/registermodule.js";
import vendor from "../module/vendormodule.js";

dotenv.config();

const uri = process.env.MONGO_URI || process.env.MONGO_URL;
const dbName = process.env.MONGO_DB_NAME || "Tex";
if (!uri) {
  console.log("NO_MONGO_URI");
  process.exit(0);
}

const ACTIVE = new Set(["driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);

const main = async () => {
  await mongoose.connect(uri, { dbName });

  const vendors = await vendor.find({}).select("firstName lastName email").lean();
  const target =
    vendors.find((v) => `${v.firstName || ""} ${v.lastName || ""}`.toLowerCase().includes("sanyam")) ||
    vendors.find((v) => String(v.email || "").toLowerCase().includes("naksanyam"));

  if (!target) {
    console.log("TARGET_VENDOR_NOT_FOUND");
    console.log(JSON.stringify({
      vendorCount: vendors.length,
      sample: vendors.slice(0, 20).map((v) => ({
        id: String(v._id),
        name: `${v.firstName || ""} ${v.lastName || ""}`.trim(),
        email: v.email || "",
      })),
    }, null, 2));
    await mongoose.disconnect();
    return;
  }

  const vendorId = String(target._id);

  const rows = await User.aggregate([
    { $unwind: "$rides" },
    { $match: { "rides.driver.vendorId": vendorId } },
    { $sort: { "rides.bookedAt": -1 } },
    {
      $project: {
        userId: "$_id",
        bookingId: "$rides.bookingId",
        status: "$rides.status",
        bookedAt: "$rides.bookedAt",
        completedAt: "$rides.completedAt",
        cancelledAt: "$rides.cancelledAt",
        fromAddress: "$rides.fromAddress",
        toAddress: "$rides.toAddress",
      },
    },
    { $limit: 40 },
  ]);

  const active = rows.filter((r) => ACTIVE.has(String(r.status || "")));
  const byBooking = new Map();
  for (const row of rows) {
    const key = String(row.bookingId || "");
    if (!key) continue;
    if (!byBooking.has(key)) byBooking.set(key, []);
    byBooking.get(key).push(row);
  }

  const duplicates = [...byBooking.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([bookingId, list]) => ({
      bookingId,
      statuses: list.map((x) => x.status),
      count: list.length,
    }));

  console.log(JSON.stringify({
    vendorId,
    vendorName: `${target.firstName || ""} ${target.lastName || ""}`.trim(),
    activeCount: active.length,
    active,
    duplicates,
  }, null, 2));

  await mongoose.disconnect();
};

main().catch(async (err) => {
  console.error("DEBUG_VENDOR_ACTIVE_RIDES_FAILED", err?.message || err);
  try {
    await mongoose.disconnect();
  } catch {}
  process.exit(1);
});
