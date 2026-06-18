export function validateEnv() {
    const requiredKeys = [
        "MONGO_URI",
        "JWT_SECRET",
    ];

    const missing = requiredKeys.filter((key) => !process.env[key]);
    if (missing.length) {
        throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
    }

    const warnKeys = [
        { key: "GOOGLE_CLIENT_ID", feature: "Google OAuth" },
        { key: "GOOGLE_CLIENT_SECRET", feature: "Google OAuth" },
        { key: "SMTP_USER", feature: "Email notifications" },
        { key: "SMTP_PASS", feature: "Email notifications" },
        { key: "CLOUDINARY_CLOUD_NAME", feature: "Image uploads" },
        { key: "RAZORPAY_KEY_ID", feature: "Payments" },
    ];

    const missingOptional = warnKeys.filter((w) => !process.env[w.key]);
    if (missingOptional.length) {
        console.warn(
            `[env] Optional vars missing (features disabled): ${missingOptional.map((w) => `${w.key} (${w.feature})`).join(", ")}`
        );
    }
}
