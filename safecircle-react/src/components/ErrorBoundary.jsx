// safecircle-react/src/components/ErrorBoundary.jsx
// Phase 3: Global error boundary — catches render errors that would otherwise
// crash the entire app and show users a blank white screen.

import { Component } from "react";

export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    console.error("SafeCircle ErrorBoundary caught:", error, info);
  }

  handleReload = () => {
    this.setState({ hasError: false, error: null });
    window.location.href = "/";
  };

  render() {
    if (this.state.hasError) {
      return (
        <div style={{
          minHeight: "100vh",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "#06080f",
          color: "#fff",
          fontFamily: "Inter, sans-serif",
          padding: "2rem",
          textAlign: "center",
        }}>
          <div style={{ fontSize: "3rem", marginBottom: "1rem" }}>🛡️</div>
          <h1 style={{ color: "#ef4444", marginBottom: "0.5rem" }}>Something went wrong</h1>
          <p style={{ color: "#94a3b8", marginBottom: "2rem", maxWidth: "400px" }}>
            SafeCircle encountered an unexpected error. Your safety data is not affected.
          </p>
          <button
            onClick={this.handleReload}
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
            Return to Safety Dashboard
          </button>
          {import.meta.env.DEV && this.state.error && (
            <pre style={{
              marginTop: "2rem",
              background: "#1e293b",
              padding: "1rem",
              borderRadius: "8px",
              fontSize: "0.75rem",
              color: "#f87171",
              textAlign: "left",
              maxWidth: "600px",
              overflow: "auto",
            }}>
              {this.state.error.toString()}
            </pre>
          )}
        </div>
      );
    }
    return this.props.children;
  }
}
