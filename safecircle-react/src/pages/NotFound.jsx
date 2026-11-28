import { useNavigate } from "react-router-dom";

export default function NotFound() {
  const navigate = useNavigate();

  return (
    <div className="auth-page">
      <section className="card recovery-card">
        <h1>Page not found</h1>
        <p>Return to the safety center to continue.</p>
        <button type="button" className="btn-primary-action" onClick={() => navigate("/")}>
          Back to safety center
        </button>
      </section>
    </div>
  );
}
