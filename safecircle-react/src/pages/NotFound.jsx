// safecircle-react/src/pages/NotFound.jsx
import { useNavigate } from "react-router-dom";

export default function NotFound() {
  const navigate = useNavigate();
  return (
    <div style={{
      minHeight: "80vh",
      display: "flex",
      flexDirection: "column",
      alignItems: "center",
      justifyContent: "center",
      background: "#06080f",
      color: "#fff",
      fontFamily: "Inter, sans-serif",
      textAlign: "center",
      padding: "2rem",
    }}>
      <div style={{ fontSize: "4rem", marginBottom: "1rem" }}>🛡️</div>
      <h1 style={{ fontSize: "2rem", marginBottom: "0.5rem" }}>404 — Page Not Found</h1>
      <p style={{ color: "#94a3b8", marginBottom: "2rem" }}>
        This page doesn't exist. You're still safe.
      </p>
      <button
        onClick={() => navigate("/")}
        style={{
          background: "#ef4444",
          color: "#fff",
          border: "none",
          borderRadius: "8px",
          padding: "0.75rem 2rem",
          fontSize: "1rem",
          cursor: "pointer",
          fontWeight: "600",
        }}
      >
        Back to SafeCircle
      </button>
    </div>
  );
}
