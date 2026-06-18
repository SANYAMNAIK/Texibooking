import React, { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const eventLabel = (type) => {
  if (type === "ride_request") return "New ride request";
  if (type === "ride_cancelled") return "Ride cancelled";
  if (type === "ride_unavailable") return "Ride unavailable";
  return type || "Notification";
};

const VendorNotifications = () => {
  const [feed, setFeed] = useState([]);
  const [socketError, setSocketError] = useState("");
  const socketRef = useRef(null);
  const token = localStorage.getItem("token");

  useEffect(() => {
    if (!token) return;
    const socket = io(API_BASE_URL, {
      auth: { token },
      transports: ["polling", "websocket"],
    });
    socketRef.current = socket;

    socket.on("connect_error", (err) => setSocketError(err.message || "Socket error"));

    const push = (type, payload) => {
      setFeed((prev) => [{ id: `${Date.now()}-${Math.random()}`, type, payload, ts: Date.now() }, ...prev].slice(0, 50));
    };

    socket.on("ride_request", (payload) => push("ride_request", payload));
    socket.on("ride_cancelled", (payload) => push("ride_cancelled", payload));
    socket.on("ride_unavailable", (payload) => push("ride_unavailable", payload));

    return () => socket.disconnect();
  }, [token]);

  return (
    <div className="vendor-panel-split vendor-notify-shell">
      <div className="vendor-card vendor-notify">
        <div className="vendor-notify-head">
          <h3>Notifications</h3>
        </div>
        <p className="vendor-muted">Real-time alerts for ride requests and availability changes.</p>
        {socketError && <div className="vendor-muted vendor-notify-error">{socketError}</div>}

        <div className="vendor-list vendor-notify-list">
          {feed.length === 0 && <div className="vendor-muted vendor-notify-empty">No notifications yet.</div>}
          {feed.map((item) => (
            <div key={item.id} className="vendor-list-item vendor-notify-item">
              <div>
                <strong>{eventLabel(item.type)}</strong>
                <div className="vendor-muted">{new Date(item.ts).toLocaleTimeString()}</div>
                {item.payload?.bookingId && <div className="vendor-muted">Booking: {item.payload.bookingId}</div>}
                {item.payload?.pickup && <div className="vendor-muted">Pickup: {item.payload.pickup?.lat}, {item.payload.pickup?.lon}</div>}
              </div>
              <span className="vendor-badge vendor-notify-type">{item.type}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default VendorNotifications;
