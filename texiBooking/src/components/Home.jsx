import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import '../css/Home.css'
import { FaCoins } from "react-icons/fa"
import car from '../assets/car.png'
import safety from '../assets/safety.png'
import { FaArrowRight, FaBell, FaCarSide, FaClock, FaCrosshairs, FaEnvelope, FaExclamationTriangle, FaLifeRing, FaMapMarkerAlt, FaMotorcycle, FaPhone, FaSearch, FaShareAlt, FaShuttleVan, FaStar, FaTaxi, FaTimes, FaUser } from "react-icons/fa";
import axios from 'axios'
import { MapContainer, Polyline, TileLayer, useMap, useMapEvents, CircleMarker } from 'react-leaflet';
const SamCabBot = lazy(() => import('./user/SamCabBot'));

const featureCards = [
    {
        title: "Transparent fares before you book",
        text: "See a clear estimate for distance, base fare, and time before confirming a ride. No hidden surprises after checkout.",
    },
    {
        title: "Fast pickup with smart matching",
        text: "Drivers nearest to your route get priority so you get faster confirmations and better arrival times.",
    },
    {
        title: "Built for daily local travel",
        text: "From office runs to airport drops, book reliable city rides with trip history and easy support in one place.",
    },
];

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";
const GOOGLE_MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
const VEHICLE_OPTIONS = [
    {
        id: "bike",
        name: "Bike",
        subtitle: "Single person | 1 seat",
        icon: "bike",
        seats: 1,
        baseFare: 20,
        perKmFare: 6,
        minFare: 30,
        waitingPerMinute: 1.2,
        cancellationFee: 20,
        etaMinutes: 2,
    },
    {
        id: "auto",
        name: "Auto",
        subtitle: "Up to 3 people",
        icon: "auto",
        seats: 3,
        baseFare: 30,
        perKmFare: 10,
        minFare: 60,
        waitingPerMinute: 1.6,
        cancellationFee: 30,
        etaMinutes: 4,
    },
    {
        id: "mini",
        name: "Mini",
        subtitle: "Up to 4 people",
        icon: "mini",
        seats: 4,
        baseFare: 50,
        perKmFare: 12,
        minFare: 100,
        waitingPerMinute: 2,
        cancellationFee: 40,
        etaMinutes: 5,
    },
    {
        id: "sedan",
        name: "Sedan",
        subtitle: "Up to 6 people",
        icon: "sedan",
        seats: 6,
        baseFare: 85,
        perKmFare: 16,
        minFare: 150,
        waitingPerMinute: 2.5,
        cancellationFee: 60,
        etaMinutes: 7,
    },
];

const VEHICLE_ICON_MAP = {
    bike: FaMotorcycle,
    auto: FaTaxi,
    mini: FaCarSide,
    sedan: FaShuttleVan,
};

const ACTIVE_RIDE_STATUSES = new Set(["searching", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"]);

const normalizeRideStatus = (statusValue) => String(statusValue || "").trim().toLowerCase();

const isActiveRideStatus = (statusValue) => ACTIVE_RIDE_STATUSES.has(normalizeRideStatus(statusValue));

const toRadians = (value) => (value * Math.PI) / 180;

const getDistanceKm = (fromLat, fromLon, toLat, toLon) => {
    const earthRadiusKm = 6371;
    const dLat = toRadians(toLat - fromLat);
    const dLon = toRadians(toLon - fromLon);
    const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos(toRadians(fromLat)) * Math.cos(toRadians(toLat)) *
        Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusKm * c;
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const getNightMultiplier = (dateObj) => {
    const hour = dateObj.getHours();
    const day = dateObj.getDay();
    const isNight = hour >= 22 || hour < 5;
    if (!isNight) return 1;
    // Weekend nights are charged higher in real markets.
    return day === 0 || day === 6 ? 1.25 : 1.2;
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

const getWaitingCharge = (waitingMinutes, perMinuteCharge) => {
    const freeMinutes = 2;
    const chargeableMinutes = Math.max(0, waitingMinutes - freeMinutes);
    return Math.round(chargeableMinutes * perMinuteCharge);
};

const smartRoundFare = (amount) => {
    // Keep lower fares tight to nearest 5 and higher fares to nearest 10.
    const roundTo = amount < 100 ? 5 : 10;
    return Math.max(roundTo, Math.round(amount / roundTo) * roundTo);
};

const getStoredDisplayName = () => {
    if (typeof window === "undefined") return "Rider";

    try {
        const rawAuthUser = localStorage.getItem("authUser");
        if (rawAuthUser) {
            const parsed = JSON.parse(rawAuthUser);
            if (parsed?.name) return parsed.name;
        }
    } catch {
        // Ignore malformed cached auth data.
    }

    return localStorage.getItem("user") || "Rider";
};

const getCurrentPosition = (options) => new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, options);
});

const getPreciseCurrentPosition = async () => {
    if (!navigator.geolocation) {
        throw new Error("Geolocation is not available in this browser.");
    }

    try {
        // Try precise GPS first.
        return await getCurrentPosition({
            enableHighAccuracy: true,
            timeout: 15000,
            maximumAge: 0,
        });
    } catch (primaryError) {
        // Fallback to non-GPS location if precise mode times out.
        if (primaryError?.code === 3) {
            return getCurrentPosition({
                enableHighAccuracy: false,
                timeout: 10000,
                maximumAge: 300000,
            });
        }

        throw primaryError;
    }
};

const getApproxPositionFromNetwork = async () => {
    const response = await fetch("https://ipapi.co/json/");
    const data = await response.json();

    const lat = Number(data?.latitude ?? data?.lat);
    const lon = Number(data?.longitude ?? data?.lon);

    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        throw new Error("Network location is unavailable.");
    }

    return {
        coords: {
            latitude: lat,
            longitude: lon,
            accuracy: 5000,
        },
        source: "network",
    };
};

const MapViewportSync = ({ center, onCenterMove, onDragStateChange }) => {
    const map = useMap();

    useMapEvents({
        movestart: () => {
            onDragStateChange(true);
        },
        moveend: () => {
            const nextCenter = map.getCenter();
            onCenterMove(nextCenter.lat, nextCenter.lng);
            onDragStateChange(false);
        },
    });

    useEffect(() => {
        map.setView([center.lat, center.lon], map.getZoom(), { animate: true });
    }, [center.lat, center.lon, map]);

    return null;
};

const MapClickToCenter = ({ onCenterMove }) => {
    useMapEvents({
        click: (event) => {
            onCenterMove(event.latlng.lat, event.latlng.lng);
        },
    });

    return null;
};

const LiveRideMap = ({ ride, tripCoordsFallback, mapCenterFallback }) => {
    const driverPoint = ride?.currentPosition && Number.isFinite(ride.currentPosition.lat) && Number.isFinite(ride.currentPosition.lon)
        ? { lat: ride.currentPosition.lat, lon: ride.currentPosition.lon }
        : null;

    const routePoints = Array.isArray(ride?.route)
        ? ride.route
            .map((pt) => ({ lat: Number(pt.lat), lon: Number(pt.lon) }))
            .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lon))
        : [];

    const pickup = tripCoordsFallback?.from;
    const drop = tripCoordsFallback?.to;

    const fallbackLine = pickup && drop
        ? [pickup, drop]
        : [];

    const path = routePoints.length >= 2 ? routePoints : fallbackLine;

    const center = driverPoint || path[0] || mapCenterFallback || { lat: 23.0225, lon: 72.5714 };

    return (
        <div className="ride-live-map">
            <MapContainer
                center={[center.lat, center.lon]}
                zoom={13}
                scrollWheelZoom={false}
                zoomControl={false}
                dragging
            >
                <TileLayer
                    attribution='&copy; OpenStreetMap contributors'
                    url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                />

                {path.length >= 2 && (
                    <Polyline positions={path.map((pt) => [pt.lat, pt.lon])} pathOptions={{ color: '#1f4b99', weight: 5, opacity: 0.55 }} />
                )}

                {pickup && (
                    <CircleMarker center={[pickup.lat, pickup.lon]} radius={8} pathOptions={{ color: '#1a8c3a', fillColor: '#1a8c3a', fillOpacity: 0.8 }} />
                )}

                {drop && (
                    <CircleMarker center={[drop.lat, drop.lon]} radius={8} pathOptions={{ color: '#b12d2d', fillColor: '#b12d2d', fillOpacity: 0.8 }} />
                )}

                {driverPoint && (
                    <CircleMarker center={[driverPoint.lat, driverPoint.lon]} radius={10} pathOptions={{ color: '#ff9800', fillColor: '#ff9800', fillOpacity: 0.9 }} />
                )}
            </MapContainer>
        </div>
    );
};

const areRideSnapshotsEqual = (prevRide, nextRide) => {
    if (!prevRide && !nextRide) return true;
    if (!prevRide || !nextRide) return false;

    const prevPos = prevRide.currentPosition || {};
    const nextPos = nextRide.currentPosition || {};
    const prevDriver = prevRide.driver || {};
    const nextDriver = nextRide.driver || {};
    const prevLat = Number(prevPos.lat);
    const prevLon = Number(prevPos.lon);
    const nextLat = Number(nextPos.lat);
    const nextLon = Number(nextPos.lon);

    return (
        prevRide.bookingId === nextRide.bookingId &&
        prevRide.status === nextRide.status &&
        Number(prevRide.etaMinutes) === Number(nextRide.etaMinutes) &&
        prevRide.paymentStatus === nextRide.paymentStatus &&
        prevRide.pinVerifiedAt === nextRide.pinVerifiedAt &&
        (prevDriver.name || "") === (nextDriver.name || "") &&
        (prevDriver.vehicle || "") === (nextDriver.vehicle || "") &&
        (prevDriver.plate || "") === (nextDriver.plate || "") &&
        (prevDriver.vendorId || "") === (nextDriver.vendorId || "") &&
        Number.isFinite(prevLat) === Number.isFinite(nextLat) &&
        Number.isFinite(prevLon) === Number.isFinite(nextLon) &&
        (!Number.isFinite(prevLat) || Math.abs(prevLat - nextLat) < 0.000001) &&
        (!Number.isFinite(prevLon) || Math.abs(prevLon - nextLon) < 0.000001)
    );
};

const areReceiptsEqual = (prevReceipt, nextReceipt) => {
    if (!prevReceipt && !nextReceipt) return true;
    if (!prevReceipt || !nextReceipt) return false;

    return (
        prevReceipt.bookingId === nextReceipt.bookingId &&
        prevReceipt.status === nextReceipt.status &&
        Number(prevReceipt.etaMinutes) === Number(nextReceipt.etaMinutes) &&
        Number(prevReceipt.fare) === Number(nextReceipt.fare) &&
        prevReceipt.paymentStatus === nextReceipt.paymentStatus &&
        prevReceipt.paymentType === nextReceipt.paymentType &&
        prevReceipt.pinCode === nextReceipt.pinCode &&
        prevReceipt.dropPinCode === nextReceipt.dropPinCode &&
        prevReceipt.pinVerifiedAt === nextReceipt.pinVerifiedAt &&
        (prevReceipt.driver?.name || "") === (nextReceipt.driver?.name || "") &&
        (prevReceipt.driver?.vehicle || "") === (nextReceipt.driver?.vehicle || "") &&
        (prevReceipt.driver?.plate || "") === (nextReceipt.driver?.plate || "") &&
        (prevReceipt.completedAt || null) === (nextReceipt.completedAt || null) &&
        (prevReceipt.cancelledAt || null) === (nextReceipt.cancelledAt || null)
    );
};

const Home = () => {
    const [tripSearch, setTripSearch] = useState({
        from: "",
        to: "",
    });
    const [tripStatus, setTripStatus] = useState({ type: "", message: "" });
    const [tripEstimate, setTripEstimate] = useState(null);
    const [isOnline, setIsOnline] = useState(typeof navigator !== "undefined" ? navigator.onLine : true);
    const [bookingStep, setBookingStep] = useState(1);
    const [tripSuggestions, setTripSuggestions] = useState({
        from: [],
        to: [],
    });
    const [tripSuggestionLoading, setTripSuggestionLoading] = useState({
        from: false,
        to: false,
    });
    const [estimatingTrip, setEstimatingTrip] = useState(false);
    const [selectedVehicleId, setSelectedVehicleId] = useState("bike");
    const [isConfirmingRide, setIsConfirmingRide] = useState(false);
    const [bookingReceipt, setBookingReceipt] = useState(null);
    const [rideCancelStatus, setRideCancelStatus] = useState({ type: "", message: "" });
    const [isCancellingRide, setIsCancellingRide] = useState(false);
    const [isPlanOtherTripLoading, setIsPlanOtherTripLoading] = useState(false);
    const [cancelReason, setCancelReason] = useState("changed-plan");
    const [cancelPreview, setCancelPreview] = useState({ fee: 0, rule: "" });
    const [rideLive, setRideLive] = useState(null);
    const [rideLiveStatus, setRideLiveStatus] = useState({ type: "", message: "" });
    const [isRideLiveLoading, setIsRideLiveLoading] = useState(false);
    const [paymentType, setPaymentType] = useState("cash");
    const [paymentMethodId, setPaymentMethodId] = useState("");
    const [paymentMethods, setPaymentMethods] = useState([]);
    const [paymentForm, setPaymentForm] = useState({ type: "upi", label: "", last4: "", upiHandle: "", appName: "", brand: "" });
    const [paymentStatus, setPaymentStatus] = useState({ type: "", message: "" });
    const [isAddingPayment, setIsAddingPayment] = useState(false);
    const [isPayingRide, setIsPayingRide] = useState(false);
    const [notificationFeed, setNotificationFeed] = useState([]);
    const [supportStatus, setSupportStatus] = useState({ type: "", message: "" });
    const [isSupportSending, setIsSupportSending] = useState(false);
    const [showSafetyActions, setShowSafetyActions] = useState(false);
    const UPI_APP_OPTIONS = ["Google Pay", "PhonePe", "Paytm", "BHIM", "Amazon Pay"];
    const CANCEL_REASONS = [
        { id: "changed-plan", label: "Changed my plan" },
        { id: "long-wait", label: "Driver taking too long" },
        { id: "wrong-location", label: "Pickup location issue" },
        { id: "booked-by-mistake", label: "Booked by mistake" },
        { id: "other", label: "Other" },
    ];
    const getStatusLabel = (statusValue) => {
        const map = {
            searching: "Searching",
            driver_assigned: "Driver Assigned",
            arriving: "Arriving",
            ongoing: "Ongoing",
            completed: "Completed",
            cancelled: "Cancelled",
            confirmed: "Searching",
            en_route: "Arriving",
            no_driver: "No driver available",
        };
        return map[String(statusValue || "").toLowerCase()] || "Searching";
    };
    const getEtaConfidence = (ride) => {
        if (!isOnline) return "Low";
        if (!ride || !Number.isFinite(Number(ride.etaMinutes))) return "Low";
        if (ride.routeSource === "road" && ["arriving", "ongoing"].includes(ride.status)) return "High";
        if (ride.routeSource === "road") return "Medium";
        return "Low";
    };
    const getPaymentTypeLabel = (type) => {
        if (type === "upi_app") return "UPI APP";
        if (type === "upi") return "UPI";
        if (type === "card") return "CARD";
        if (type === "cash") return "CASH";
        return String(type || "").toUpperCase();
    };
    const buildReceiptFromRide = (ride) => ({
        bookingId: ride?.bookingId,
        vehicleName: ride?.vehicleName,
        fare: ride?.fare,
        etaMinutes: ride?.etaMinutes,
        pickupAt: ride?.pickupTiming === "schedule"
            ? "Scheduled pickup"
            : ride?.etaMinutes ? `Pickup in ${ride.etaMinutes} min` : "Pickup",
        rider: ride?.rideFor === "other" ? "Someone else" : "You",
        status: ride?.status || "searching",
        bookedAt: ride?.bookedAt || new Date().toISOString(),
        paymentStatus: ride?.paymentStatus || "pending",
        paymentType: ride?.paymentType || paymentType,
        receipt: ride?.receipt || null,
        vehicleId: ride?.vehicleId || "bike",
        fareBreakdown: ride?.fareBreakdown || null,
        routeSource: ride?.routeSource || "fallback",
        pinCode: ride?.pinCode || "",
        dropPinCode: ride?.dropPinCode || ride?.pinCode || "",
        pinVerifiedAt: ride?.pinVerifiedAt || null,
        driver: ride?.driver || null,
        completedAt: ride?.completedAt || null,
        cancelledAt: ride?.cancelledAt || null,
    });
    const syncBookingReceiptFromRide = (ride) => {
        if (!ride) return;

        setBookingReceipt((prev) => {
            const next = buildReceiptFromRide(ride);
            return areReceiptsEqual(prev, next) ? prev : next;
        });
    };
    const [activeTripField, setActiveTripField] = useState("");
    const fromFieldWrapRef = useRef(null);
    const toFieldWrapRef = useRef(null);
    const [tripCoords, setTripCoords] = useState({
        from: null,
        to: null,
    });
    const [pickupTiming, setPickupTiming] = useState("now");
    const [rideFor, setRideFor] = useState("me");
    const [showRideForModal, setShowRideForModal] = useState(false);
    const [showMapModal, setShowMapModal] = useState(false);
    const [mapField, setMapField] = useState("from");
    const [mapSearch, setMapSearch] = useState("");
    const [mapResults, setMapResults] = useState([]);
    const [mapLoading, setMapLoading] = useState(false);
    const [mapStatus, setMapStatus] = useState({ type: "", message: "" });
    const [mapPreview, setMapPreview] = useState({
        lat: 23.0225,
        lon: 72.5714,
        displayName: "Ahmedabad",
    });
    const [mapCenter, setMapCenter] = useState({
        lat: 23.0225,
        lon: 72.5714,
    });
    const [mapCenterAddress, setMapCenterAddress] = useState("Ahmedabad");
    const [mapCenterLoading, setMapCenterLoading] = useState(false);
    const [mapDragging, setMapDragging] = useState(false);
    const [contactForm, setContactForm] = useState({
        firstName: "",
        lastName: "",
        email: "",
        mobile: "",
        message: "",
    });
    const [isSending, setIsSending] = useState(false);
    const [formStatus, setFormStatus] = useState({ type: "", message: "" });
    const suggestionDebounceRef = useRef(null);
    const mapRef = useRef(null);
    const mapCenterDebounceRef = useRef(null);
    const previousRideRef = useRef(null);
    const rideEventsSourceRef = useRef(null);
    const bookingPersistTimerRef = useRef(null);
    const manualBookingFlowRef = useRef(false);

    const setRideStatusNotification = (statusValue) => {
        const normalized = normalizeRideStatus(statusValue);
        const pendingStatuses = ["searching", "driver_assigned", "confirmed", "en_route", "arriving"];
        const inProgressStatuses = ["ongoing"];

        let message = "Ride is still pending.";
        let kind = "ride";
        let loading = true;

        if (normalized === "completed") {
            message = "Ride completed.";
            kind = "payment";
            loading = false;
        } else if (normalized === "cancelled") {
            message = "Ride cancelled.";
            kind = "ride";
            loading = false;
        } else if (inProgressStatuses.includes(normalized)) {
            message = "Ride is in progress.";
            kind = "ride";
            loading = false;
        } else if (pendingStatuses.includes(normalized)) {
            message = "Ride is still pending.";
            kind = "ride";
            loading = true;
        } else {
            message = "Ride status updated.";
            kind = "ride";
            loading = false;
        }

        const item = {
            id: "ride-status",
            kind,
            title: "Ride status",
            message,
            loading,
            at: new Date().toISOString(),
        };

        setNotificationFeed([item]);
    };

    const pushNotification = () => {
        // Intentionally disabled: only a single ride pending/confirmed notification is shown.
    };

    const loadPaymentMethods = async () => {
        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            return;
        }

        try {
            const response = await axios.get(`${API_BASE_URL}/api/v1/user/payments`, {
                headers: { Authorization: `Bearer ${token}` },
            });
            setPaymentMethods(Array.isArray(response.data?.methods) ? response.data.methods : []);
        } catch {
            setPaymentStatus({ type: "error", message: "Could not load payment methods." });
        }
    };

    const loadLatestRide = async () => {
        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            return;
        }

        try {
            const response = await axios.get(`${API_BASE_URL}/api/v1/user/rides`, {
                headers: { Authorization: `Bearer ${token}` },
            });

            const rides = Array.isArray(response.data?.rides) ? response.data.rides : [];
            if (rides.length === 0) {
                return;
            }

            if (manualBookingFlowRef.current) {
                return;
            }
            let latestRelevantRide = null;

            try {
                const cachedReceipt = JSON.parse(localStorage.getItem("bookingReceipt") || "null");
                const cachedBookingId = String(cachedReceipt?.bookingId || "").trim();
                if (cachedBookingId) {
                    latestRelevantRide = rides.find((ride) => String(ride?.bookingId || "").trim() === cachedBookingId) || null;
                }
            } catch {
                // ignore malformed cache
            }

            if (!latestRelevantRide) {
                const latestActiveRide = rides.find((ride) => isActiveRideStatus(ride?.status));
                latestRelevantRide = latestActiveRide || null;
            }

            if (latestRelevantRide) {
                syncBookingReceiptFromRide(latestRelevantRide);
                setRideLive((prev) => (areRideSnapshotsEqual(prev, latestRelevantRide) ? prev : latestRelevantRide));
                if (latestRelevantRide.paymentType) {
                    setPaymentType(latestRelevantRide.paymentType);
                }
            }
        } catch {
            // Non-blocking
        }
    };

    const refreshRideDetail = useCallback(async () => {
        const bookingId = String(bookingReceipt?.bookingId || "").trim();
        if (!bookingId || !isOnline) {
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            return;
        }

        try {
            const response = await axios.get(`${API_BASE_URL}/api/v1/user/rides/${bookingId}`, {
                headers: { Authorization: `Bearer ${token}` },
            });

            const ride = response.data?.ride;
            setRideLive((prev) => (areRideSnapshotsEqual(prev, ride || null) ? prev : (ride || null)));

            if (ride) {
                syncBookingReceiptFromRide(ride);

                if (String(ride?.status || "").toLowerCase() === "completed") {
                    setRideLiveStatus({ type: "success", message: "Ride completed. Payment is now available." });
                }
            }
        } catch {
            // Non-blocking refresh; SSE and mount fetch already cover the main path.
        }
    }, [API_BASE_URL, bookingReceipt?.bookingId, isOnline]);

    const addPaymentMethodRequest = async () => {
        if (!isOnline) {
            setPaymentStatus({ type: "error", message: "You are offline. Cannot save payment method right now." });
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            setPaymentStatus({ type: "error", message: "Please login as user to add payment method." });
            return;
        }

        if (paymentForm.type === "upi" && !paymentForm.upiHandle.trim()) {
            setPaymentStatus({ type: "error", message: "Enter UPI handle." });
            return;
        }

        if (paymentForm.type === "upi_app" && !paymentForm.appName.trim()) {
            setPaymentStatus({ type: "error", message: "Select UPI app." });
            return;
        }

        if (paymentForm.type === "card" && !paymentForm.last4.trim()) {
            setPaymentStatus({ type: "error", message: "Enter card last 4 digits." });
            return;
        }

        try {
            setIsAddingPayment(true);
            setPaymentStatus({ type: "", message: "" });

            const payload = {
                type: paymentForm.type,
                label: paymentForm.label.trim(),
                last4: paymentForm.last4.trim(),
                upiHandle: paymentForm.upiHandle.trim(),
                appName: paymentForm.appName.trim(),
                brand: paymentForm.brand.trim(),
            };

            const response = await axios.post(`${API_BASE_URL}/api/v1/user/payments`, payload, {
                headers: { Authorization: `Bearer ${token}` },
            });

            const newMethod = response.data?.method;
            if (newMethod) {
                setPaymentMethods((prev) => [newMethod, ...(prev || [])]);
                setPaymentMethodId(newMethod.id);
                setPaymentType(newMethod.type);
            }

            setPaymentStatus({ type: "success", message: "Payment method added." });
        } catch (error) {
            setPaymentStatus({
                type: "error",
                message: error.response?.data?.message || "Could not add payment method.",
            });
        } finally {
            setIsAddingPayment(false);
        }
    };


    const payRideRequest = async () => {
        if (!isOnline) {
            setPaymentStatus({ type: "error", message: "You are offline. Payment update needs internet." });
            return;
        }

        if (!bookingReceipt?.bookingId) {
            setPaymentStatus({ type: "error", message: "No ride to pay for." });
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            setPaymentStatus({ type: "error", message: "Please login as user to pay." });
            return;
        }

        try {
            setIsPayingRide(true);
            setPaymentStatus({ type: "", message: "" });

            const response = await axios.post(
                `${API_BASE_URL}/api/v1/user/rides/${bookingReceipt.bookingId}/pay`,
                {
                    paymentType,
                    paymentMethodId: paymentMethodId || null,
                },
                {
                    headers: { Authorization: `Bearer ${token}` },
                }
            );

            const ride = response.data?.ride;
            if (ride) {
                setBookingReceipt(buildReceiptFromRide(ride));
                setRideLive((prev) => prev ? { ...prev, ...ride } : ride);
            }

            setPaymentStatus({ type: "success", message: "Payment recorded." });
            pushNotification({
                kind: "payment",
                title: "Payment successful",
                message: `Ride ${bookingReceipt.bookingId} marked as paid.`,
            });
        } catch (error) {
            setPaymentStatus({
                type: "error",
                message: error.response?.data?.message || "Could not record payment.",
            });
        } finally {
            setIsPayingRide(false);
        }
    };

    useEffect(() => {
        const onDocumentMouseDown = (event) => {
            const inFrom = fromFieldWrapRef.current?.contains(event.target);
            const inTo = toFieldWrapRef.current?.contains(event.target);

            if (!inFrom && !inTo) {
                setActiveTripField("");
            }
        };

        document.addEventListener("mousedown", onDocumentMouseDown);
        return () => document.removeEventListener("mousedown", onDocumentMouseDown);
    }, []);

    useEffect(() => {
        const markOnline = () => setIsOnline(true);
        const markOffline = () => setIsOnline(false);

        window.addEventListener("online", markOnline);
        window.addEventListener("offline", markOffline);

        return () => {
            window.removeEventListener("online", markOnline);
            window.removeEventListener("offline", markOffline);
        };
    }, []);

    useEffect(() => {
        // Restore cached booking (persistence backup) and clean timers on unmount.
        const cached = localStorage.getItem("bookingReceipt");
        if (cached) {
            try {
                const parsed = JSON.parse(cached);
                if (isActiveRideStatus(parsed?.status)) {
                    setBookingReceipt(parsed);
                } else {
                    localStorage.removeItem("bookingReceipt");
                }
            } catch {
                // ignore bad cache
            }
        }

        const repeatRideDraft = localStorage.getItem("repeatRideDraft");
        if (repeatRideDraft) {
            try {
                const draft = JSON.parse(repeatRideDraft);
                setTripSearch({
                    from: draft?.from || "",
                    to: draft?.to || "",
                });
                setTripCoords({
                    from: Number.isFinite(Number(draft?.fromLat)) && Number.isFinite(Number(draft?.fromLon))
                        ? { lat: Number(draft.fromLat), lon: Number(draft.fromLon) }
                        : null,
                    to: Number.isFinite(Number(draft?.toLat)) && Number.isFinite(Number(draft?.toLon))
                        ? { lat: Number(draft.toLat), lon: Number(draft.toLon) }
                        : null,
                });
                setTripStatus({ type: "success", message: "Repeat ride loaded. Click Find rides." });
            } catch {
                // ignore malformed repeat draft
            } finally {
                localStorage.removeItem("repeatRideDraft");
            }
        }

        return () => {
            if (suggestionDebounceRef.current) {
                clearTimeout(suggestionDebounceRef.current);
            }

            if (mapCenterDebounceRef.current) {
                clearTimeout(mapCenterDebounceRef.current);
            }

            if (bookingPersistTimerRef.current) {
                clearTimeout(bookingPersistTimerRef.current);
                bookingPersistTimerRef.current = null;
            }
        };
    }, []);

    useEffect(() => {
        loadPaymentMethods();
        loadLatestRide();
    }, []);

    useEffect(() => {
        if (bookingPersistTimerRef.current) {
            clearTimeout(bookingPersistTimerRef.current);
            bookingPersistTimerRef.current = null;
        }

        bookingPersistTimerRef.current = setTimeout(() => {
            if (bookingReceipt) {
                localStorage.setItem("bookingReceipt", JSON.stringify(bookingReceipt));
            } else {
                localStorage.removeItem("bookingReceipt");
            }
        }, 400);

        return () => {
            if (bookingPersistTimerRef.current) {
                clearTimeout(bookingPersistTimerRef.current);
                bookingPersistTimerRef.current = null;
            }
        };
    }, [bookingReceipt]);

    // No cancellation timer needed; user can cancel anytime.

    useEffect(() => {
        if (!bookingReceipt?.bookingId) {
            setRideLive(null);
            previousRideRef.current = null;

            if (rideEventsSourceRef.current) {
                rideEventsSourceRef.current.close();
                rideEventsSourceRef.current = null;
            }

            return undefined;
        }

        if (!isOnline) {
            setRideLiveStatus({ type: "error", message: "Offline mode: showing last known ride details." });
            return undefined;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");
        if (!token || role !== "user") {
            return undefined;
        }

        const fetchLive = async () => {
            try {
                setIsRideLiveLoading(true);
                await refreshRideDetail();
                setRideLiveStatus({ type: "", message: "" });
            } catch {
                setRideLiveStatus({ type: "error", message: "Could not load live ride status." });
            } finally {
                setIsRideLiveLoading(false);
            }
        };

        fetchLive();

        return () => {
            // Stream cleanup handled in dedicated SSE effect below.
        };
    }, [API_BASE_URL, bookingReceipt?.bookingId, isOnline, refreshRideDetail]);

    useEffect(() => {
        if (!bookingReceipt?.bookingId || !isOnline) {
            return undefined;
        }

        if (String(bookingReceipt?.paymentStatus || "").toLowerCase() === "paid" || String(bookingReceipt?.status || "").toLowerCase() === "cancelled") {
            return undefined;
        }

        const interval = setInterval(() => {
            refreshRideDetail();
        }, 5000);

        return () => clearInterval(interval);
    }, [bookingReceipt?.bookingId, bookingReceipt?.paymentStatus, bookingReceipt?.status, isOnline, refreshRideDetail]);

    useEffect(() => {
        if (!bookingReceipt?.bookingId || !isOnline) {
            if (rideEventsSourceRef.current) {
                rideEventsSourceRef.current.close();
                rideEventsSourceRef.current = null;
            }
            return undefined;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            return undefined;
        }

        if (rideEventsSourceRef.current) {
            rideEventsSourceRef.current.close();
        }

        const streamUrl = `${API_BASE_URL}/api/v1/user/ride-events/stream?token=${encodeURIComponent(token)}`;
        const source = new EventSource(streamUrl);
        rideEventsSourceRef.current = source;

        source.onmessage = (event) => {
            try {
                const payload = JSON.parse(event.data || "{}");

                if (["connected", "heartbeat"].includes(payload?.type)) {
                    return;
                }

                if (payload?.bookingId && payload.bookingId !== bookingReceipt.bookingId) {
                    return;
                }

                if (payload?.ride) {
                    setRideLive((prev) => (areRideSnapshotsEqual(prev, payload.ride) ? prev : payload.ride));
                    syncBookingReceiptFromRide(payload.ride);
                    setRideLiveStatus({ type: "success", message: "Live updates connected" });
                }
            } catch {
                // Ignore malformed stream payloads.
            }
        };

        source.onerror = () => {
            setRideLiveStatus({ type: "error", message: "Live stream interrupted. Reconnecting automatically..." });
        };

        return () => {
            source.close();
            if (rideEventsSourceRef.current === source) {
                rideEventsSourceRef.current = null;
            }
        };
    }, [API_BASE_URL, bookingReceipt?.bookingId, isOnline]);

    useEffect(() => {
        const run = async () => {
            if (!bookingReceipt?.bookingId || !isOnline) {
                setCancelPreview({ fee: 0, rule: "Cancellation fee unavailable in offline mode" });
                return;
            }

            const token = localStorage.getItem("token");
            const role = localStorage.getItem("role");

            if (!token || role !== "user") {
                return;
            }

            try {
                const response = await axios.get(`${API_BASE_URL}/api/v1/user/rides/${bookingReceipt.bookingId}/cancel-preview`, {
                    headers: { Authorization: `Bearer ${token}` },
                });

                setCancelPreview({
                    fee: Number(response.data?.cancellationFee || 0),
                    rule: String(response.data?.rule || ""),
                });
            } catch {
                setCancelPreview({ fee: 0, rule: "Could not fetch cancellation fee preview" });
            }
        };

        run();
    }, [API_BASE_URL, bookingReceipt?.bookingId, isOnline]);

    useEffect(() => {
        if (!rideLive?.bookingId) {
            return;
        }

        const previous = previousRideRef.current;
        if (previous && previous.bookingId === rideLive.bookingId && previous.status !== rideLive.status) {
            setRideStatusNotification(rideLive.status);
        }

        previousRideRef.current = {
            bookingId: rideLive.bookingId,
            status: rideLive.status,
            paymentStatus: rideLive.paymentStatus,
            etaMinutes: rideLive.etaMinutes,
        };
    }, [rideLive]);

    useEffect(() => {
        if (!bookingReceipt?.bookingId) {
            setNotificationFeed([]);
            return;
        }

        setRideStatusNotification(bookingReceipt.status);
    }, [bookingReceipt?.bookingId, bookingReceipt?.status]);

    useEffect(() => {
        setShowSafetyActions(false);
    }, [bookingReceipt?.bookingId]);

    const getStoredUser = () => {
        try {
            const cached = localStorage.getItem("user") || localStorage.getItem("authUser");
            return cached ? JSON.parse(cached) : null;
        } catch {
            return null;
        }
    };

    const shareTrip = async () => {
        if (!bookingReceipt?.bookingId) {
            setSupportStatus({ type: "error", message: "No active trip to share." });
            return;
        }

        const shareText = [
            "SamCab live trip",
            `Booking: ${bookingReceipt.bookingId}`,
            `From: ${tripSearch.from || "Pickup"}`,
            `To: ${tripSearch.to || "Dropoff"}`,
            `Status: ${bookingReceipt.status || "confirmed"}`,
        ].join("\n");

        try {
            if (navigator.share) {
                await navigator.share({ title: "My SamCab Trip", text: shareText });
            } else if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(shareText);
            } else {
                throw new Error("Share not supported");
            }

            setSupportStatus({ type: "success", message: "Trip details shared successfully." });
            pushNotification({ kind: "safety", title: "Share trip", message: "Trip details were shared." });
        } catch {
            setSupportStatus({ type: "error", message: "Could not share trip details." });
        }
    };

    const triggerSOS = () => {
        setSupportStatus({ type: "success", message: "Opening emergency call to 112." });
        pushNotification({ kind: "safety", title: "SOS activated", message: "Emergency dialer opened (112)." });
        window.location.href = "tel:112";
    };

    const contactRideSupport = async () => {
        if (!bookingReceipt?.bookingId) {
            setSupportStatus({ type: "error", message: "Book a ride first to contact trip support." });
            return;
        }

        const storedUser = getStoredUser();
        const firstName = String(storedUser?.firstName || contactForm.firstName || "Rider").trim();
        const lastName = String(storedUser?.lastName || contactForm.lastName || "").trim();
        const email = String(storedUser?.email || contactForm.email || "").trim().toLowerCase();
        const mobile = String(storedUser?.mobile || contactForm.mobile || "").trim();

        if (!email || !mobile) {
            setSupportStatus({ type: "error", message: "Add email and mobile in contact form, then retry." });
            document.querySelector('.contact')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            return;
        }

        const message = [
            `Urgent ride support requested for ${bookingReceipt.bookingId}`,
            `Ride status: ${bookingReceipt.status || "confirmed"}`,
            `From: ${tripSearch.from || "Pickup"}`,
            `To: ${tripSearch.to || "Dropoff"}`,
            `Payment: ${getPaymentTypeLabel(bookingReceipt.paymentType || paymentType)} / ${bookingReceipt.paymentStatus || "pending"}`,
        ].join("\n");

        try {
            setIsSupportSending(true);
            setSupportStatus({ type: "", message: "" });

            const response = await axios.post(`${API_BASE_URL}/api/v1/contact/send-email`, {
                firstName,
                lastName: lastName || "User",
                email,
                mobile,
                message,
            }, {
                headers: { "Content-Type": "application/json" },
            });

            setSupportStatus({ type: "success", message: response.data?.message || "Support team notified." });
            pushNotification({ kind: "safety", title: "Support contacted", message: "Trip support request submitted." });
        } catch (error) {
            setSupportStatus({
                type: "error",
                message: error.response?.data?.message || "Could not contact support.",
            });
        } finally {
            setIsSupportSending(false);
        }
    };

    const onChangeContact = (event) => {
        const { name, value } = event.target;
        setContactForm((prev) => ({ ...prev, [name]: value }));
    };

    const onChangeTripSearch = (event) => {
        const { name, value } = event.target;
        manualBookingFlowRef.current = true;
        setTripSearch((prev) => ({ ...prev, [name]: value }));
        setTripCoords((prev) => ({ ...prev, [name]: null }));
        setTripSuggestions((prev) => ({ ...prev, [name]: [] }));
        setTripEstimate(null);
        setBookingReceipt(null);
        setBookingStep(1);
        if (tripStatus.message) {
            setTripStatus({ type: "", message: "" });
        }

        if (suggestionDebounceRef.current) {
            clearTimeout(suggestionDebounceRef.current);
        }

        const query = value.trim();
        if (query.length < 3) {
            setTripSuggestionLoading((prev) => ({ ...prev, [name]: false }));
            return;
        }

        suggestionDebounceRef.current = setTimeout(() => {
            fetchTripSuggestions(name, query);
        }, 260);
    };

    const fetchOsmSuggestions = async (queryText) => {
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q=${encodeURIComponent(queryText)}`);
        const data = await response.json();

        if (!Array.isArray(data)) {
            return [];
        }

        return data
            .map((item) => ({
                id: `osm-${item.place_id}`,
                label: item.display_name,
                detail: item.display_name,
                lat: Number(item.lat),
                lon: Number(item.lon),
                source: "osm",
            }))
            .filter((item) => item.label && Number.isFinite(item.lat) && Number.isFinite(item.lon));
    };

    const fetchGoogleSuggestions = async (queryText) => {
        const response = await fetch("https://places.googleapis.com/v1/places:autocomplete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
                "X-Goog-FieldMask": "suggestions.placePrediction.place,suggestions.placePrediction.text,suggestions.placePrediction.structuredFormat",
            },
            body: JSON.stringify({
                input: queryText,
                languageCode: "en",
                regionCode: "IN",
            }),
        });

        if (!response.ok) {
            throw new Error("Google suggestions unavailable");
        }

        const data = await response.json();
        const suggestions = Array.isArray(data?.suggestions) ? data.suggestions : [];

        return suggestions
            .map((item, index) => {
                const prediction = item?.placePrediction;
                const primary = prediction?.structuredFormat?.mainText?.text;
                const secondary = prediction?.structuredFormat?.secondaryText?.text;
                const fullText = prediction?.text?.text;

                return {
                    id: prediction?.place || `google-${index}`,
                    place: prediction?.place,
                    label: fullText || primary || "",
                    detail: [primary, secondary].filter(Boolean).join(", ") || fullText || "",
                    source: "google",
                };
            })
            .filter((item) => item.label);
    };

    const fetchTripSuggestions = async (fieldName, queryText) => {
        try {
            setTripSuggestionLoading((prev) => ({ ...prev, [fieldName]: true }));

            let suggestions = [];

            if (GOOGLE_MAPS_API_KEY) {
                try {
                    suggestions = await fetchGoogleSuggestions(queryText);
                } catch {
                    suggestions = await fetchOsmSuggestions(queryText);
                }
            } else {
                suggestions = await fetchOsmSuggestions(queryText);
            }

            setTripSuggestions((prev) => ({ ...prev, [fieldName]: suggestions }));
        } catch {
            setTripSuggestions((prev) => ({ ...prev, [fieldName]: [] }));
        } finally {
            setTripSuggestionLoading((prev) => ({ ...prev, [fieldName]: false }));
        }
    };

    const resolveGoogleSuggestionLocation = async (placePath) => {
        const response = await fetch(`https://places.googleapis.com/v1/${placePath}`, {
            headers: {
                "X-Goog-Api-Key": GOOGLE_MAPS_API_KEY,
                "X-Goog-FieldMask": "formattedAddress,location",
            },
        });

        if (!response.ok) {
            throw new Error("Google place details unavailable");
        }

        const data = await response.json();
        const lat = Number(data?.location?.latitude);
        const lon = Number(data?.location?.longitude);

        return {
            label: data?.formattedAddress || "",
            lat,
            lon,
        };
    };

    const onSelectTripSuggestion = async (fieldName, suggestion) => {
        try {
            manualBookingFlowRef.current = true;
            let selectedLabel = suggestion.label;
            let selectedLat = suggestion.lat;
            let selectedLon = suggestion.lon;

            if (suggestion.source === "google" && suggestion.place && GOOGLE_MAPS_API_KEY) {
                const placeDetails = await resolveGoogleSuggestionLocation(suggestion.place);
                selectedLabel = placeDetails.label || selectedLabel;
                selectedLat = placeDetails.lat;
                selectedLon = placeDetails.lon;
            }

            setTripSearch((prev) => ({ ...prev, [fieldName]: selectedLabel }));
            setTripCoords((prev) => ({
                ...prev,
                [fieldName]: Number.isFinite(selectedLat) && Number.isFinite(selectedLon)
                    ? { lat: selectedLat, lon: selectedLon }
                    : null,
            }));
            setTripSuggestions((prev) => ({ ...prev, [fieldName]: [] }));
            setTripEstimate(null);
            setBookingReceipt(null);
            setActiveTripField("");
        } catch {
            setTripStatus({ type: "error", message: "Could not select this address. Try another suggestion." });
        }
    };

    const renderTripSuggestions = (fieldName) => {
        const suggestions = tripSuggestions[fieldName] || [];
        const isLoading = tripSuggestionLoading[fieldName];
        const hasTyped = (tripSearch[fieldName] || "").trim().length >= 3;

        if (!isLoading && suggestions.length === 0 && !hasTyped) {
            return null;
        }

        return (
            <div className="trip-suggestions-panel">
                <p className="trip-suggestions-head">Address suggestions</p>
                {isLoading && <p className="trip-suggestions-loading">Searching locations...</p>}
                {!isLoading && suggestions.length === 0 && hasTyped && (
                    <p className="trip-suggestions-empty">No suggestions found. Continue typing or use map.</p>
                )}
                {!isLoading && suggestions.length > 0 && (
                    <ul className="trip-suggestions-list">
                        {suggestions.map((suggestion) => (
                            <li key={suggestion.id}>
                                <button type="button" onMouseDown={() => onSelectTripSuggestion(fieldName, suggestion)}>
                                    <span>{suggestion.label}</span>
                                    <small>{suggestion.detail}</small>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        );
    };

    const fetchMapResults = async (queryText) => {
        const query = queryText.trim();

        if (query.length < 3) {
            setMapStatus({ type: "error", message: "Type at least 3 letters to search on map." });
            setMapResults([]);
            return;
        }

        try {
            setMapLoading(true);
            setMapStatus({ type: "", message: "" });

            const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(query)}`);
            const data = await response.json();

            const parsed = Array.isArray(data)
                ? data.map((item) => ({
                    id: item.place_id,
                    lat: Number(item.lat),
                    lon: Number(item.lon),
                    displayName: item.display_name,
                })).filter((item) => Number.isFinite(item.lat) && Number.isFinite(item.lon) && item.displayName)
                : [];

            setMapResults(parsed);

            if (parsed.length > 0) {
                const topResult = parsed[0];
                setMapPreview(topResult);
                setMapCenter({ lat: topResult.lat, lon: topResult.lon });
                setMapCenterAddress(topResult.displayName);
            } else {
                setMapStatus({ type: "error", message: "No locations found. Try a different address." });
            }
        } catch {
            setMapStatus({ type: "error", message: "Map search failed. Check internet and try again." });
            setMapResults([]);
        } finally {
            setMapLoading(false);
        }
    };

    const openMapPicker = (fieldName) => {
        const initialPoint = tripCoords[fieldName]
            ? {
                lat: tripCoords[fieldName].lat,
                lon: tripCoords[fieldName].lon,
                displayName: tripSearch[fieldName] || "",
            }
            : mapPreview;

        setMapField(fieldName);
        setMapSearch(tripSearch[fieldName] || "");
        setMapResults([]);
        setMapStatus({ type: "", message: "" });
        setMapCenter({ lat: initialPoint.lat, lon: initialPoint.lon });
        setMapCenterAddress(initialPoint.displayName || tripSearch[fieldName] || "Locating address...");
        setShowMapModal(true);
    };

    const quickUseCurrentLocation = (fieldName) => {
        setMapField(fieldName);
        requestCurrentLocation(fieldName);
    };

    const pickMapLocation = (location, targetField = mapField) => {
        manualBookingFlowRef.current = true;
        setTripSearch((prev) => ({ ...prev, [targetField]: location.displayName }));
        setTripCoords((prev) => ({
            ...prev,
            [targetField]: {
                lat: location.lat,
                lon: location.lon,
            },
        }));
        setTripEstimate(null);
        setBookingReceipt(null);
        setMapPreview(location);
        setMapCenter({ lat: location.lat, lon: location.lon });
        setMapCenterAddress(location.displayName);
        setShowMapModal(false);
    };

    const reverseGeocodePoint = async (lat, lon) => {
        const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lon}`);
        const data = await response.json();
        return data?.display_name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    };

    const updateMapCenterAddress = (lat, lon) => {
        if (mapCenterDebounceRef.current) {
            clearTimeout(mapCenterDebounceRef.current);
        }

        setMapCenterLoading(true);
        mapCenterDebounceRef.current = setTimeout(async () => {
            try {
                const displayName = await reverseGeocodePoint(lat, lon);
                setMapCenterAddress(displayName);
                setMapPreview({ lat, lon, displayName });
            } catch {
                setMapCenterAddress(`${lat.toFixed(5)}, ${lon.toFixed(5)}`);
            } finally {
                setMapCenterLoading(false);
            }
        }, 320);
    };

    const onMapCenterMove = (lat, lon) => {
        setMapCenter({ lat, lon });
        updateMapCenterAddress(lat, lon);
    };

    const confirmMapCenterSelection = () => {
        pickMapLocation({
            id: `map-center-${Date.now()}`,
            lat: mapCenter.lat,
            lon: mapCenter.lon,
            displayName: mapCenterAddress || `${mapCenter.lat.toFixed(5)}, ${mapCenter.lon.toFixed(5)}`,
        });
    };

    const setMapToCurrentLocation = async () => {
        setMapLoading(true);
        setMapStatus({ type: "", message: "" });

        try {
            let position = null;

            try {
                position = await getPreciseCurrentPosition();
            } catch {
                position = await getApproxPositionFromNetwork();
            }

            const lat = Number(position.coords.latitude);
            const lon = Number(position.coords.longitude);
            const displayName = await reverseGeocodePoint(lat, lon);

            setMapCenter({ lat, lon });
            setMapCenterAddress(displayName);
            setMapPreview({ lat, lon, displayName });
        } catch (error) {
            let message = "Could not fetch location. Please try again.";
            if (error?.code === 1 || String(error?.message || "").toLowerCase().includes("denied")) {
                message = "Location permission denied. Allow access and retry.";
            }
            setMapStatus({ type: "error", message });
        } finally {
            setMapLoading(false);
        }
    };

    const focusMapOnResult = (location) => {
        setMapCenter({ lat: location.lat, lon: location.lon });
        setMapCenterAddress(location.displayName);
        setMapPreview(location);

        if (mapRef.current) {
            mapRef.current.setView([location.lat, location.lon], mapRef.current.getZoom(), { animate: true });
        }
    };

    const changeMapZoom = (delta) => {
        if (!mapRef.current) return;
        const nextZoom = Math.max(5, Math.min(19, mapRef.current.getZoom() + delta));
        mapRef.current.setZoom(nextZoom);
    };

    const geocodeAddress = async (addressText) => {
        const response = await fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(addressText)}`);
        const data = await response.json();

        if (!Array.isArray(data) || data.length === 0) {
            return null;
        }

        const top = data[0];
        const lat = Number(top.lat);
        const lon = Number(top.lon);

        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
            return null;
        }

        return { lat, lon };
    };

    const buildTripEstimate = async () => {
        if (!tripSearch.from.trim() || !tripSearch.to.trim()) {
            setTripStatus({ type: "error", message: "Please enter both locations." });
            return null;
        }

        try {
            setEstimatingTrip(true);

            let fromPoint = tripCoords.from;
            let toPoint = tripCoords.to;

            if (!fromPoint) {
                fromPoint = await geocodeAddress(tripSearch.from.trim());
            }

            if (!toPoint) {
                toPoint = await geocodeAddress(tripSearch.to.trim());
            }

            if (!fromPoint || !toPoint) {
                setTripEstimate(null);
                setTripStatus({ type: "error", message: "Could not map one or both locations. Try a more complete address." });
                return null;
            }

            let distanceKm = getDistanceKm(fromPoint.lat, fromPoint.lon, toPoint.lat, toPoint.lon);
            let durationMinutes = Math.max(3, Math.round((distanceKm / 28) * 60));
            let routeSource = "fallback";

            try {
                const routeResponse = await fetch(
                    `https://router.project-osrm.org/route/v1/driving/${fromPoint.lon},${fromPoint.lat};${toPoint.lon},${toPoint.lat}?overview=false&alternatives=false&steps=false`
                );
                const routeData = await routeResponse.json();
                const route = routeData?.routes?.[0];

                if (route?.distance && route?.duration) {
                    distanceKm = route.distance / 1000;
                    durationMinutes = Math.max(3, Math.round(route.duration / 60));
                    routeSource = "road";
                }
            } catch {
                routeSource = "fallback";
            }

            const pricingNow = new Date();
            const surgeMultiplier = getSurgeMultiplier({ durationMinutes, dateObj: pricingNow });
            const nightMultiplier = getNightMultiplier(pricingNow);
            const simulatedWaitingMinutes = Math.max(0, Math.round((durationMinutes - 14) / 6));

            const fareByVehicle = VEHICLE_OPTIONS.map((vehicle) => {
                const distanceFare = distanceKm * vehicle.perKmFare;
                const rawBaseAmount = vehicle.baseFare + distanceFare;
                const minFareApplied = Math.max(vehicle.minFare, rawBaseAmount);
                const surgedAmount = minFareApplied * surgeMultiplier;
                const nightAmount = surgedAmount * nightMultiplier;
                const waitingCharge = getWaitingCharge(simulatedWaitingMinutes, vehicle.waitingPerMinute);
                const cancellationFee = vehicle.cancellationFee;
                const timeFare = Math.round(durationMinutes * vehicle.waitingPerMinute * 0.8);
                const subtotalBeforeTax = nightAmount + waitingCharge + timeFare;
                const taxes = Math.round(subtotalBeforeTax * 0.05);
                const roundedFare = smartRoundFare(subtotalBeforeTax + taxes);

                return {
                    ...vehicle,
                    fare: roundedFare,
                    fareBreakup: {
                        baseFare: vehicle.baseFare,
                        perKmFare: vehicle.perKmFare,
                        distanceFare: Math.round(distanceFare),
                        timeFare,
                        minFare: vehicle.minFare,
                        minFareApplied: Math.round(minFareApplied),
                        surgeMultiplier,
                        surgeAmount: Math.round(surgedAmount - minFareApplied),
                        nightMultiplier,
                        nightAmount: Math.round(nightAmount - surgedAmount),
                        waitingMinutes: simulatedWaitingMinutes,
                        waitingCharge,
                        taxes,
                        subtotalBeforeTax: Math.round(subtotalBeforeTax),
                        cancellationFee,
                        roundedFare,
                    },
                };
            });

            setTripCoords({ from: fromPoint, to: toPoint });
            setTripEstimate({
                distanceKm: distanceKm.toFixed(1),
                durationMinutes,
                routeSource,
                pricingMeta: {
                    surgeMultiplier,
                    nightMultiplier,
                    waitingMinutes: simulatedWaitingMinutes,
                },
                fareByVehicle,
            });
            return { distanceKm, durationMinutes, fareByVehicle };
        } catch {
            setTripEstimate(null);
            setTripStatus({ type: "error", message: "Fare estimate failed. Please try again." });
            return null;
        } finally {
            setEstimatingTrip(false);
        }
    };

    const requestCurrentLocation = async (targetField = mapField) => {
        setMapLoading(true);
        setMapStatus({ type: "", message: "" });

        try {
            let position = null;
            let locationSource = "gps";

            try {
                position = await getPreciseCurrentPosition();
            } catch {
                position = await getApproxPositionFromNetwork();
                locationSource = "network";
            }

            const lat = Number(position.coords.latitude);
            const lon = Number(position.coords.longitude);

            const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lon}`);
            const data = await response.json();

            const location = {
                id: `gps-${Date.now()}`,
                lat,
                lon,
                displayName: data?.display_name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
            };

            pickMapLocation(location, targetField);

            if (locationSource === "network") {
                setTripStatus({ type: "success", message: "Approximate location set from network (Wi-Fi/IP). You can refine on map." });
            } else {
                setTripStatus({ type: "success", message: "Current GPS location captured." });
            }
        } catch (error) {
            let message = "Could not fetch location. Please try again.";
            if (error?.code === 1 || String(error?.message || "").toLowerCase().includes("denied")) {
                message = "Location permission denied. Allow access and retry.";
            } else if (error?.code === 2) {
                message = "Location is unavailable. Check GPS/network and try again.";
            } else if (error?.code === 3) {
                message = "Location request timed out. Move to open sky and retry.";
            }
            setMapStatus({ type: "error", message });
        } finally {
            setMapLoading(false);
        }
    };

    const handleTripSearch = async () => {
        manualBookingFlowRef.current = true;
        if (!isOnline) {
            setTripStatus({ type: "error", message: "You are offline. Connect to internet to search rides." });
            return;
        }

        const estimate = await buildTripEstimate();
        if (!estimate) {
            return;
        }

        setBookingReceipt(null);
        setBookingStep(2);

        setTripStatus({ type: "success", message: "Estimate ready. Choose vehicle and confirm ride." });
    };

    const confirmBooking = async () => {
        manualBookingFlowRef.current = true;
        if (!isOnline) {
            setTripStatus({ type: "error", message: "You are offline. Booking requires internet connection." });
            return;
        }

        if (!tripEstimate?.fareByVehicle?.length) {
            setTripStatus({ type: "error", message: "Search route first to confirm booking." });
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            setTripStatus({ type: "error", message: "Please login as user to confirm booking." });
            return;
        }

        const selectedVehicle = tripEstimate.fareByVehicle.find((item) => item.id === selectedVehicleId) || tripEstimate.fareByVehicle[0];

        try {
            setIsConfirmingRide(true);

            const payload = {
                fromAddress: tripSearch.from.trim(),
                toAddress: tripSearch.to.trim(),
                fromLat: tripCoords.from?.lat ?? null,
                fromLon: tripCoords.from?.lon ?? null,
                toLat: tripCoords.to?.lat ?? null,
                toLon: tripCoords.to?.lon ?? null,
                distanceKm: Number(tripEstimate.distanceKm),
                durationMinutes: Number(tripEstimate.durationMinutes),
                routeSource: tripEstimate.routeSource,
                vehicleId: selectedVehicle.id,
                vehicleName: selectedVehicle.name,
                fare: selectedVehicle.fare,
                etaMinutes: selectedVehicle.etaMinutes,
                pickupTiming,
                rideFor,
                paymentType,
                paymentMethodId: paymentMethodId || null,
                fareBreakdown: {
                    baseFare: selectedVehicle.fareBreakup?.baseFare,
                    distanceFare: selectedVehicle.fareBreakup?.distanceFare,
                    timeFare: selectedVehicle.fareBreakup?.timeFare,
                    surgeAmount: selectedVehicle.fareBreakup?.surgeAmount,
                    taxes: selectedVehicle.fareBreakup?.taxes,
                    total: selectedVehicle.fare,
                    surgeMultiplier: selectedVehicle.fareBreakup?.surgeMultiplier,
                },
            };

            const response = await axios.post(`${API_BASE_URL}/api/v1/user/rides`, payload, {
                headers: {
                    Authorization: `Bearer ${token}`,
                    "Content-Type": "application/json",
                },
                timeout: 90000,
            });

            const savedRide = response.data?.ride;
            const receipt = {
                bookingId: savedRide?.bookingId,
                vehicleName: savedRide?.vehicleName || selectedVehicle.name,
                fare: savedRide?.fare ?? selectedVehicle.fare,
                etaMinutes: savedRide?.etaMinutes ?? selectedVehicle.etaMinutes,
                pickupAt: savedRide?.pickupTiming === "schedule"
                    ? "Scheduled pickup"
                    : `Pickup in ${savedRide?.etaMinutes ?? selectedVehicle.etaMinutes} min`,
                rider: savedRide?.rideFor === "other" ? "Someone else" : "You",
                status: savedRide?.status || "searching",
                bookedAt: savedRide?.bookedAt || new Date().toISOString(),
                paymentStatus: savedRide?.paymentStatus || "pending",
                paymentType: savedRide?.paymentType || paymentType,
                receipt: savedRide?.receipt || null,
                vehicleId: savedRide?.vehicleId || selectedVehicle.id,
                fareBreakdown: savedRide?.fareBreakdown || {
                    baseFare: selectedVehicle.fareBreakup?.baseFare,
                    distanceFare: selectedVehicle.fareBreakup?.distanceFare,
                    timeFare: selectedVehicle.fareBreakup?.timeFare,
                    surgeAmount: selectedVehicle.fareBreakup?.surgeAmount,
                    taxes: selectedVehicle.fareBreakup?.taxes,
                    total: selectedVehicle.fare,
                    surgeMultiplier: selectedVehicle.fareBreakup?.surgeMultiplier,
                },
                routeSource: savedRide?.routeSource || tripEstimate.routeSource,
                pinCode: savedRide?.pinCode || "",
                dropPinCode: savedRide?.dropPinCode || savedRide?.pinCode || "",
                pinVerifiedAt: savedRide?.pinVerifiedAt || null,
            };

            setBookingReceipt(receipt);
            setBookingStep(4);
            setRideCancelStatus({ type: "", message: "" });
            setTripStatus({ type: "success", message: "Ride booked successfully." });
            setRideLive(null);
            pushNotification({
                kind: "ride",
                title: "Ride booked",
                message: `Booking ${receipt.bookingId} is confirmed for ${receipt.pickupAt}.`,
            });
        } catch (error) {
            const activeRideFromConflict =
                Number(error?.response?.status || 0) === 409
                    ? error?.response?.data?.activeRide
                    : null;

            if (activeRideFromConflict?.bookingId) {
                const resumedRide = activeRideFromConflict;
                const receipt = {
                    bookingId: resumedRide?.bookingId,
                    vehicleName: resumedRide?.vehicleName || selectedVehicle?.name || "",
                    fare: resumedRide?.fare ?? selectedVehicle?.fare ?? 0,
                    etaMinutes: resumedRide?.etaMinutes ?? selectedVehicle?.etaMinutes ?? 0,
                    pickupAt: resumedRide?.pickupTiming === "schedule"
                        ? "Scheduled pickup"
                        : `Pickup in ${resumedRide?.etaMinutes ?? selectedVehicle?.etaMinutes ?? 0} min`,
                    rider: resumedRide?.rideFor === "other" ? "Someone else" : "You",
                    status: resumedRide?.status || "searching",
                    bookedAt: resumedRide?.bookedAt || new Date().toISOString(),
                    paymentStatus: resumedRide?.paymentStatus || "pending",
                    paymentType: resumedRide?.paymentType || paymentType,
                    receipt: resumedRide?.receipt || null,
                    vehicleId: resumedRide?.vehicleId || selectedVehicle?.id || "",
                    fareBreakdown: resumedRide?.fareBreakdown || null,
                    routeSource: resumedRide?.routeSource || tripEstimate?.routeSource || "fallback",
                    pinCode: resumedRide?.pinCode || "",
                    dropPinCode: resumedRide?.dropPinCode || resumedRide?.pinCode || "",
                    pinVerifiedAt: resumedRide?.pinVerifiedAt || null,
                };

                setBookingReceipt(receipt);
                setBookingStep(4);
                setRideLive(resumedRide);
                setTripStatus({ type: "success", message: "Resumed your active ride." });
                return;
            }

            const timeoutLike =
                error?.code === "ECONNABORTED" ||
                String(error?.message || "").toLowerCase().includes("timeout");

            setTripStatus({
                type: "error",
                message: timeoutLike
                    ? "Ride request took too long. Please try again."
                    : error.response?.data?.message || "Could not confirm booking. Please try again.",
            });
        } finally {
            setIsConfirmingRide(false);
        }
    };

    const moveToFindRideStep = () => {
        if (!tripEstimate?.fareByVehicle?.length) {
            setTripStatus({ type: "error", message: "Search route first to choose vehicle." });
            return;
        }
        setBookingStep(3);
        setTripStatus({ type: "success", message: "Vehicle selected. Now find your ride." });
    };

    const resetForAnotherTrip = (options = {}) => {
        const { message = "Previous ride cleared. Plan your next trip." } = options;
        setBookingReceipt(null);
        setRideLive(null);
        setRideCancelStatus({ type: "", message: "" });
        setPaymentStatus({ type: "", message: "" });
        setCancelPreview({ fee: 0, rule: "" });
        setBookingStep(1);
        setTripEstimate(null);
        setTripStatus({ type: "success", message });
    };

    const planOtherTrip = async () => {
        if (!bookingReceipt?.bookingId) {
            resetForAnotherTrip();
            return;
        }

        if (["cancelled", "completed"].includes(String(bookingReceipt.status || "").toLowerCase())) {
            resetForAnotherTrip();
            return;
        }

        if (!isOnline) {
            setRideCancelStatus({ type: "error", message: "You are offline. Connect to internet to plan another trip." });
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            setRideCancelStatus({ type: "error", message: "Please login as user to plan another trip." });
            return;
        }

        try {
            setIsPlanOtherTripLoading(true);
            setRideCancelStatus({ type: "", message: "" });

            await axios.post(
                `${API_BASE_URL}/api/v1/user/rides/${bookingReceipt.bookingId}/cancel`,
                { reason: "Plan other trip" },
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                }
            );

            pushNotification({
                kind: "ride",
                title: "Ride cancelled",
                message: `Booking ${bookingReceipt.bookingId} cancelled to plan another trip.`,
            });

            resetForAnotherTrip();
        } catch (error) {
            setRideCancelStatus({
                type: "error",
                message: error.response?.data?.message || "Could not cancel current ride for new trip.",
            });
        } finally {
            setIsPlanOtherTripLoading(false);
        }
    };

    const cancelRideRequest = async () => {
        if (!isOnline) {
            setRideCancelStatus({ type: "error", message: "You are offline. Cancellation requires internet connection." });
            return;
        }

        if (!bookingReceipt?.bookingId) {
            setRideCancelStatus({ type: "error", message: "No active ride to cancel." });
            return;
        }

        const token = localStorage.getItem("token");
        const role = localStorage.getItem("role");

        if (!token || role !== "user") {
            setRideCancelStatus({ type: "error", message: "Please login as user to cancel a ride." });
            return;
        }

        try {
            setIsCancellingRide(true);
            setRideCancelStatus({ type: "", message: "" });

            const response = await axios.post(
                `${API_BASE_URL}/api/v1/user/rides/${bookingReceipt.bookingId}/cancel`,
                {
                    reason: CANCEL_REASONS.find((item) => item.id === cancelReason)?.label || cancelReason,
                },
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json",
                    },
                }
            );

            const cancelledRide = response.data?.ride;
            setBookingReceipt((prev) => prev ? {
                ...prev,
                status: cancelledRide?.status || "cancelled",
                cancellationReason: cancelledRide?.cancellationReason || "",
                cancellationFee: Number(cancelledRide?.cancellationFee || 0),
            } : prev);
            setRideCancelStatus({ type: "success", message: "Ride cancelled." });
            setTripStatus({ type: "success", message: "Ride cancelled." });
            pushNotification({
                kind: "ride",
                title: "Ride cancelled",
                message: `Booking ${bookingReceipt.bookingId} has been cancelled.`,
            });
            resetForAnotherTrip({ message: "Ride cancelled. Plan your next trip." });
        } catch (error) {
            setRideCancelStatus({
                type: "error",
                message: error.response?.data?.message || "Could not cancel ride. Please try again.",
            });
        } finally {
            setIsCancellingRide(false);
        }
    };

    const submitContact = async (event) => {
        event.preventDefault();

        const payload = {
            firstName: contactForm.firstName.trim(),
            lastName: contactForm.lastName.trim(),
            email: contactForm.email.trim().toLowerCase(),
            mobile: contactForm.mobile.trim(),
            message: contactForm.message.trim(),
        };

        if (!payload.firstName || !payload.lastName || !payload.email || !payload.mobile || !payload.message) {
            setFormStatus({ type: "error", message: "Please fill all fields before submitting." });
            return;
        }

        try {
            setIsSending(true);
            setFormStatus({ type: "", message: "" });

            const response = await axios.post(`${API_BASE_URL}/api/v1/contact/send-email`, payload, {
                headers: { "Content-Type": "application/json" },
            });

            setFormStatus({ type: "success", message: response.data?.message || "Message sent successfully." });
            setContactForm({ firstName: "", lastName: "", email: "", mobile: "", message: "" });
        } catch (error) {
            setFormStatus({
                type: "error",
                message: error.response?.data?.message || "Failed to send message. Try again.",
            });
        } finally {
            setIsSending(false);
        }
    };

    const heroPickupPoint = useMemo(() => tripCoords.from || null, [tripCoords.from]);
    const heroDropPoint = useMemo(() => tripCoords.to || null, [tripCoords.to]);
    const heroDriverPoint = useMemo(() => {
        if (rideLive?.currentPosition && Number.isFinite(Number(rideLive.currentPosition.lat)) && Number.isFinite(Number(rideLive.currentPosition.lon))) {
            return { lat: Number(rideLive.currentPosition.lat), lon: Number(rideLive.currentPosition.lon) };
        }
        return null;
    }, [rideLive?.currentPosition]);

    const heroRoutePoints = useMemo(() => {
        if (!Array.isArray(rideLive?.route)) return [];
        return rideLive.route
            .map((pt) => ({ lat: Number(pt.lat), lon: Number(pt.lon) }))
            .filter((pt) => Number.isFinite(pt.lat) && Number.isFinite(pt.lon));
    }, [rideLive?.route]);

    const heroPathPoints = useMemo(() => {
        if (heroRoutePoints.length >= 2) return heroRoutePoints;
        return heroPickupPoint && heroDropPoint ? [heroPickupPoint, heroDropPoint] : [];
    }, [heroRoutePoints, heroPickupPoint, heroDropPoint]);

    const heroMapCenter = useMemo(() => {
        return heroDriverPoint || heroPathPoints[0] || heroPickupPoint || heroDropPoint || { lat: 23.0225, lon: 72.5714 };
    }, [heroDriverPoint, heroPathPoints, heroPickupPoint, heroDropPoint]);
    const heroEtaLabel = bookingReceipt?.etaMinutes ? `ETA ${bookingReceipt.etaMinutes} min` : "ETA --";
    const shouldShowRideLiveSection = bookingStep >= 4 && Boolean(bookingReceipt?.bookingId);
    const activeDriver = rideLive?.driver || bookingReceipt?.driver || null;
    const riderName = getStoredDisplayName();
    const normalizedStatus = String(rideLive?.status || bookingReceipt?.status || "").toLowerCase();
    const isRideCompleted = normalizedStatus === "completed" || Boolean(rideLive?.completedAt || bookingReceipt?.completedAt);
    const isRidePaid = String(bookingReceipt?.paymentStatus || rideLive?.paymentStatus || "").toLowerCase() === "paid";
    const completionSubtotal = Number(bookingReceipt?.receipt?.subtotal ?? bookingReceipt?.fareBreakdown?.subtotalBeforeTax ?? bookingReceipt?.fare ?? 0);
    const completionTax = Number(bookingReceipt?.receipt?.tax ?? bookingReceipt?.fareBreakdown?.taxes ?? Math.round(completionSubtotal * 0.05));
    const completionTotal = Number(bookingReceipt?.receipt?.total ?? bookingReceipt?.fareBreakdown?.total ?? completionSubtotal + completionTax);
    const otpEligibleStatuses = ["pending", "driver_assigned", "arriving", "ongoing", "confirmed", "en_route"];
    const driverAssigned = Boolean(rideLive?.driver?.vendorId || bookingReceipt?.driver?.vendorId);
    const otpEligible = driverAssigned || otpEligibleStatuses.includes(normalizedStatus);
    const livePinCode = rideLive?.pinCode || bookingReceipt?.pinCode || "";
    const liveDropPin = rideLive?.dropPinCode || bookingReceipt?.dropPinCode || "";
    const pinVerifiedAt = rideLive?.pinVerifiedAt || bookingReceipt?.pinVerifiedAt || null;
    const shouldShowPickupOtp = otpEligible && Boolean(livePinCode) && !pinVerifiedAt;
    const shouldShowEndPin = otpEligible && Boolean(liveDropPin || livePinCode) && !["completed", "cancelled"].includes(normalizedStatus);

    return (
        <div className="home">


            <div className="hero">

                <div className="hero-layout">
                    <div className="hero-left">
                        <p className="ride-kicker">Reliable city rides</p>
                        {!isOnline && (
                            <p className="network-banner">You are offline. Ride updates and booking actions will resume automatically when connection is back.</p>
                        )}
                        <h1 className="hero-title">Get a ride</h1>
                        <p className="hero-subtitle">Book in seconds with quick pickup, live route time, and fare estimation before you confirm.</p>

                        <div className="search-box">
                            <div className="booking-stepper" aria-label="Booking steps">
                                <div className={`booking-step-item ${bookingStep >= 1 ? "active" : ""}`}>
                                    <span>1</span>
                                    <small>Set locations</small>
                                </div>
                                <div className={`booking-step-item ${bookingStep >= 2 ? "active" : ""}`}>
                                    <span>2</span>
                                    <small>Choose vehicle</small>
                                </div>
                                <div className={`booking-step-item ${bookingStep >= 3 ? "active" : ""}`}>
                                    <span>3</span>
                                    <small>Find ride</small>
                                </div>
                            </div>

                            {bookingStep === 1 ? (
                                <>
                                    <div className="search-input-wrap" ref={fromFieldWrapRef}>
                                        <span className="ride-input-icon"><FaMapMarkerAlt /></span>
                                        <input
                                            type="text"
                                            name="from"
                                            placeholder="Pickup location"
                                            value={tripSearch.from}
                                            autoComplete="off"
                                            autoCorrect="off"
                                            spellCheck={false}
                                            onChange={onChangeTripSearch}
                                            onFocus={() => setActiveTripField("from")}
                                        />
                                        <button
                                            type="button"
                                            className="ride-map-trigger"
                                            onClick={() => openMapPicker("from")}
                                        >
                                            Map
                                        </button>
                                        {activeTripField === "from" && (
                                            <div className="ride-quick-panel">
                                                <p className="ride-quick-head">
                                                    <FaStar />
                                                    <span>Saved places</span>
                                                </p>

                                                <button type="button" className="ride-quick-item" onMouseDown={() => quickUseCurrentLocation("from")}>
                                                    <span className="quick-item-icon"><FaCrosshairs /></span>
                                                    <span className="quick-item-copy">
                                                        <strong>Allow location access</strong>
                                                        <small>Use your current location from your device</small>
                                                    </span>
                                                </button>

                                                <button type="button" className="ride-quick-item" onMouseDown={() => openMapPicker("from")}>
                                                    <span className="quick-item-icon muted"><FaMapMarkerAlt /></span>
                                                    <span className="quick-item-copy">
                                                        <strong>Set location on map</strong>
                                                    </span>
                                                </button>

                                                {renderTripSuggestions("from")}
                                            </div>
                                        )}
                                    </div>

                                    <div className="search-input-wrap" ref={toFieldWrapRef}>
                                        <span className="ride-input-icon"><FaMapMarkerAlt /></span>
                                        <input
                                            type="text"
                                            name="to"
                                            placeholder="Dropoff location"
                                            value={tripSearch.to}
                                            autoComplete="off"
                                            autoCorrect="off"
                                            spellCheck={false}
                                            onChange={onChangeTripSearch}
                                            onFocus={() => setActiveTripField("to")}
                                        />
                                        <button
                                            type="button"
                                            className="ride-map-trigger"
                                            onClick={() => openMapPicker("to")}
                                        >
                                            Map
                                        </button>
                                        {activeTripField === "to" && (
                                            <div className="ride-quick-panel">
                                                <p className="ride-quick-head">
                                                    <FaStar />
                                                    <span>Saved places</span>
                                                </p>

                                                <button type="button" className="ride-quick-item" onMouseDown={() => quickUseCurrentLocation("to")}>
                                                    <span className="quick-item-icon"><FaCrosshairs /></span>
                                                    <span className="quick-item-copy">
                                                        <strong>Allow location access</strong>
                                                        <small>Use your current location from your device</small>
                                                    </span>
                                                </button>

                                                <button type="button" className="ride-quick-item" onMouseDown={() => openMapPicker("to")}>
                                                    <span className="quick-item-icon muted"><FaMapMarkerAlt /></span>
                                                    <span className="quick-item-copy">
                                                        <strong>Set location on map</strong>
                                                    </span>
                                                </button>

                                                {renderTripSuggestions("to")}
                                            </div>
                                        )}
                                    </div>

                                    <div className="ride-row">
                                        <button
                                            type="button"
                                            className="ride-secondary-btn"
                                            onClick={() => setPickupTiming((prev) => prev === "now" ? "schedule" : "now")}
                                        >
                                            <FaClock />
                                            <span>{pickupTiming === "now" ? "Pickup now" : "Schedule pickup"}</span>
                                        </button>

                                        <button
                                            type="button"
                                            className="ride-secondary-btn"
                                            onClick={() => setShowRideForModal(true)}
                                        >
                                            <FaUser />
                                            <span>{rideFor === "me" ? "For me" : "For someone else"}</span>
                                        </button>
                                    </div>

                                    <button type="button" className="ride-search-btn" onClick={handleTripSearch}>
                                        <span>Find rides</span>
                                        <FaArrowRight />
                                    </button>
                                </>
                            ) : (
                                <div className="locked-location-summary">
                                    <p><strong>Pickup:</strong> {tripSearch.from || "-"}</p>
                                    <p><strong>Dropoff:</strong> {tripSearch.to || "-"}</p>
                                </div>
                            )}

                            {estimatingTrip && (
                                <p className="trip-estimating">Calculating fare estimate...</p>
                            )}

                            {tripEstimate && (
                                <div className="trip-estimate-card">
                                    <h4>Estimated Trip</h4>
                                    {!bookingReceipt && (
                                        <>
                                            <div className="trip-estimate-grid">
                                                <div>
                                                    <span>Distance</span>
                                                    <strong>{tripEstimate.distanceKm} km</strong>
                                                </div>
                                                <div>
                                                    <span>Time</span>
                                                    <strong>{tripEstimate.durationMinutes} min</strong>
                                                </div>
                                                <div>
                                                    <span>Route Type</span>
                                                    <strong>{tripEstimate.routeSource === "road" ? "Road API" : "Approx"}</strong>
                                                </div>
                                            </div>

                                            <div className="trip-pricing-meta">
                                                <span>Surge: {tripEstimate.pricingMeta?.surgeMultiplier?.toFixed(2)}x</span>
                                                <span>Night: {tripEstimate.pricingMeta?.nightMultiplier > 1 ? `${Math.round((tripEstimate.pricingMeta.nightMultiplier - 1) * 100)}%` : "0%"}</span>
                                                <span>Waiting (after 2m): {tripEstimate.pricingMeta?.waitingMinutes || 0}m</span>
                                            </div>

                                            {bookingStep === 2 && (
                                                <>
                                                    <div className="vehicle-fares">
                                                        {tripEstimate.fareByVehicle.map((vehicle) => {
                                                            const VehicleIcon = VEHICLE_ICON_MAP[vehicle.icon] || FaCarSide;

                                                            return (
                                                                <button
                                                                    key={vehicle.id}
                                                                    type="button"
                                                                    className={`vehicle-card ${selectedVehicleId === vehicle.id ? "active" : ""}`}
                                                                    onClick={() => setSelectedVehicleId(vehicle.id)}
                                                                >
                                                                    <span className={`vehicle-thumb ${vehicle.icon}`}>
                                                                        <VehicleIcon />
                                                                    </span>
                                                                    <div>
                                                                        <div className="vehicle-headline">
                                                                            <span>{vehicle.name}</span>
                                                                            <em className="seat-badge">{vehicle.seats}</em>
                                                                        </div>
                                                                        <small>{vehicle.subtitle}</small>
                                                                    </div>
                                                                    <strong>INR {vehicle.fare}</strong>
                                                                </button>
                                                            );
                                                        })}
                                                    </div>

                                                    <div className="trip-step-actions">
                                                        <button type="button" className="trip-step-btn" onClick={moveToFindRideStep}>
                                                            Next: Find ride vehicle
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="ride-confirm-btn"
                                                            disabled={isConfirmingRide}
                                                            onClick={confirmBooking}
                                                        >
                                                            {isConfirmingRide ? "Finding ride..." : "Find ride now"}
                                                        </button>
                                                    </div>
                                                </>
                                            )}

                                            {(() => {
                                                const selectedVehicle = tripEstimate.fareByVehicle.find((item) => item.id === selectedVehicleId) || tripEstimate.fareByVehicle[0];
                                                const b = selectedVehicle?.fareBreakup;
                                                if (!b) return null;

                                                return (
                                                    <div className="trip-fare-breakdown">
                                                        <h5>Fare breakdown ({selectedVehicle.name})</h5>
                                                        <p>Base fare: INR {b.baseFare}</p>
                                                        <p>Distance fare ({tripEstimate.distanceKm} km): INR {b.distanceFare}</p>
                                                        <p>Time fare ({tripEstimate.durationMinutes} min): INR {b.timeFare}</p>
                                                        <p>Surge ({b.surgeMultiplier.toFixed(2)}x): INR {b.surgeAmount}</p>
                                                        <p>Taxes: INR {b.taxes}</p>
                                                        <p>Subtotal before tax: INR {b.subtotalBeforeTax}</p>
                                                        <p>Cancellation fee policy: INR {b.cancellationFee}</p>
                                                        <p><strong>Total fare: INR {b.roundedFare}</strong></p>
                                                    </div>
                                                );
                                            })()}

                                            {bookingStep >= 3 && (
                                                <>
                                                    <div className="selected-vehicle-lock">
                                                        {(() => {
                                                            const selectedVehicle = tripEstimate.fareByVehicle.find((item) => item.id === selectedVehicleId) || tripEstimate.fareByVehicle[0];
                                                            return (
                                                                <p>
                                                                    Selected vehicle: <strong>{selectedVehicle?.name}</strong> at <strong>INR {selectedVehicle?.fare}</strong>
                                                                </p>
                                                            );
                                                        })()}
                                                    </div>

                                                    <button type="button" className="ride-confirm-btn" disabled={isConfirmingRide} onClick={confirmBooking}>
                                                        {isConfirmingRide ? "Finding ride..." : "Find ride vehicle"}
                                                    </button>

                                                    <p className="pay-later-note">Payment will be available after ride completion.</p>
                                                </>
                                            )}
                                        </>
                                    )}

                                    {bookingReceipt && (
                                        <div className="booking-receipt">
                                                                    <h5>{bookingReceipt.status === "cancelled" ? "Ride cancelled" : "Booking Confirmed"}</h5>
                                            <p>ID: {bookingReceipt.bookingId}</p>
                                            <p>Vehicle: {bookingReceipt.vehicleName}</p>
                                            <p>ETA: {bookingReceipt.etaMinutes} min</p>
                                            <p>Pickup: {bookingReceipt.pickupAt}</p>
                                            <p>Rider: {bookingReceipt.rider}</p>
                                            <p>Fare: INR {bookingReceipt.fare}</p>
                                            <p>Status: {getStatusLabel(bookingReceipt.status || "searching")}</p>
                                            <p>Payment: {getPaymentTypeLabel(bookingReceipt.paymentType || paymentType)} · {bookingReceipt.paymentStatus || "pending"}</p>

                                            {bookingReceipt.fareBreakdown && (
                                                <div className="fare-transparency-card">
                                                    <p><strong>Fare transparency</strong></p>
                                                    <p>Base fare: INR {Number(bookingReceipt.fareBreakdown.baseFare || 0)}</p>
                                                    <p>Distance fare: INR {Number(bookingReceipt.fareBreakdown.distanceFare || 0)}</p>
                                                    <p>Time fare: INR {Number(bookingReceipt.fareBreakdown.timeFare || 0)}</p>
                                                    <p>Surge: INR {Number(bookingReceipt.fareBreakdown.surgeAmount || 0)}</p>
                                                    <p>Taxes: INR {Number(bookingReceipt.fareBreakdown.taxes || 0)}</p>
                                                    <p><strong>Total: INR {Number(bookingReceipt.fareBreakdown.total || bookingReceipt.fare || 0)}</strong></p>
                                                </div>
                                            )}

                                            {bookingReceipt.receipt && (
                                                <div className="payment-receipt">
                                                    <p>Subtotal: INR {bookingReceipt.receipt.subtotal}</p>
                                                    <p>Tax: INR {bookingReceipt.receipt.tax}</p>
                                                    <p><strong>Total: INR {bookingReceipt.receipt.total}</strong></p>
                                                </div>
                                            )}

                                            {isRideCompleted && (
                                                <div
                                                    className="ride-completion-receipt"
                                                    style={{
                                                        marginTop: 12,
                                                        padding: 14,
                                                        borderRadius: 16,
                                                        border: `1px solid ${isRidePaid ? "#86efac" : "#fcd34d"}`,
                                                        background: isRidePaid ? "linear-gradient(180deg, rgba(220,252,231,0.95), rgba(249,250,251,0.98))" : "linear-gradient(180deg, rgba(254,243,199,0.96), rgba(249,250,251,0.98))",
                                                    }}
                                                >
                                                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                                                        <strong style={{ color: isRidePaid ? "#166534" : "#92400e" }}>Ride completion receipt</strong>
                                                        <span
                                                            className="vendor-badge"
                                                            style={{
                                                                background: isRidePaid ? "#dcfce7" : "#fef3c7",
                                                                color: isRidePaid ? "#166534" : "#92400e",
                                                                border: "1px solid",
                                                                borderColor: isRidePaid ? "#86efac" : "#fcd34d",
                                                            }}
                                                        >
                                                            {isRidePaid ? "Paid" : "Payment pending"}
                                                        </span>
                                                    </div>

                                                    <div style={{ marginTop: 8, fontWeight: 700, color: isRidePaid ? "#166534" : "#92400e" }}>
                                                        {isRidePaid ? "Ride completed successfully." : "Ride completed. Payment is now available."}
                                                    </div>

                                                    <div style={{ marginTop: 10, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
                                                        <div className="payment-receipt" style={{ margin: 0 }}>
                                                            <p>Subtotal</p>
                                                            <strong>INR {Number(completionSubtotal).toFixed(2)}</strong>
                                                        </div>
                                                        <div className="payment-receipt" style={{ margin: 0 }}>
                                                            <p>Tax</p>
                                                            <strong>INR {Number(completionTax).toFixed(2)}</strong>
                                                        </div>
                                                        <div className="payment-receipt" style={{ margin: 0 }}>
                                                            <p>Total</p>
                                                            <strong>INR {Number(completionTotal).toFixed(2)}</strong>
                                                        </div>
                                                    </div>

                                                    <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
                                                        <p style={{ margin: 0 }}>Payment method: {getPaymentTypeLabel(bookingReceipt.paymentType || paymentType)}</p>
                                                        <p style={{ margin: 0 }}>Driver: {activeDriver?.name || bookingReceipt?.driver?.name || "Assigned driver"}</p>
                                                        <p style={{ margin: 0 }}>Vehicle: {activeDriver?.plate || bookingReceipt?.driver?.plate || bookingReceipt?.vehicleName || "Assigned vehicle"}</p>
                                                        <p style={{ margin: 0 }}>Completion time: {bookingReceipt.completedAt ? new Date(bookingReceipt.completedAt).toLocaleString() : rideLive?.completedAt ? new Date(rideLive.completedAt).toLocaleString() : "Just completed"}</p>
                                                    </div>
                                                </div>
                                            )}

                                            {bookingReceipt.status !== "cancelled" && bookingReceipt.status !== "completed" && (
                                                <div className="ride-cancel-block">
                                                    <div className="cancel-reason-wrap">
                                                        <label htmlFor="ride-cancel-reason">Cancel reason</label>
                                                        <select id="ride-cancel-reason" value={cancelReason} onChange={(event) => setCancelReason(event.target.value)}>
                                                            {CANCEL_REASONS.map((item) => (
                                                                <option key={item.id} value={item.id}>{item.label}</option>
                                                            ))}
                                                        </select>
                                                        <p className="cancel-fee-preview">Cancellation fee preview: INR {Number(cancelPreview.fee || 0)}</p>
                                                        {cancelPreview.rule && <small>{cancelPreview.rule}</small>}
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="ride-cancel-btn"
                                                        onClick={cancelRideRequest}
                                                        disabled={isCancellingRide}
                                                    >
                                                        {isCancellingRide ? "Cancelling..." : "Cancel ride"}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="ride-plan-btn"
                                                        onClick={planOtherTrip}
                                                        disabled={isPlanOtherTripLoading}
                                                    >
                                                        {isPlanOtherTripLoading ? "Preparing..." : "Plan other trip"}
                                                    </button>
                                                </div>
                                            )}

                                            {isRideCompleted && bookingReceipt.paymentStatus !== "paid" && (
                                                <div className="payment-section">
                                                    <p className="payment-title">Complete payment</p>
                                                    <div className="payment-type-row">
                                                        {["cash", "upi", "upi_app", "card"].map((type) => (
                                                            <button
                                                                key={type}
                                                                type="button"
                                                                className={`payment-chip ${paymentType === type ? "active" : ""}`}
                                                                onClick={() => {
                                                                    setPaymentType(type);
                                                                    if (type === "cash") {
                                                                        setPaymentMethodId("");
                                                                    }
                                                                    setPaymentForm((prev) => ({ ...prev, type }));
                                                                }}
                                                            >
                                                                {type.toUpperCase()}
                                                            </button>
                                                        ))}
                                                    </div>

                                                    {paymentType !== "cash" && (
                                                        <div className="payment-method-wrap">
                                                            <label>Select saved {paymentType} method</label>
                                                            <select value={paymentMethodId} onChange={(event) => setPaymentMethodId(event.target.value)}>
                                                                <option value="">Choose saved method</option>
                                                                {paymentMethods.filter((m) => m.type === paymentType).map((method) => (
                                                                    <option key={method.id} value={method.id}>
                                                                        {method.label || method.upiHandle || method.appName || `${method.brand} ${method.last4}`}
                                                                    </option>
                                                                ))}
                                                            </select>

                                                            <div className="payment-add-form">
                                                                <p className="payment-subtitle">Add {paymentType === "upi" ? "UPI" : paymentType === "upi_app" ? "UPI App" : "Card"} method</p>
                                                                {paymentType === "upi" ? (
                                                                    <input
                                                                        type="text"
                                                                        placeholder="UPI handle (e.g., name@bank)"
                                                                        value={paymentForm.upiHandle}
                                                                        onChange={(event) => setPaymentForm((prev) => ({ ...prev, type: "upi", upiHandle: event.target.value }))}
                                                                    />
                                                                ) : paymentType === "upi_app" ? (
                                                                    <>
                                                                        <select
                                                                            value={paymentForm.appName}
                                                                            onChange={(event) => setPaymentForm((prev) => ({ ...prev, type: "upi_app", appName: event.target.value }))}
                                                                        >
                                                                            <option value="">Select app</option>
                                                                            {UPI_APP_OPTIONS.map((appName) => (
                                                                                <option key={appName} value={appName}>{appName}</option>
                                                                            ))}
                                                                        </select>
                                                                        <input
                                                                            type="text"
                                                                            placeholder="UPI handle (optional)"
                                                                            value={paymentForm.upiHandle}
                                                                            onChange={(event) => setPaymentForm((prev) => ({ ...prev, type: "upi_app", upiHandle: event.target.value }))}
                                                                        />
                                                                    </>
                                                                ) : (
                                                                    <div className="payment-card-row">
                                                                        <input
                                                                            type="text"
                                                                            placeholder="Card brand"
                                                                            value={paymentForm.brand}
                                                                            onChange={(event) => setPaymentForm((prev) => ({ ...prev, type: "card", brand: event.target.value }))}
                                                                        />
                                                                        <input
                                                                            type="text"
                                                                            placeholder="Last 4"
                                                                            value={paymentForm.last4}
                                                                            onChange={(event) => setPaymentForm((prev) => ({ ...prev, type: "card", last4: event.target.value }))}
                                                                        />
                                                                    </div>
                                                                )}

                                                                <button type="button" className="payment-add-btn" onClick={addPaymentMethodRequest} disabled={isAddingPayment}>
                                                                    {isAddingPayment ? "Saving..." : "Save payment method"}
                                                                </button>
                                                            </div>
                                                        </div>
                                                    )}

                                                    <div className="ride-pay-block">
                                                        <button
                                                            type="button"
                                                            className="ride-pay-btn"
                                                            onClick={payRideRequest}
                                                            disabled={isPayingRide}
                                                        >
                                                            {isPayingRide ? "Recording payment..." : "Pay now"}
                                                        </button>
                                                    </div>
                                                </div>
                                            )}

                                            {!isRideCompleted && bookingReceipt.paymentStatus !== "paid" && (
                                                <p className="pay-later-note">Payment option unlocks after ride completion.</p>
                                            )}

                                            {rideCancelStatus.message && (
                                                <p className={`trip-status ${rideCancelStatus.type}`}>{rideCancelStatus.message}</p>
                                            )}

                                            {paymentStatus.message && (
                                                <p className={`trip-status ${paymentStatus.type}`}>{paymentStatus.message}</p>
                                            )}
                                        </div>
                                    )}

                                    {/* Live status section moved below right map. */}
                                </div>
                            )}

                            {tripStatus.message && (
                                <p className={`trip-status ${tripStatus.type}`}>{tripStatus.message}</p>
                            )}

                        </div>
                    </div>

                    <div className="hero-visual">
                        <div className="hero-map-card">
                            <div className="hero-map-snapshot hero-live-map">
                                <MapContainer
                                    center={[heroMapCenter.lat, heroMapCenter.lon]}
                                    zoom={13}
                                    scrollWheelZoom
                                    zoomControl={false}
                                    dragging
                                >
                                    <TileLayer
                                        attribution='&copy; OpenStreetMap contributors'
                                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                                    />

                                    {heroPathPoints.length >= 2 && (
                                        <Polyline positions={heroPathPoints.map((pt) => [pt.lat, pt.lon])} pathOptions={{ color: '#1f4b99', weight: 5, opacity: 0.58 }} />
                                    )}

                                    {heroPickupPoint && (
                                        <CircleMarker center={[heroPickupPoint.lat, heroPickupPoint.lon]} radius={8} pathOptions={{ color: '#1a8c3a', fillColor: '#1a8c3a', fillOpacity: 0.9 }} />
                                    )}

                                    {heroDropPoint && (
                                        <CircleMarker center={[heroDropPoint.lat, heroDropPoint.lon]} radius={8} pathOptions={{ color: '#b12d2d', fillColor: '#b12d2d', fillOpacity: 0.9 }} />
                                    )}

                                    {heroDriverPoint && (
                                        <CircleMarker center={[heroDriverPoint.lat, heroDriverPoint.lon]} radius={9} pathOptions={{ color: '#ff9800', fillColor: '#ff9800', fillOpacity: 0.95 }} />
                                    )}
                                </MapContainer>
                            </div>

                            <div className="hero-map-fade"></div>

                            <div className="hero-map-badge">
                                <FaMapMarkerAlt />
                                <span>Live route preview</span>
                            </div>

                            <div className="hero-map-chip top-right">{heroEtaLabel}</div>
                            <div className="hero-map-actions" aria-label="Route map actions">
                                <button type="button" className="hero-map-chip action" onClick={() => openMapPicker("from")}>Set pickup</button>
                                <button type="button" className="hero-map-chip action" onClick={() => openMapPicker("to")}>Set drop</button>
                            </div>
                        </div>

                        {shouldShowRideLiveSection && (
                            <div className="ride-live-card">
                                <div className="ride-live-head">
                                    <span className="pill">Live status</span>
                                    <strong>{getStatusLabel(bookingReceipt.status || "searching")}</strong>
                                    {isRideLiveLoading && <small>Updating...</small>}
                                </div>

                                {activeDriver?.name && (
                                    <div className="ride-driver-row">
                                        <div className="ride-driver-meta">
                                            <p className="ride-driver-name">{activeDriver.name}</p>
                                            <p className="ride-driver-vehicle">{activeDriver.vehicle || "Vehicle"}{activeDriver.plate ? ` · ${activeDriver.plate}` : ""}</p>
                                        </div>
                                    </div>
                                )}

                                <div className="ride-driver-row">
                                    <div className="ride-driver-meta">
                                        <p className="ride-driver-name">Rider: {riderName}</p>
                                        <p className="ride-driver-vehicle">
                                            Vehicle No: {activeDriver?.plate || bookingReceipt?.driver?.plate || "Pending"}
                                        </p>
                                    </div>
                                </div>

                                <div className="ride-live-grid">
                                    <div>
                                        <span>ETA</span>
                                        <strong>{bookingReceipt.etaMinutes} min</strong>
                                    </div>
                                    <div>
                                        <span>Status</span>
                                        <strong>{getStatusLabel(bookingReceipt.status || "searching")}</strong>
                                    </div>
                                    <div>
                                        <span>ETA confidence</span>
                                        <strong className={`eta-confidence ${getEtaConfidence(rideLive).toLowerCase()}`}>{getEtaConfidence(rideLive)}</strong>
                                    </div>
                                    <div>
                                        <span>Last update</span>
                                        <strong>
                                            {rideLive?.currentPosition?.updatedAt
                                                ? new Date(rideLive.currentPosition.updatedAt).toLocaleTimeString()
                                                : "--"}
                                        </strong>
                                    </div>
                                </div>

                                {rideLiveStatus.message && (
                                    <p className={`trip-status ${rideLiveStatus.type}`}>{rideLiveStatus.message}</p>
                                )}

                                {(shouldShowPickupOtp || shouldShowEndPin) && (
                                    <div className="ride-otp-panel">
                                        <div className="ride-otp-head">
                                            <h6>Ride code</h6>
                                            <span className={shouldShowPickupOtp ? "ride-otp-pending" : "ride-otp-verified"}>
                                                {shouldShowPickupOtp ? "Pickup pending" : "Pickup verified"}
                                            </span>
                                        </div>

                                        <p className="ride-otp-copy">Share pickup OTP to start ride and keep End PIN ready for trip completion.</p>

                                        <div className="ride-pin-grid">
                                            <div className="ride-pin-card">
                                                <span className="ride-pin-label">Pickup OTP</span>
                                                <div className="ride-otp-code">{livePinCode || "----"}</div>
                                            </div>
                                            <div className="ride-pin-card">
                                                <span className="ride-pin-label">End PIN</span>
                                                <div className="ride-otp-code">{liveDropPin || livePinCode || "----"}</div>
                                            </div>
                                        </div>
                                    </div>
                                )}

                                <div className="ride-safety-menu">
                                    <button type="button" className="ride-safety-toggle" onClick={() => setShowSafetyActions((prev) => !prev)}>
                                        <FaLifeRing />
                                        <span>{showSafetyActions ? "Hide support options" : "Support and Safety"}</span>
                                    </button>

                                    {showSafetyActions && (
                                        <div className="ride-safety-actions">
                                            <button type="button" className="ride-safety-btn sos" onClick={triggerSOS}>
                                                <FaExclamationTriangle />
                                                <span>SOS</span>
                                            </button>
                                            <button type="button" className="ride-safety-btn" onClick={shareTrip}>
                                                <FaShareAlt />
                                                <span>Share trip</span>
                                            </button>
                                            <button
                                                type="button"
                                                className="ride-safety-btn"
                                                onClick={contactRideSupport}
                                                disabled={isSupportSending}
                                            >
                                                <FaLifeRing />
                                                <span>{isSupportSending ? "Contacting..." : "Contact support"}</span>
                                            </button>
                                        </div>
                                    )}

                                    {supportStatus.message && (
                                        <p className={`trip-status ${supportStatus.type}`}>{supportStatus.message}</p>
                                    )}
                                </div>

                                <div className="ride-notification-panel">
                                    <div className="ride-notification-head">
                                        <h6>
                                            <FaBell />
                                            <span>Notification</span>
                                        </h6>
                                    </div>

                                    {notificationFeed[0] ? (
                                        <div className={`notification-item ${notificationFeed[0].kind}`}>
                                            <strong>{notificationFeed[0].title}</strong>
                                            {notificationFeed[0].loading ? <span className="ride-status-loader" aria-label="Ride status loading"></span> : null}
                                            <p>{notificationFeed[0].message}</p>
                                            <small>{new Date(notificationFeed[0].at).toLocaleTimeString()}</small>
                                        </div>
                                    ) : <p className="ride-notification-empty">No notification yet.</p>}
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {showRideForModal && (
                    <div className="ride-modal-overlay" role="presentation" onClick={() => setShowRideForModal(false)}>
                        <div className="ride-modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
                            <div className="ride-modal-head">
                                <h3>Choose a rider</h3>
                                <button type="button" onClick={() => setShowRideForModal(false)} aria-label="Close rider chooser">
                                    <FaTimes />
                                </button>
                            </div>

                            <button
                                type="button"
                                className={`rider-option ${rideFor === "me" ? "active" : ""}`}
                                onClick={() => setRideFor("me")}
                            >
                                Me
                            </button>

                            <button
                                type="button"
                                className={`rider-option ${rideFor === "other" ? "active" : ""}`}
                                onClick={() => setRideFor("other")}
                            >
                                Order ride for someone else
                            </button>

                            <button type="button" className="ride-modal-done" onClick={() => setShowRideForModal(false)}>
                                Done
                            </button>
                        </div>
                    </div>
                )}

                {showMapModal && (
                    <div className="ride-modal-overlay" role="presentation" onClick={() => setShowMapModal(false)}>
                        <div className="map-modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
                            <div className="map-modal-head">
                                <h3>Set {mapField === "from" ? "pickup" : "dropoff"} on map</h3>
                                <button type="button" onClick={() => setShowMapModal(false)} aria-label="Close map picker">
                                    <FaTimes />
                                </button>
                            </div>

                            <div className="map-search-row">
                                <div className="map-search-input-wrap">
                                    <FaSearch />
                                    <input
                                        type="text"
                                        placeholder="Search area, landmark, or full address"
                                        value={mapSearch}
                                        autoComplete="off"
                                        autoCorrect="off"
                                        spellCheck={false}
                                        onChange={(event) => setMapSearch(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key === "Enter") {
                                                event.preventDefault();
                                                fetchMapResults(mapSearch);
                                            }
                                        }}
                                    />
                                </div>

                                <button type="button" className="map-search-btn" onClick={() => fetchMapResults(mapSearch)} disabled={mapLoading}>
                                    {mapLoading ? "Searching..." : "Search"}
                                </button>
                            </div>

                            <div className="map-picker-shell">
                                <div className="map-picker-map">
                                    <MapContainer
                                        center={[mapCenter.lat, mapCenter.lon]}
                                        zoom={15}
                                        scrollWheelZoom
                                        zoomControl={false}
                                        whenCreated={(instance) => { mapRef.current = instance; }}
                                    >
                                        <TileLayer
                                            attribution='&copy; OpenStreetMap contributors'
                                            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                                        />
                                        <MapViewportSync
                                            center={mapCenter}
                                            onCenterMove={onMapCenterMove}
                                            onDragStateChange={setMapDragging}
                                        />
                                        <MapClickToCenter onCenterMove={onMapCenterMove} />
                                    </MapContainer>

                                    <div className={`map-center-pin ${mapDragging ? "dragging" : ""}`}>
                                        <FaMapMarkerAlt className="map-pin-icon" />
                                        <span className="map-pin-dot"></span>
                                    </div>

                                    <div className="map-zoom-controls" aria-label="Map zoom controls">
                                        <button type="button" onClick={() => changeMapZoom(1)} aria-label="Zoom in">+</button>
                                        <button type="button" onClick={() => changeMapZoom(-1)} aria-label="Zoom out">-</button>
                                    </div>

                                    <button type="button" className="map-gps-fab" onClick={setMapToCurrentLocation} disabled={mapLoading}>
                                        <FaCrosshairs />
                                        <span>{mapLoading ? "Locating..." : "My location"}</span>
                                    </button>
                                </div>

                                <div className="map-floating-card">
                                    <div className="map-floating-text">
                                        <p className="map-floating-label">{mapField === "from" ? "Pickup" : "Dropoff"} location</p>
                                        <p className="map-floating-address">{mapCenterLoading ? "Resolving address..." : mapCenterAddress}</p>
                                        {mapDragging && <small className="map-floating-hint">Drag map to refine pin</small>}
                                        {mapStatus.message && (
                                            <small className={`map-floating-status ${mapStatus.type}`}>{mapStatus.message}</small>
                                        )}
                                    </div>
                                    <div className="map-floating-actions">
                                        <button type="button" className="map-floating-btn ghost" onClick={setMapToCurrentLocation} disabled={mapLoading}>
                                            Use my location
                                        </button>
                                        <button
                                            type="button"
                                            className="map-floating-btn primary"
                                            onClick={confirmMapCenterSelection}
                                            disabled={mapCenterLoading}
                                        >
                                            Confirm {mapField === "from" ? "pickup" : "dropoff"}
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {mapResults.length > 0 && (
                                <ul className="map-results-list">
                                    {mapResults.map((item) => (
                                        <li key={item.id}>
                                            <button type="button" onClick={() => focusMapOnResult(item)}>
                                                <span>{item.displayName.split(",")[0]}</span>
                                                <small>{item.displayName}</small>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    </div>
                )}

            </div>



            <div className="feature-section">

                {featureCards.map((item) => (
                    <div className="feature-card" key={item.title}>
                        <FaCoins className="feature-icon" />
                        <h3>{item.title}</h3>
                        <p>{item.text}</p>
                    </div>
                ))}

            </div>

            
            <div className="about-container">

                <div className="about-left">

                    <h1>About us</h1>

                    <p>
                        SamCab is a city-first ride network focused on safe and dependable trips.
                        We connect riders to verified drivers with live trip tracking, clear fares,
                        and support that responds quickly when plans change.
                    </p>

                    <button className="read-btn">Read More</button>

                </div>


                <div className="about-right">
                    <img src={car} alt="car" loading="lazy" decoding="async" />
                </div>

            </div>


           

            <div className="safety-section">

                <div className="safety-left">

                    <h2>Help us keep you safe from scams</h2>

                    <p>
                        Never share OTP, UPI PIN, or card details with anyone.
                        Always verify your driver and vehicle details before boarding,
                        and use in-app support for any payment disputes.
                    </p>

                    <button className="learn-btn">Learn More</button>

                </div>


                <div className="safety-right">
                    <img src={safety} alt="safety" loading="lazy" decoding="async" />
                </div>

            </div>


            <div className="contact">

                <h1 className="contact-title">For More Details Contact us</h1>

                <div className="contact-container">

                  

                    <form className="contact-form" onSubmit={submitContact}>

                        <div className="name-row">

                            <div className="input-group">
                                <label>First Name</label>
                                <input type="text" name="firstName" value={contactForm.firstName} onChange={onChangeContact} />
                            </div>

                            <div className="input-group">
                                <label>Last Name</label>
                                <input type="text" name="lastName" value={contactForm.lastName} onChange={onChangeContact} />
                            </div>

                        </div>

                        <label>Email</label>
                        <input type="email" name="email" value={contactForm.email} onChange={onChangeContact} />

                        <label>Mobile Number</label>
                        <input type="text" name="mobile" value={contactForm.mobile} onChange={onChangeContact} />

                        <label>Comment or Message</label>
                        <textarea rows="5" name="message" value={contactForm.message} onChange={onChangeContact}></textarea>

                        {formStatus.message && (
                            <p className={`form-status ${formStatus.type}`}>{formStatus.message}</p>
                        )}

                        <button className="submit-btn" type="submit" disabled={isSending}>
                            {isSending ? "Sending..." : "Submit"}
                        </button>

                    </form>


                    

                    <div className="contact-info">

                        <p>
                            Need help with rides, account setup, or onboarding as a driver?
                            Our support team is available to guide you from your first booking
                            to daily operations.
                        </p>

                        <div className="info-item">
                            <FaMapMarkerAlt className="icon" />
                            <span>
                                Muktimangal Tenament, Near Ducati Show Room, Thaltej Cross
                                Road - Gandhinagar Highway, Ahmedabad - 380054
                            </span>
                        </div>

                        <div className="info-item">
                            <FaEnvelope className="icon" />
                            <span>Info@samcab.com</span>
                        </div>

                        <div className="info-item">
                            <FaPhone className="icon" />
                            <span>+91 8160082339</span>
                        </div>

                    </div>

                </div>

            </div>


            <Suspense fallback={null}>
                <SamCabBot />
            </Suspense>
        </div>
    )
}

export default Home
