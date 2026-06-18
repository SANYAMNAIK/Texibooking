import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { activateStoredSession, clearSession, getLoginPathForRole, getValidSession } from "../utils/authStorage";

const SESSION_EXPIRED_MESSAGE = "Session expired, please log in again.";

const SessionWatcher = () => {
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => {
    let timeoutId = null;

    const schedule = () => {
      if (timeoutId) clearTimeout(timeoutId);
      const session = activateStoredSession();
      if (!session?.token) return;

      const result = getValidSession({ preferredRole: session.role });
      if (result.reason === "expired") {
        clearSession({ reason: SESSION_EXPIRED_MESSAGE });
        navigate(getLoginPathForRole(session.role), {
          replace: true,
          state: { from: location, message: SESSION_EXPIRED_MESSAGE },
        });
        return;
      }

      if (result.expiresAt) {
        const delay = Math.max(1000, Number(result.expiresAt) - Date.now());
        timeoutId = setTimeout(schedule, delay);
      }
    };

    schedule();
    window.addEventListener("storage", schedule);

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      window.removeEventListener("storage", schedule);
    };
  }, [location, navigate]);

  return null;
};

export default SessionWatcher;
