import "../db.js";
import vendor from "../module/vendormodule.js";
import User from "../module/registermodule.js";
import { listActiveDriverSnapshots } from "../utils/redisPresence.js";
import { getIo } from "../utils/socket.js";

/**
 * Debug script to check why ride requests are not reaching vendors
 * Run: node Backend/scripts/debugRideDispatch.js
 */

const debug = async () => {
  console.log("🔍 SAM CAB - Ride Dispatch Debugging\n");
  console.log("=" .repeat(60));

  try {
    // 1. Check if vendors exist
    console.log("\n📋 Step 1: Checking vendors in database...");
    const allVendors = await vendor.find({}).select("fullname email status isOnline activeVehicleId kycStatus").lean();
    console.log(`   Total vendors: ${allVendors.length}`);

    if (allVendors.length === 0) {
      console.log("   ❌ NO VENDORS FOUND! Create a vendor first.");
      process.exit(1);
    }

    allVendors.forEach((v, idx) => {
      console.log(`   ${idx + 1}. ${v.fullname} (${v.email})`);
      console.log(`      - ID: ${v._id}`);
      console.log(`      - Status: ${v.status}`);
      console.log(`      - Online: ${v.isOnline ? '✅ YES' : '❌ NO'}`);
      console.log(`      - Vehicle: ${v.activeVehicleId || 'None'}`);
      console.log(`      - KYC: ${v.kycStatus || 'pending'}`);
    });

    // 2. Check online vendors
    console.log("\n📋 Step 2: Checking online vendors...");
    const onlineVendors = await vendor.find({ isOnline: true, status: "active" }).select("fullname email").lean();
    console.log(`   Online & Active vendors: ${onlineVendors.length}`);

    if (onlineVendors.length === 0) {
      console.log("   ❌ NO ONLINE VENDORS! Vendors need to:");
      console.log("      1. Have status = 'active'");
      console.log("      2. Be online (isOnline = true)");
      console.log("      3. Have KYC approved (or SKIP_KYC_CHECK=true)");
    } else {
      onlineVendors.forEach((v, idx) => {
        console.log(`   ${idx + 1}. ${v.fullname} (${v.email}) - ID: ${v._id}`);
      });
    }

    // 3. Check Redis presence
    console.log("\n📋 Step 3: Checking Redis driver snapshots...");
    try {
      const redisDrivers = await listActiveDriverSnapshots(50);
      console.log(`   Redis active drivers: ${redisDrivers.length}`);

      if (redisDrivers.length === 0) {
        console.log("   ⚠️  NO DRIVERS IN REDIS! This means:");
        console.log("      - Vendor went online but location not updated to Redis");
        console.log("      - Redis connection might be down");
        console.log("      - Driver location updates not being sent");
      } else {
        redisDrivers.forEach((d, idx) => {
          console.log(`   ${idx + 1}. Vendor ID: ${d.vendorId}`);
          console.log(`      - Online: ${d.isOnline ? '✅' : '❌'}`);
          console.log(`      - Status: ${d.status}`);
          console.log(`      - Lat/Lon: ${d.lat}, ${d.lon}`);
          console.log(`      - Vehicle: ${d.vehicleId || 'None'}`);
          console.log(`      - Updated: ${new Date(d.updatedAt).toLocaleString()}`);
        });
      }
    } catch (redisErr) {
      console.log(`   ❌ REDIS ERROR: ${redisErr.message}`);
      console.log("   Check if Redis is running: redis-cli ping");
    }

    // 4. Check Socket.io connection
    console.log("\n📋 Step 4: Checking Socket.io...");
    const io = getIo();
    if (!io) {
      console.log("   ❌ Socket.io NOT INITIALIZED!");
    } else {
      console.log("   ✅ Socket.io is initialized");

      // Check connected sockets
      const sockets = await io.fetchSockets();
      console.log(`   Connected sockets: ${sockets.length}`);

      const vendorSockets = sockets.filter(s => s.rooms.has(`vendor:${s.handshake.auth?.vendorId || s.handshake.auth?.userId}`));
      console.log(`   Vendor sockets: ${vendorSockets.length}`);

      if (vendorSockets.length === 0) {
        console.log("   ⚠️  NO VENDOR SOCKETS CONNECTED!");
        console.log("      Vendors need to connect via Socket.io from frontend");
      } else {
        vendorSockets.forEach((s, idx) => {
          const vendorId = s.handshake.auth?.vendorId || s.handshake.auth?.userId;
          console.log(`   ${idx + 1}. Vendor Socket ID: ${s.id}`);
          console.log(`      - Vendor ID: ${vendorId}`);
          console.log(`      - Rooms: ${Array.from(s.rooms).join(', ')}`);
        });
      }
    }

    // 5. Check recent user rides
    console.log("\n📋 Step 5: Checking recent ride requests...");
    const usersWithRides = await User.find({ "rides.0": { $exists: true } })
      .select("fullname email rides")
      .sort({ "rides.bookedAt": -1 })
      .limit(5)
      .lean();

    if (usersWithRides.length === 0) {
      console.log("   ℹ️  No ride requests found yet");
    } else {
      usersWithRides.forEach((user) => {
        const latestRide = user.rides[0];
        console.log(`\n   User: ${user.fullname} (${user.email})`);
        console.log(`   Latest Ride:`);
        console.log(`      - Booking ID: ${latestRide.bookingId}`);
        console.log(`      - Status: ${latestRide.status}`);
        console.log(`      - From: ${latestRide.fromAddress}`);
        console.log(`      - To: ${latestRide.toAddress}`);
        console.log(`      - Booked At: ${new Date(latestRide.bookedAt).toLocaleString()}`);
        console.log(`      - Fare: ₹${latestRide.fare}`);
      });
    }

    // 6. Environment checks
    console.log("\n📋 Step 6: Environment configuration...");
    console.log(`   SKIP_KYC_CHECK: ${process.env.SKIP_KYC_CHECK || 'false'}`);
    console.log(`   DISPATCH_REQUIRE_SOCKET: ${process.env.DISPATCH_REQUIRE_SOCKET || 'false'}`);
    console.log(`   REDIS_HOST: ${process.env.REDIS_HOST || 'localhost'}`);
    console.log(`   REDIS_PORT: ${process.env.REDIS_PORT || '6379'}`);

    // Summary
    console.log("\n" + "=".repeat(60));
    console.log("🔍 DIAGNOSIS SUMMARY");
    console.log("=".repeat(60));

    const issues = [];
    const fixes = [];

    if (allVendors.length === 0) {
      issues.push("❌ No vendors in database");
      fixes.push("Create a vendor account");
    }

    if (onlineVendors.length === 0) {
      issues.push("❌ No online vendors");
      fixes.push("Vendor needs to:");
      fixes.push("  1. Login to vendor dashboard");
      fixes.push("  2. Toggle 'Go Online' button");
      fixes.push("  3. Allow location permissions");
    }

    try {
      const redisDrivers = await listActiveDriverSnapshots(1);
      if (redisDrivers.length === 0) {
        issues.push("❌ No drivers in Redis (location not tracked)");
        fixes.push("Vendor must send location updates after going online");
      }
    } catch (e) {
      issues.push("❌ Redis connection failed");
      fixes.push("Start Redis server: redis-server");
    }

    if (!io) {
      issues.push("❌ Socket.io not initialized");
      fixes.push("Restart the backend server");
    } else {
      const sockets = await io.fetchSockets();
      const vendorSockets = sockets.filter(s => s.rooms.has(`vendor:${s.handshake.auth?.vendorId || s.handshake.auth?.userId}`));

      if (vendorSockets.length === 0) {
        issues.push("❌ No vendor sockets connected");
        fixes.push("Vendor must keep dashboard open and connected");
      }
    }

    if (issues.length === 0) {
      console.log("\n✅ ALL SYSTEMS OPERATIONAL!");
      console.log("\n📌 If rides still not reaching vendor:");
      console.log("   1. Check browser console for errors");
      console.log("   2. Ensure vendor is within 3-7km of pickup location");
      console.log("   3. Check backend logs during ride creation");
      console.log("   4. Verify vendor has activeVehicleId set");
    } else {
      console.log("\n❌ ISSUES FOUND:");
      issues.forEach((issue) => console.log(`   ${issue}`));
      console.log("\n🔧 HOW TO FIX:");
      fixes.forEach((fix) => console.log(`   ${fix}`));
    }

    console.log("\n" + "=".repeat(60));
    console.log("✨ Debug complete!\n");

  } catch (error) {
    console.error("\n❌ Debug script error:", error);
  } finally {
    process.exit(0);
  }
};

debug();
