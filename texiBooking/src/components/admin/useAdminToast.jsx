/* eslint-disable react-refresh/only-export-components */
import { useCallback, useState } from "react";

export const useAdminToast = () => {
  const [toasts, setToasts] = useState([]);

  const showToast = useCallback((message, type = "info") => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    setToasts((prev) => [...prev, { id, message, type }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
  }, []);

  const dismissToast = useCallback((id) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, showToast, dismissToast };
};

export const ToastStack = ({ toasts, onDismiss }) => (
  <div className="toast-stack">
    {toasts.map((toast) => (
      <div key={toast.id} className={`toast ${toast.type}`}>
        <span>{toast.message}</span>
        <button type="button" onClick={() => onDismiss(toast.id)}>×</button>
      </div>
    ))}
  </div>
);
