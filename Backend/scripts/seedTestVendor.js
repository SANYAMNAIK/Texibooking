import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import vendor from '../module/vendormodule.js';
import vehicle from '../module/vehiclemodule.js';

const seedTestVendor = async () => {
    try {
        console.log("\n🚗 Creating Test Vendor & Vehicle...\n");

        await mongoose.connect(process.env.MONGO_URI, {
            dbName: process.env.MONGO_DB_NAME || "Texibooking",
        });
        console.log("✓ Connected to database");

        // Check if test vendor already exists
        const existingVendor = await vendor.findOne({ email: "testdriver@samcab.com" });

        let testVendor;
        if (existingVendor) {
            console.log("⚠ Test vendor already exists, updating...");
            testVendor = existingVendor;
            testVendor.status = "active";
            testVendor.kycStatus = "approved"; // Auto-approve for testing
            testVendor.isOnline = false;
            await testVendor.save();
        } else {
            const hashedPassword = await bcrypt.hash("driver123", 10);

            testVendor = await vendor.create({
                email: "testdriver@samcab.com",
                password: hashedPassword,
                mobile: "+919876543210",
                firstName: "Test",
                lastName: "Driver",
                status: "active",
                kycStatus: "approved", // Auto-approve for testing
                isOnline: false,
                rating: 4.8,
                ratingCount: 150,
                totalRides: 150,
            });
            console.log("✓ Test vendor created");
        }

        // Create test vehicle
        const existingVehicle = await vehicle.findOne({ vendorId: testVendor._id });

        if (existingVehicle) {
            console.log("⚠ Test vehicle already exists");
        } else {
            const testVehicle = await vehicle.create({
                vendorId: testVendor._id,
                vehicleType: "sedan",
                model: "Honda City",
                make: "Honda",
                year: 2022,
                color: "White",
                numberPlate: "MH12AB1234",
                seatingCapacity: 4,
                isActive: true,
            });

            testVendor.activeVehicleId = testVehicle._id;
            await testVendor.save();
            console.log("✓ Test vehicle created");
        }

        console.log("\n✅ Test vendor setup complete!");
        console.log("\n📋 Test Credentials:");
        console.log("   Email: testdriver@samcab.com");
        console.log("   Password: driver123");
        console.log("\n🎯 Next Steps:");
        console.log("   1. Login at http://localhost:5173/vendor");
        console.log("   2. Go to 'Requests' tab");
        console.log("   3. Click 'Go Online'");
        console.log("   4. Share your location");
        console.log("   5. Wait for ride requests!\n");

        await mongoose.connection.close();
        process.exit(0);
    } catch (error) {
        console.error("❌ Error seeding test vendor:", error);
        process.exit(1);
    }
};

seedTestVendor();
