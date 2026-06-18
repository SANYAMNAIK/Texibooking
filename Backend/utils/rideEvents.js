const subscribers = new Map();

const getBucket = (userId) => {
  const key = String(userId || "");
  if (!subscribers.has(key)) {
    subscribers.set(key, new Set());
  }
  return subscribers.get(key);
};

export const subscribeRideEvents = (userId, response) => {
  const bucket = getBucket(userId);
  bucket.add(response);

  return () => {
    const activeBucket = subscribers.get(String(userId || ""));
    if (!activeBucket) return;
    activeBucket.delete(response);
    if (activeBucket.size === 0) {
      subscribers.delete(String(userId || ""));
    }
  };
};

export const publishRideEvent = (userId, payload) => {
  const bucket = subscribers.get(String(userId || ""));
  if (!bucket || bucket.size === 0) {
    return;
  }

  const message = `data: ${JSON.stringify(payload)}\n\n`;
  for (const response of bucket) {
    try {
      response.write(message);
    } catch {
      // Ignore disconnected streams.
    }
  }
};
