import 'dotenv/config';
import mongoose from 'mongoose';
import { initRedis } from '../utils/redisPresence.js';

console.log("\n🔍 SAM CAB - System Setup Test\n");
console.log("=" .repeat(50));

// Test 1: Environment Variables
console.log("\n1. Checking Environment Variables...");
const requiredEnvVars = [
    'PORT',
    'MONGO_URI',
    'JWT_SECRET',
    'FRONTEND_URL',
    'CORS_ORIGINS'
];

const missingVars = requiredEnvVars.filter(v => !process.env[v]);
if (missingVars.length > 0) {
    console.log("   ❌ Missing required env vars:", missingVars.join(', '));
} else {
    console.log("   ✓ All required environment variables present");
}

// Test 2: Database Connection
console.log("\n2. Testing Database Connection...");
try {
    await mongoose.connect(process.env.MONGO_URI, {
        dbName: process.env.MONGO_DB_NAME || "Texibooking",
        serverSelectionTimeoutMS: 5000,
    });
    console.log("   ✓ MongoDB connected successfully");
    console.log("   - Database:", mongoose.connection.db.databaseName);
    await mongoose.connection.close();
} catch (error) {
    console.log("   ❌ MongoDB connection failed:", error.message);
}

// Test 3: Redis Connection
console.log("\n3. Testing Redis Connection...");
try {
    const redisClient = await initRedis();
    if (redisClient) {
        console.log("   ✓ Redis connected successfully");
        await redisClient.quit();
    } else {
        console.log("   ⚠ Redis not available (optional - will use fallback)");
    }
} catch (error) {
    console.log("   ⚠ Redis connection failed (optional):", error.message);
}

// Test 4: JWT Secret
console.log("\n4. Checking JWT Configuration...");
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    console.log("   ⚠ JWT_SECRET is weak. Use a strong secret (32+ chars)");
} else {
    console.log("   ✓ JWT_SECRET configured");
}

// Test 5: CORS Configuration
console.log("\n5. Checking CORS Configuration...");
const corsOrigins = process.env.CORS_ORIGINS.split(',');
console.log("   ✓ Allowed origins:", corsOrigins.join(', '));

console.log("\n" + "=".repeat(50));
console.log("\n✅ Setup test complete!\n");

process.exit(0);
