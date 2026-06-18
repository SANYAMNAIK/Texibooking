import User from "../module/registermodule.js";

const ACTIVE_RIDE_STATUSES = new Set(["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);
const OSM_NOMINATIM_URL = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=";
const OSRM_ROUTE_URL = "https://router.project-osrm.org/route/v1/driving/";

const VEHICLE_OPTIONS = [
  { id: "bike", name: "Bike", baseFare: 20, perKmFare: 6, minFare: 30, waitingPerMinute: 1.2, etaMinutes: 2 },
  { id: "auto", name: "Auto", baseFare: 30, perKmFare: 10, minFare: 60, waitingPerMinute: 1.6, etaMinutes: 4 },
  { id: "mini", name: "Mini", baseFare: 50, perKmFare: 12, minFare: 100, waitingPerMinute: 2, etaMinutes: 5 },
  { id: "sedan", name: "Sedan", baseFare: 85, perKmFare: 16, minFare: 150, waitingPerMinute: 2.5, etaMinutes: 7 },
];

const MAX_SESSION_MESSAGES = 120;
const MAX_SESSIONS_PER_USER = 40;
const DEFAULT_QUICK_REPLIES = ["Book a cab now", "Fare estimate help", "Show my live ride"];

const includesAny = (text, words) => words.some((word) => text.includes(word));

const makeId = (prefix) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

const trimText = (value, max = 280) => String(value || "").trim().slice(0, max);

const buildMessage = ({ role, text, quickReplies = [], estimate = null }) => ({
  id: makeId(role === "user" ? "u" : "b"),
  role,
  text: trimText(text, 1000),
  quickReplies: Array.isArray(quickReplies) ? quickReplies.slice(0, 6) : [],
  estimate: estimate || null,
  createdAt: new Date(),
});

const buildWelcomeMessage = () => buildMessage({
  role: "bot",
  text: "Hi, I am Sam Cab. I can help only with cab booking, fare guidance, ETA, payment, cancellation, and live ride support.",
  quickReplies: DEFAULT_QUICK_REPLIES,
});

const normalizeSession = (session) => ({
  id: session.id,
  title: session.title || "New chat",
  isPinned: !!session.isPinned,
  status: session.status || "active",
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  lastMessageAt: session.lastMessageAt,
  messageCount: Array.isArray(session.messages) ? session.messages.length : 0,
});

const sortSessions = (sessions = []) => [...sessions].sort((a, b) => {
  const pinDiff = Number(!!b.isPinned) - Number(!!a.isPinned);
  if (pinDiff !== 0) return pinDiff;
  return new Date(b.lastMessageAt || b.updatedAt || 0) - new Date(a.lastMessageAt || a.updatedAt || 0);
});

const toUiMessage = (msg) => ({
  id: msg?.id || makeId("m"),
  role: msg?.role === "user" ? "user" : "bot",
  text: String(msg?.text || ""),
  quickReplies: Array.isArray(msg?.quickReplies) ? msg.quickReplies : [],
  estimate: msg?.estimate || null,
  createdAt: msg?.createdAt || null,
});

const createSession = (title = "New chat") => {
  const now = new Date();
  return {
    id: makeId("chat"),
    title,
    isPinned: false,
    status: "active",
    context: { pendingIntent: "", pendingFrom: "" },
    messages: [buildWelcomeMessage()],
    createdAt: now,
    updatedAt: now,
    lastMessageAt: now,
  };
};

const pickSession = (userDoc, sessionId) => {
  const sessions = Array.isArray(userDoc.chatbotSessions) ? userDoc.chatbotSessions : [];
  if (sessionId) {
    return sessions.find((s) => s.id === sessionId) || null;
  }
  if (!sessions.length) return null;
  const sorted = sortSessions(sessions);
  return sorted[0] || null;
};

const updateSessionTimestamps = (session) => {
  const now = new Date();
  session.updatedAt = now;
  session.lastMessageAt = now;
};

const ensureSessionLimits = (userDoc) => {
  const sessions = Array.isArray(userDoc.chatbotSessions) ? userDoc.chatbotSessions : [];
  if (sessions.length <= MAX_SESSIONS_PER_USER) return;
  userDoc.chatbotSessions = sortSessions(sessions).slice(0, MAX_SESSIONS_PER_USER);
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const smartRoundFare = (amount) => {
  const roundTo = amount < 100 ? 5 : 10;
  return Math.max(roundTo, Math.round(amount / roundTo) * roundTo);
};

const getSurgeMultiplier = ({ durationMinutes, dateObj }) => {
  const hour = dateObj.getHours();
  const day = dateObj.getDay();
  const isPeakWindow = (hour >= 8 && hour <= 11) || (hour >= 17 && hour <= 22);
  const isWeekend = day === 0 || day === 6;

  let surge = 1;
  if (isPeakWindow) surge += 0.35;
  if (durationMinutes > 35) surge += 0.25;
  if (durationMinutes > 55) surge += 0.25;
  if (isWeekend && (hour >= 20 || hour < 1)) surge += 0.2;

  return clamp(Number(surge.toFixed(2)), 1, 2.2);
};

const getNightMultiplier = (dateObj) => {
  const hour = dateObj.getHours();
  const day = dateObj.getDay();
  const isNight = hour >= 22 || hour < 5;
  if (!isNight) return 1;
  return day === 0 || day === 6 ? 1.25 : 1.2;
};

const getWaitingCharge = (waitingMinutes, perMinuteCharge) => {
  const freeMinutes = 2;
  const chargeableMinutes = Math.max(0, waitingMinutes - freeMinutes);
  return Math.round(chargeableMinutes * perMinuteCharge);
};

const parseRouteFromText = (rawText = "") => {
  const text = String(rawText || "").trim();
  if (!text) return null;

  const patterns = [
    /(?:fare|estimate|book|ride)?\s*from\s+(.+?)\s+to\s+(.+)/i,
    /pickup\s*[:\-]\s*(.+?)\s*(?:drop|destination|to)\s*[:\-]\s*(.+)/i,
    /(.+?)\s+to\s+(.+)\s+(?:fare|estimate|price)/i,
  ];

  for (const regex of patterns) {
    const match = text.match(regex);
    if (match) {
      const from = String(match[1] || "").trim();
      const to = String(match[2] || "").trim();
      if (from.length >= 3 && to.length >= 3) {
        return { from, to };
      }
    }
  }

  return null;
};

const geocodeAddress = async (address) => {
  const response = await fetch(`${OSM_NOMINATIM_URL}${encodeURIComponent(address)}`);
  if (!response.ok) return null;
  const data = await response.json();
  if (!Array.isArray(data) || data.length === 0) return null;

  const top = data[0];
  const lat = Number(top?.lat);
  const lon = Number(top?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  return { lat, lon, label: top?.display_name || address };
};

const fetchRoadEstimate = async (fromPoint, toPoint) => {
  const url = `${OSRM_ROUTE_URL}${fromPoint.lon},${fromPoint.lat};${toPoint.lon},${toPoint.lat}?overview=false&alternatives=false&steps=false`;
  const response = await fetch(url);
  if (!response.ok) return null;
  const data = await response.json();
  const route = data?.routes?.[0];
  if (!route?.distance || !route?.duration) return null;

  return {
    distanceKm: route.distance / 1000,
    durationMinutes: Math.max(3, Math.round(route.duration / 60)),
    routeSource: "road",
  };
};

const buildFareEstimate = ({ from, to, distanceKm, durationMinutes }) => {
  const pricingNow = new Date();
  const surgeMultiplier = getSurgeMultiplier({ durationMinutes, dateObj: pricingNow });
  const nightMultiplier = getNightMultiplier(pricingNow);
  const waitingMinutes = Math.max(0, Math.round((durationMinutes - 14) / 6));

  const fareByVehicle = VEHICLE_OPTIONS.map((vehicle) => {
    const distanceFare = distanceKm * vehicle.perKmFare;
    const rawBaseAmount = vehicle.baseFare + distanceFare;
    const minFareApplied = Math.max(vehicle.minFare, rawBaseAmount);
    const surgedAmount = minFareApplied * surgeMultiplier;
    const nightAmount = surgedAmount * nightMultiplier;
    const waitingCharge = getWaitingCharge(waitingMinutes, vehicle.waitingPerMinute);
    const timeFare = Math.round(durationMinutes * vehicle.waitingPerMinute * 0.8);
    const subtotalBeforeTax = nightAmount + waitingCharge + timeFare;
    const taxes = Math.round(subtotalBeforeTax * 0.05);
    const fare = smartRoundFare(subtotalBeforeTax + taxes);

    return {
      id: vehicle.id,
      name: vehicle.name,
      etaMinutes: vehicle.etaMinutes,
      fare,
      breakup: {
        baseFare: vehicle.baseFare,
        distanceFare: Math.round(distanceFare),
        timeFare,
        waitingCharge,
        taxes,
        surgeMultiplier,
        nightMultiplier,
      },
    };
  }).sort((a, b) => a.fare - b.fare);

  return {
    from,
    to,
    distanceKm: Number(distanceKm.toFixed(1)),
    durationMinutes,
    surgeMultiplier,
    nightMultiplier,
    routeSource: "road",
    recommendedVehicle: fareByVehicle[0]?.name || "Bike",
    fareByVehicle,
  };
};

const parseSingleLocation = (rawText = "") => {
  const text = String(rawText || "").trim();
  if (!text) return "";

  const patterns = [
    /from\s+(.+)/i,
    /pickup\s*[:\-]\s*(.+)/i,
    /my pickup is\s+(.+)/i,
    /set pickup\s+(.+)/i,
  ];

  for (const regex of patterns) {
    const match = text.match(regex);
    if (match?.[1]) return String(match[1]).trim();
  }

  if (text.length >= 3 && !includesAny(text.toLowerCase(), ["book", "fare", "eta", "payment", "cancel", "status"])) {
    return text;
  }

  return "";
};

const pickLatestRide = (rides = []) => {
  const sorted = [...rides].sort((a, b) => new Date(b?.bookedAt || 0) - new Date(a?.bookedAt || 0));
  return sorted[0] || null;
};

const pickActiveRide = (rides = []) => {
  const active = rides.filter((ride) => ACTIVE_RIDE_STATUSES.has(String(ride?.status || "").toLowerCase()));
  return pickLatestRide(active);
};

const getSmartSuggestions = () => {
  const hour = new Date().getHours();
  if (hour >= 8 && hour <= 11) {
    return [
      "Morning peak is active. Try booking 10-15 minutes early for faster pickup.",
      "If fares look high, compare Bike and Auto before confirming.",
    ];
  }

  if (hour >= 17 && hour <= 22) {
    return [
      "Evening rush can increase ETA. Keep pickup pin exact for quicker match.",
      "For shorter city trips, Bike can reduce wait time.",
    ];
  }

  return [
    "Share clear pickup landmarks to avoid driver confusion.",
    "Use live map updates after booking to track driver arrival.",
  ];
};

const isOutOfScope = (text) => {
  const offTopicKeywords = [
    "movie", "music", "song", "joke", "cricket", "football", "stocks", "crypto", "recipe", "weather", "politics", "news", "admission", "college",
  ];
  const cabKeywords = [
    "cab", "ride", "book", "booking", "pickup", "drop", "fare", "eta", "driver", "cancel", "payment", "trip", "sos", "wallet", "vehicle",
  ];

  return includesAny(text, offTopicKeywords) && !includesAny(text, cabKeywords);
};

const formatActiveRide = (ride) => {
  if (!ride) return null;

  return {
    bookingId: ride.bookingId,
    status: ride.status,
    from: ride.fromAddress || "Pickup",
    to: ride.toAddress || "Drop",
    etaMinutes: Number(ride.etaMinutes || 0),
    fare: Number(ride.fare || 0),
    vehicleName: ride.vehicleName || "Cab",
    driverName: ride?.driver?.name || "",
  };
};

const resolveEstimateFlow = async ({ message, activeRide, session }) => {
  const route = parseRouteFromText(message);
  const lower = message.toLowerCase();

  if (route) {
    session.context.pendingIntent = "";
    session.context.pendingFrom = "";
    const fromPoint = await geocodeAddress(route.from);
    const toPoint = await geocodeAddress(route.to);

    if (!fromPoint || !toPoint) {
      return {
        reply: "I could not map one or both addresses. Please send a more complete pickup and drop location.",
        quickReplies: ["From Thaltej Ahmedabad to Airport Ahmedabad", "Fare tips", "Book a cab now"],
      };
    }

    const roadEstimate = await fetchRoadEstimate(fromPoint, toPoint);
    if (!roadEstimate) {
      return {
        reply: "Live route estimate is unavailable right now. Please try again in a few seconds.",
        quickReplies: ["Try fare estimate again", "Book a cab now", "Best vehicle suggestion"],
      };
    }

    const estimate = buildFareEstimate({
      from: fromPoint.label,
      to: toPoint.label,
      distanceKm: roadEstimate.distanceKm,
      durationMinutes: roadEstimate.durationMinutes,
    });

    return {
      reply: `Live estimate ready for ${route.from} to ${route.to}. Recommended: ${estimate.recommendedVehicle}.`,
      quickReplies: ["Book a cab now", "Best vehicle suggestion", "Payment options", "Cancellation help"],
      estimate,
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (session?.context?.pendingIntent === "awaiting_drop" && session?.context?.pendingFrom) {
    const dropText = parseSingleLocation(message) || message;
    const pendingFrom = session.context.pendingFrom;
    const fromPoint = await geocodeAddress(pendingFrom);
    const toPoint = await geocodeAddress(dropText);

    if (!fromPoint || !toPoint) {
      return {
        reply: "I could not map this drop location. Please share a more complete drop address.",
        quickReplies: ["Airport Ahmedabad", "SG Highway Ahmedabad", "Book a cab now"],
      };
    }

    const roadEstimate = await fetchRoadEstimate(fromPoint, toPoint);
    if (!roadEstimate) {
      return {
        reply: "Live route estimate is unavailable right now. Please try again in a few seconds.",
        quickReplies: ["Try fare estimate again", "Book a cab now"],
      };
    }

    const estimate = buildFareEstimate({
      from: fromPoint.label,
      to: toPoint.label,
      distanceKm: roadEstimate.distanceKm,
      durationMinutes: roadEstimate.durationMinutes,
    });

    session.context.pendingIntent = "";
    session.context.pendingFrom = "";

    return {
      reply: `Great, I calculated your fare from ${pendingFrom} to ${dropText}. Recommended: ${estimate.recommendedVehicle}.`,
      quickReplies: ["Book a cab now", "Payment options", "Cancellation help"],
      estimate,
      activeRide: formatActiveRide(activeRide),
    };
  }

  const fromOnly = parseSingleLocation(message);
  if (includesAny(lower, ["fare", "estimate", "eta", "price"]) || includesAny(lower, ["from", "pickup"])) {
    if (fromOnly) {
      session.context.pendingIntent = "awaiting_drop";
      session.context.pendingFrom = fromOnly;
      return {
        reply: `Pickup noted: ${fromOnly}. Please share your drop location so I can calculate live fare and ETA.`,
        quickReplies: ["Airport Ahmedabad", "Kalupur Railway Station", "SG Highway Ahmedabad"],
      };
    }

    return {
      reply: "I can calculate live fare and ETA. Send like: From SG Highway Ahmedabad to Airport Terminal 1 Ahmedabad. You can also send pickup first, then drop.",
      quickReplies: ["From Thaltej to Iskcon", "From Railway Station to Airport", "Book a cab now"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  return null;
};

const generateSamCabResponse = async ({ message, user, session }) => {
  const rides = Array.isArray(user?.rides) ? user.rides : [];
  const activeRide = pickActiveRide(rides);
  const latestRide = pickLatestRide(rides);
  const text = String(message || "").toLowerCase();
  const name = user?.firstName || "there";

  const estimateFlow = await resolveEstimateFlow({ message, activeRide, session });
  if (estimateFlow) return estimateFlow;

  if (isOutOfScope(text)) {
    return {
      reply: "I can only help with cab booking and ride support. Ask me about booking, fare, ETA, payment, cancellation, or live ride updates.",
      quickReplies: ["How to book a cab", "Show my live ride", "Fare tips", "Payment options"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["hi", "hello", "hey", "sam cab", "help"])) {
    return {
      reply: `Hi ${name}, I am Sam Cab. I can help you book rides, compare fare options, and guide cancellations and payments.`,
      quickReplies: ["Book a cab now", "Fare estimate help", "Show my live ride", "Cancellation help"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["book", "booking", "book cab", "book ride"])) {
    return {
      reply: "To book fast: 1) Enter pickup and drop in Home. 2) Tap Find rides. 3) Select vehicle. 4) Tap Find ride vehicle to confirm.",
      quickReplies: ["Fare estimate help", "Best vehicle suggestion", "Pickup tips", "Show my live ride"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["suggest", "best", "recommend", "vehicle", "which cab"])) {
    const suggestions = getSmartSuggestions();
    return {
      reply: `Smart suggestion: ${suggestions[0]} ${suggestions[1]}`,
      quickReplies: ["Fare estimate help", "How to reduce wait time", "Book a cab now"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["status", "where is driver", "driver", "live ride", "track"])) {
    if (activeRide) {
      const ride = formatActiveRide(activeRide);
      return {
        reply: `Your active ride ${ride.bookingId} is ${ride.status}. Route: ${ride.from} to ${ride.to}. ETA: ${ride.etaMinutes || "--"} min.${ride.driverName ? ` Driver: ${ride.driverName}.` : ""}`,
        quickReplies: ["Cancel my ride", "Payment options", "Safety help"],
        activeRide: ride,
      };
    }

    return {
      reply: "You do not have an active ride right now. Start a new booking from the Home search box.",
      quickReplies: ["Book a cab now", "Fare estimate help", "Pickup tips"],
      activeRide: null,
    };
  }

  if (includesAny(text, ["cancel", "cancellation"])) {
    const active = formatActiveRide(activeRide);
    if (active) {
      return {
        reply: `You can cancel booking ${active.bookingId} from the booking card in Home using Cancel ride. Check cancellation fee preview before confirming.`,
        quickReplies: ["Show my live ride", "Fare tips", "Book another trip"],
        activeRide: active,
      };
    }

    return {
      reply: "There is no active ride to cancel. If you are planning a new trip, I can guide booking steps.",
      quickReplies: ["Book a cab now", "How booking works", "Fare estimate help"],
      activeRide: null,
    };
  }

  if (includesAny(text, ["payment", "upi", "cash", "card", "wallet"])) {
    return {
      reply: "Sam Cab supports Cash, UPI, UPI App, and Card. Save methods in payment section and complete payment after ride completion when prompted.",
      quickReplies: ["How to pay after ride", "Book a cab now", "Fare estimate help"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["sos", "emergency", "safety", "unsafe"])) {
    return {
      reply: "For urgent safety issues, use SOS in the live ride panel. You can also use Share trip and Contact support directly from Home.",
      quickReplies: ["Show my live ride", "How to share trip", "Contact support"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  if (includesAny(text, ["last ride", "recent ride", "previous ride"])) {
    const recent = formatActiveRide(latestRide);
    if (!recent) {
      return {
        reply: "You do not have ride history yet. Book your first trip from Home.",
        quickReplies: ["Book a cab now", "Fare estimate help"],
        activeRide: null,
      };
    }

    return {
      reply: `Your latest ride was ${recent.bookingId} from ${recent.from} to ${recent.to} with status ${recent.status}.`,
      quickReplies: ["Book similar ride", "Fare estimate help", "Payment options"],
      activeRide: formatActiveRide(activeRide),
    };
  }

  return {
    reply: "I can help with cab booking only. Ask for booking steps, fare estimate, ETA, live ride status, cancellation, payment, or safety.",
    quickReplies: ["Book a cab now", "Show my live ride", "Fare estimate help", "Cancellation help"],
    activeRide: formatActiveRide(activeRide),
  };
};

export const createSamCabSession = async (req, res) => {
  try {
    const user = await User.findById(req.auth.sub).select("chatbotSessions");
    if (!user) return res.status(404).json({ message: "User not found" });

    const session = createSession("New chat");
    user.chatbotSessions = Array.isArray(user.chatbotSessions) ? user.chatbotSessions : [];
    user.chatbotSessions.unshift(session);
    ensureSessionLimits(user);
    await user.save();

    return res.status(201).json({
      session: {
        ...normalizeSession(session),
        messages: (session.messages || []).map(toUiMessage),
      },
    });
  } catch (error) {
    console.error("createSamCabSession error:", error);
    return res.status(500).json({ message: "Unable to create chat session" });
  }
};

export const listSamCabSessions = async (req, res) => {
  try {
    const user = await User.findById(req.auth.sub).select("chatbotSessions").lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const sessions = sortSessions(Array.isArray(user.chatbotSessions) ? user.chatbotSessions : [])
      .map((s) => ({
        ...normalizeSession(s),
        preview: (s.messages || []).slice(-1)[0]?.text || "",
      }));

    return res.status(200).json({ sessions });
  } catch (error) {
    console.error("listSamCabSessions error:", error);
    return res.status(500).json({ message: "Unable to load chat sessions" });
  }
};

export const getSamCabSession = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const user = await User.findById(req.auth.sub).select("chatbotSessions").lean();
    if (!user) return res.status(404).json({ message: "User not found" });

    const session = (user.chatbotSessions || []).find((s) => s.id === sessionId);
    if (!session) return res.status(404).json({ message: "Session not found" });

    return res.status(200).json({
      session: {
        ...normalizeSession(session),
        messages: (session.messages || []).map(toUiMessage),
      },
    });
  } catch (error) {
    console.error("getSamCabSession error:", error);
    return res.status(500).json({ message: "Unable to load chat session" });
  }
};

export const renameSamCabSession = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const title = trimText(req.body?.title || "", 60);
    if (!title) return res.status(400).json({ message: "Session title is required" });

    const user = await User.findById(req.auth.sub).select("chatbotSessions");
    if (!user) return res.status(404).json({ message: "User not found" });

    const session = (user.chatbotSessions || []).find((s) => s.id === sessionId);
    if (!session) return res.status(404).json({ message: "Session not found" });

    session.title = title;
    session.updatedAt = new Date();
    await user.save();

    return res.status(200).json({ session: normalizeSession(session) });
  } catch (error) {
    console.error("renameSamCabSession error:", error);
    return res.status(500).json({ message: "Unable to rename chat session" });
  }
};

export const pinSamCabSession = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const isPinned = Boolean(req.body?.isPinned);

    const user = await User.findById(req.auth.sub).select("chatbotSessions");
    if (!user) return res.status(404).json({ message: "User not found" });

    const session = (user.chatbotSessions || []).find((s) => s.id === sessionId);
    if (!session) return res.status(404).json({ message: "Session not found" });

    session.isPinned = isPinned;
    session.updatedAt = new Date();
    await user.save();

    return res.status(200).json({ session: normalizeSession(session) });
  } catch (error) {
    console.error("pinSamCabSession error:", error);
    return res.status(500).json({ message: "Unable to update pin status" });
  }
};

export const deleteSamCabSession = async (req, res) => {
  try {
    const { sessionId } = req.params;
    const user = await User.findById(req.auth.sub).select("chatbotSessions");
    if (!user) return res.status(404).json({ message: "User not found" });

    const sessions = Array.isArray(user.chatbotSessions) ? user.chatbotSessions : [];
    const next = sessions.filter((s) => s.id !== sessionId);
    if (next.length === sessions.length) return res.status(404).json({ message: "Session not found" });

    user.chatbotSessions = next;
    await user.save();

    return res.status(200).json({ message: "Chat session deleted" });
  } catch (error) {
    console.error("deleteSamCabSession error:", error);
    return res.status(500).json({ message: "Unable to delete chat session" });
  }
};

export const sendSamCabMessage = async (req, res) => {
  try {
    const message = String(req.body?.message || "").trim();
    const requestedSessionId = String(req.body?.sessionId || "").trim();
    if (!message) {
      return res.status(400).json({ message: "Message is required" });
    }

    const user = await User.findById(req.auth.sub).select("firstName rides chatbotSessions");
    if (!user) return res.status(404).json({ message: "User not found" });

    user.chatbotSessions = Array.isArray(user.chatbotSessions) ? user.chatbotSessions : [];
    let session = pickSession(user, requestedSessionId);
    if (!session) {
      session = createSession(message.slice(0, 36) || "New chat");
      user.chatbotSessions.unshift(session);
    }

    if ((!session.title || session.title === "New chat") && message) {
      session.title = message.slice(0, 36);
    }

    const userMessage = buildMessage({ role: "user", text: message });
    session.messages = Array.isArray(session.messages) ? session.messages : [];
    session.messages.push(userMessage);

    const response = await generateSamCabResponse({ message, user, session });

    const botMessage = buildMessage({
      role: "bot",
      text: response.reply,
      quickReplies: response.quickReplies,
      estimate: response.estimate || null,
    });
    session.messages.push(botMessage);

    if (session.messages.length > MAX_SESSION_MESSAGES) {
      session.messages = session.messages.slice(-MAX_SESSION_MESSAGES);
    }

    updateSessionTimestamps(session);
    ensureSessionLimits(user);
    await user.save();

    return res.status(200).json({
      botName: "Sam Cab",
      reply: response.reply,
      quickReplies: response.quickReplies || [],
      activeRide: response.activeRide || null,
      estimate: response.estimate || null,
      sessionId: session.id,
      session: {
        ...normalizeSession(session),
        messages: (session.messages || []).map(toUiMessage),
      },
    });
  } catch (error) {
    console.error("sendSamCabMessage error:", error);
    return res.status(500).json({ message: "Sam Cab is temporarily unavailable" });
  }
};
