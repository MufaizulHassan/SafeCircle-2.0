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
        <div className="auth-page">
          <section className="card recovery-card" role="alert">
            <h1>Something went wrong</h1>
            <p>Return to the safety center to try again.</p>
            <button type="button" className="btn-primary-action" onClick={this.handleReload}>
              Back to safety center
            </button>
            {import.meta.env.DEV && this.state.error && (
              <pre>{this.state.error.toString()}</pre>
            )}
          </section>
        </div>
      );
    }
    return this.props.children;
  }
}
