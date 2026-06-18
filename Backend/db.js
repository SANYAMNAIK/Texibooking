import mongoose from 'mongoose'

const dbconnection = async () => {
    try {
        const mongoUri = process.env.MONGO_URI;
        const dbName = process.env.MONGO_DB_NAME || "Texibooking";

        if (!mongoUri) {
            throw new Error("MONGO_URI is not configured");
        }

        await mongoose.connect(mongoUri, {
            dbName,
            serverSelectionTimeoutMS: 10000,
            socketTimeoutMS: 45000,
            maxPoolSize: 10,
            minPoolSize: 2,
            retryWrites: true,
            retryReads: true,
        })

        mongoose.connection.on('error', (err) => {
            console.error('MongoDB connection error:', err);
        });

        mongoose.connection.on('disconnected', () => {
            console.warn('MongoDB disconnected');
        });

        mongoose.connection.on('reconnected', () => {
            console.log('MongoDB reconnected');
        });

        console.log("✓ Database Connected Successfully")
    } catch (error) {
        console.error("✗ Database Connection Failed:", error.message)
        throw error;
    }
}

export default dbconnection