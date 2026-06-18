import express from 'express'
import http from 'http'
import 'dotenv/config';
import mongoose from 'mongoose';
import dbconnection from './db.js';
import userrouter from './router/userrouter.js'
import vendorrouter from './router/vendorrouter.js'
import contactrouter from './router/contactrouter.js'
import adminrouter from './router/adminrouter.js'
import cors from 'cors';
import compression from 'compression';
import { initSocket } from './utils/socket.js';
import { razorpayWebhook, startScheduledRideWorker } from './controller/registercontroller.js';
import { validateEnv } from './utils/validateEnv.js';
import { initRedis } from './utils/redisPresence.js';
import { requestLogger } from './middleware/requestLogger.js';
import { metrics } from './utils/metrics.js';

const app = express();
const server = http.createServer(app);

validateEnv();

const allowedOrigins = (process.env.CORS_ORIGINS || "http://localhost:5173,http://localhost:3000")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

const isAllowedDevOrigin = (origin = "") => {
    try {
        const parsed = new URL(origin);
        const host = String(parsed.hostname || "").toLowerCase();
        if (host === "localhost" || host === "127.0.0.1" || host === "::1") return true;

        const isPrivateIpv4 =
            /^10\./.test(host) ||
            /^192\.168\./.test(host) ||
            /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);

        return isPrivateIpv4;
    } catch {
        return false;
    }
};

const corsOptions = {
    origin(origin, callback) {
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin) || isAllowedDevOrigin(origin)) return callback(null, true);
        return callback(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    credentials: true,
};

// Razorpay webhook must read raw body to verify signature
app.post("/api/v1/payments/razorpay/webhook", express.raw({ type: "*/*" }), razorpayWebhook)

app.use(express.json({ limit: "5mb" }))
app.use(express.urlencoded({ extended: true, limit: "5mb" }))
app.use(cors(corsOptions))
app.use(compression())
app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-site");
    res.setHeader("X-XSS-Protection", "0");
    next();
});
app.use(requestLogger)

app.get("/health", (req, res) => {
    const dbReady = mongoose.connection.readyState === 1;
    res.status(200).json({ status: "ok", uptime: process.uptime(), dbReady });
});

app.get("/metrics", (req, res) => {
    res.status(200).json({
        status: "ok",
        dbReady: mongoose.connection.readyState === 1,
        uptime: process.uptime(),
        ...metrics.snapshot(),
    });
});





app.use("/api/v1/user",userrouter)
app.use("/api/v1/vendor",vendorrouter)
app.use("/api/v1/contact",contactrouter)
app.use("/api/v1/admin",adminrouter)

// Global error handler
app.use((err, req, res, next) => {
    console.error("Global error:", err);
    res.status(err.status || 500).json({
        message: err.message || "Internal server error",
        ...(process.env.NODE_ENV !== "production" && { stack: err.stack })
    });
});

// 404 handler
app.use((req, res) => {
    res.status(404).json({ message: "Route not found" });
});

initSocket(server);
startScheduledRideWorker();



const PORT = process.env.PORT || 3003;

const startServer = async () => {
    await dbconnection();
    await initRedis();
    server.listen(PORT,()=>{
        console.log("Server Connected on PORT",PORT)
    })
};

startServer().catch((error) => {
    console.error("Failed to start server", error);
    process.exit(1);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
    console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
    console.error('Uncaught Exception:', error);
    const msg = String(error?.message || error || "").toLowerCase();
    if (msg.includes("econnreset") || msg.includes("econnrefused") || msg.includes("redis")) {
        console.error('[redis] Connection error suppressed — server continues without Redis');
        return;
    }
    process.exit(1);
});

// Graceful shutdown
const gracefulShutdown = (signal) => {
    console.log(`${signal} received, shutting down gracefully`);
    server.close(() => {
        console.log('Server closed');
        mongoose.connection.close(false).then(() => {
            console.log('MongoDB connection closed');
            process.exit(0);
        });
    });
};

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

//http://localhost:3003/api/v1/user/register