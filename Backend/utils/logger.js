const levelOrder = { silent: 0, error: 1, info: 2 };
const configuredLevel = String(process.env.LOG_LEVEL || "info").toLowerCase();
const activeLevel = levelOrder[configuredLevel] !== undefined ? configuredLevel : "info";

const canLog = (level) => (levelOrder[activeLevel] || 0) >= (levelOrder[level] || 0);

export const logger = {
    info(payload) {
        if (!canLog("info")) return;
        console.log(`[INFO] ${new Date().toISOString()} ${serialize(payload)}`);
    },
    error(payload) {
        if (!canLog("error")) return;
        console.error(`[ERROR] ${new Date().toISOString()} ${serialize(payload)}`);
    },
};

function serialize(payload) {
    if (typeof payload === "string") return payload;
    try {
        return JSON.stringify(payload);
    } catch (_err) {
        return String(payload);
    }
}
