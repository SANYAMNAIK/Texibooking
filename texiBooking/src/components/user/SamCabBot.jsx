import React, { useEffect, useMemo, useRef, useState } from "react";
import axios from "axios";
import { FaComments, FaEdit, FaPaperPlane, FaRegTrashAlt, FaTaxi, FaThumbtack, FaTimes } from "react-icons/fa";
import "../../css/SamCabBot.css";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:3003";

const buildMessage = (role, text, quickReplies = [], estimate = null) => ({
  id: `${role}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  role,
  text,
  quickReplies,
  estimate,
});

const toUiMessage = (msg) => buildMessage(
  msg?.role === "user" ? "user" : "bot",
  msg?.text || "",
  Array.isArray(msg?.quickReplies) ? msg.quickReplies : [],
  msg?.estimate || null
);

const SamCabBot = () => {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState("");
  const [messages, setMessages] = useState([
    buildMessage(
      "bot",
      "Hi, I am Sam Cab. I can help only with cab booking, fare guidance, ETA, payment, cancellation, and live ride support.",
      ["Book a cab now", "Fare estimate help", "Show my live ride"]
    ),
  ]);

  const feedRef = useRef(null);

  useEffect(() => {
    if (!feedRef.current) return;
    feedRef.current.scrollTop = feedRef.current.scrollHeight;
  }, [messages, loading, open]);

  const token = useMemo(() => localStorage.getItem("token"), [open]);
  const role = useMemo(() => localStorage.getItem("role"), [open]);

  const authHeaders = useMemo(() => ({
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
  }), [token]);

  const loadSessions = async (preferredSessionId = "") => {
    if (!token || role !== "user") return;

    try {
      setHistoryLoading(true);
      const response = await axios.get(`${API_BASE_URL}/api/v1/user/chatbot/sessions`, {
        headers: authHeaders,
      });

      const rows = Array.isArray(response.data?.sessions) ? response.data.sessions : [];
      setSessions(rows);

      if (!rows.length) {
        const created = await axios.post(`${API_BASE_URL}/api/v1/user/chatbot/sessions`, {}, {
          headers: authHeaders,
        });
        const fresh = created.data?.session;
        if (fresh?.id) {
          setActiveSessionId(fresh.id);
          setMessages((fresh.messages || []).map(toUiMessage));
          setSessions([fresh]);
        }
        return;
      }

      const selectedId = preferredSessionId || activeSessionId;
      const selected = selectedId ? rows.find((r) => r.id === selectedId) : null;
      const target = selected || rows[0];
      if (!target?.id) return;
      setActiveSessionId(target.id);

      const detail = await axios.get(`${API_BASE_URL}/api/v1/user/chatbot/sessions/${target.id}`, {
        headers: authHeaders,
      });
      const detailSession = detail.data?.session;
      if (detailSession?.messages) {
        setMessages(detailSession.messages.map(toUiMessage));
      }
    } catch {
      // Keep local default when API is not available.
    } finally {
      setHistoryLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    loadSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, token, role]);

  const openSession = async (sessionId) => {
    if (!sessionId || !token || role !== "user") return;
    try {
      setHistoryLoading(true);
      const response = await axios.get(`${API_BASE_URL}/api/v1/user/chatbot/sessions/${sessionId}`, {
        headers: authHeaders,
      });
      const session = response.data?.session;
      if (session?.id) {
        setActiveSessionId(session.id);
        setMessages((session.messages || []).map(toUiMessage));
      }
    } catch {
      // silent
    } finally {
      setHistoryLoading(false);
    }
  };

  const startNewChat = async () => {
    if (!token || role !== "user") {
      setMessages([
        buildMessage(
          "bot",
          "Hi, I am Sam Cab. I can help only with cab booking, fare guidance, ETA, payment, cancellation, and live ride support.",
          ["Book a cab now", "Fare estimate help", "Show my live ride"]
        ),
      ]);
      setActiveSessionId("");
      return;
    }

    try {
      setHistoryLoading(true);
      const created = await axios.post(`${API_BASE_URL}/api/v1/user/chatbot/sessions`, {}, {
        headers: authHeaders,
      });
      const fresh = created.data?.session;
      if (fresh?.id) {
        setActiveSessionId(fresh.id);
        setMessages((fresh.messages || []).map(toUiMessage));
        await loadSessions(fresh.id);
      }
    } catch {
      // silent
    } finally {
      setHistoryLoading(false);
    }
  };

  const pushBot = (text, quickReplies = [], estimate = null) => {
    setMessages((prev) => [...prev, buildMessage("bot", text, quickReplies, estimate)]);
  };

  const sendMessage = async (rawText) => {
    const text = String(rawText || "").trim();
    if (!text || loading) return;

    setMessages((prev) => [...prev, buildMessage("user", text)]);
    setInput("");

    if (!token || role !== "user") {
      pushBot(
        "Please login as user to use full Sam Cab booking assistance. I can still guide basic booking steps from Home.",
        ["How to book a cab", "Fare estimate help", "Payment options"]
      );
      return;
    }

    try {
      setLoading(true);
      const response = await axios.post(
        `${API_BASE_URL}/api/v1/user/chatbot/message`,
        { message: text, sessionId: activeSessionId || null },
        {
          headers: authHeaders,
        }
      );

      const reply = response.data?.reply || "I can help with booking, fare, ETA, and ride support.";
      const quickReplies = Array.isArray(response.data?.quickReplies) ? response.data.quickReplies.slice(0, 4) : [];
      const estimate = response.data?.estimate || null;
      pushBot(reply, quickReplies, estimate);
      if (response.data?.sessionId) {
        setActiveSessionId(response.data.sessionId);
      }
      await loadSessions(response.data?.sessionId || activeSessionId);
    } catch (error) {
      pushBot(
        error?.response?.data?.message || "Sam Cab is temporarily unavailable. Please try again.",
        ["Book a cab now", "Fare estimate help", "Show my live ride"]
      );
    } finally {
      setLoading(false);
    }
  };

  const renameSession = async (sessionId, currentTitle) => {
    if (!sessionId || !token || role !== "user") return;
    const nextTitle = window.prompt("Rename chat", currentTitle || "New chat");
    if (!nextTitle || !nextTitle.trim()) return;

    try {
      setHistoryLoading(true);
      await axios.patch(`${API_BASE_URL}/api/v1/user/chatbot/sessions/${sessionId}`, {
        title: nextTitle.trim(),
      }, { headers: authHeaders });
      await loadSessions(activeSessionId || sessionId);
    } catch {
      // silent
    } finally {
      setHistoryLoading(false);
    }
  };

  const togglePinSession = async (sessionId, isPinned) => {
    if (!sessionId || !token || role !== "user") return;
    try {
      setHistoryLoading(true);
      await axios.patch(`${API_BASE_URL}/api/v1/user/chatbot/sessions/${sessionId}/pin`, {
        isPinned: !isPinned,
      }, { headers: authHeaders });
      await loadSessions(activeSessionId || sessionId);
    } catch {
      // silent
    } finally {
      setHistoryLoading(false);
    }
  };

  const deleteSession = async (sessionId) => {
    if (!sessionId || !token || role !== "user") return;
    if (!window.confirm("Delete this chat?")) return;

    try {
      setHistoryLoading(true);
      await axios.delete(`${API_BASE_URL}/api/v1/user/chatbot/sessions/${sessionId}`, {
        headers: authHeaders,
      });

      if (activeSessionId === sessionId) {
        setActiveSessionId("");
      }

      await loadSessions();
    } catch {
      // silent
    } finally {
      setHistoryLoading(false);
    }
  };

  return (
    <>
      <button className="samcab-launcher" type="button" onClick={() => setOpen((prev) => !prev)} aria-label="Open Sam Cab chatbot">
        <FaComments />
        <span>Sam Cab</span>
      </button>

      {open && (
        <section className="samcab-panel" aria-label="Sam Cab chatbot">
          <header className="samcab-header">
            <div className="samcab-title-wrap">
              <span className="samcab-brand"><FaTaxi /></span>
              <div>
                <h4>Sam Cab</h4>
                <p>Cab booking assistant</p>
              </div>
            </div>
            <button className="samcab-close" type="button" onClick={() => setOpen(false)} aria-label="Close Sam Cab chatbot">
              <FaTimes />
            </button>
          </header>

          <div className="samcab-history-bar">
            <button type="button" className="samcab-new-chat" onClick={startNewChat} disabled={historyLoading}>New chat</button>
            <div className="samcab-history-scroll">
              {sessions.slice(0, 8).map((s) => (
                <div key={s.id} className={`samcab-history-item ${activeSessionId === s.id ? "active" : ""}`}>
                  <button
                    type="button"
                    className="samcab-history-main"
                    onClick={() => openSession(s.id)}
                    disabled={historyLoading}
                    title={s.title || "Chat"}
                  >
                    {s.isPinned ? "PIN " : ""}{s.title || "Chat"}
                  </button>
                  <div className="samcab-history-actions">
                    <button type="button" onClick={() => togglePinSession(s.id, !!s.isPinned)} disabled={historyLoading} title={s.isPinned ? "Unpin" : "Pin"}>
                      <FaThumbtack />
                    </button>
                    <button type="button" onClick={() => renameSession(s.id, s.title)} disabled={historyLoading} title="Rename">
                      <FaEdit />
                    </button>
                    <button type="button" onClick={() => deleteSession(s.id)} disabled={historyLoading} title="Delete">
                      <FaRegTrashAlt />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="samcab-feed" ref={feedRef}>
            {messages.map((msg) => (
              <article key={msg.id} className={`samcab-msg ${msg.role}`}>
                <p>{msg.text}</p>
                {msg.role === "bot" && msg.estimate && (
                  <div className="samcab-estimate">
                    <div className="samcab-estimate-row">
                      <span>Distance</span>
                      <strong>{msg.estimate.distanceKm} km</strong>
                    </div>
                    <div className="samcab-estimate-row">
                      <span>Duration</span>
                      <strong>{msg.estimate.durationMinutes} min</strong>
                    </div>
                    <div className="samcab-estimate-row">
                      <span>Recommended</span>
                      <strong>{msg.estimate.recommendedVehicle}</strong>
                    </div>
                    <div className="samcab-fare-list">
                      {(msg.estimate.fareByVehicle || []).slice(0, 4).map((vehicle) => (
                        <div key={`${msg.id}-${vehicle.id}`} className="samcab-fare-item">
                          <span>{vehicle.name}</span>
                          <span>ETA {vehicle.etaMinutes}m</span>
                          <strong>INR {vehicle.fare}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {msg.role === "bot" && Array.isArray(msg.quickReplies) && msg.quickReplies.length > 0 && (
                  <div className="samcab-chips">
                    {msg.quickReplies.map((chip) => (
                      <button key={`${msg.id}-${chip}`} type="button" onClick={() => sendMessage(chip)} disabled={loading}>
                        {chip}
                      </button>
                    ))}
                  </div>
                )}
              </article>
            ))}
            {loading && (
              <article className="samcab-msg bot">
                <p>Sam Cab is typing...</p>
              </article>
            )}
          </div>

          <form
            className="samcab-input-row"
            onSubmit={(event) => {
              event.preventDefault();
              sendMessage(input);
            }}
          >
            <input
              type="text"
              placeholder="Ask about booking, fare, ETA, payment..."
              value={input}
              onChange={(event) => setInput(event.target.value)}
              maxLength={280}
            />
            <button type="submit" disabled={!input.trim() || loading} aria-label="Send message">
              <FaPaperPlane />
            </button>
          </form>
        </section>
      )}
    </>
  );
};

export default SamCabBot;
