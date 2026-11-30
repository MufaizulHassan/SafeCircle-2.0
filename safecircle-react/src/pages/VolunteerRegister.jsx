import { useEffect, useState } from "react";
import { useDispatch, useSelector } from "react-redux";
import { Link } from "react-router-dom";
import { apiFetch } from "../api/fetch";
import ContactVerification from "../components/ContactVerification";
import { normalizeMobile, nameError } from "../auth/rules.mjs";
import { setAuth } from "../redux/slices/authSlice";

export default function VolunteerRegister() {
  const { token, user } = useSelector((state) => state.auth);
  const dispatch = useDispatch();

  const [form, setForm] = useState({
    fullName: user?.name || "",
    phone: user?.phone || "",
    city: "",
    age: "",
    availability: "",
    transport: "No vehicle",
    languages: "",
    note: "",
    emergencyContactName: "",
    emergencyContactPhone: "",
    agree: false,
  });

  const [status, setStatus] = useState(user?.volunteerStatus || "none");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState({});
  const [account, setAccount] = useState(user);
  const mobile = normalizeMobile(form.phone);
  const verified = Boolean(mobile && normalizeMobile(account?.phone || "") === mobile && account?.emailVerifiedAt && account?.phoneVerifiedAt);

  useEffect(() => {
    const abort = new AbortController();
    apiFetch("/api/auth/profile", { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal })
      .then((res) => res.json()).then((data) => {
        if (abort.signal.aborted || !data.success) return;
        setAccount(data.user);
        setStatus(data.user.volunteerStatus);
      }).catch(() => {});
    return () => abort.abort();
  }, [token]);

  const handleChange = (e) => {
    const { name, value, type, checked } = e.target;
    setForm({ ...form, [name]: type === "checkbox" ? checked : value });
    setErrors({ ...errors, [name]: "" });
  };

  const saveContact = (_challenge, data) => {
    if (!data) return;
    const details = { phone: data.phone, emailVerifiedAt: data.emailVerifiedAt, phoneVerifiedAt: data.phoneVerifiedAt };
    setAccount({ ...account, ...details });
    setForm((current) => ({ ...current, phone: data.phone }));
    dispatch(setAuth({ token, user: { ...user, ...details } }));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMessage("");
    if (!form.agree) return setMessage("Please agree to the SafeCircle community guidelines");
    if (!verified) return setMessage("Verify your email and mobile before applying.");
    const invalid = {
      fullName: nameError(form.fullName),
      emergencyContactName: nameError(form.emergencyContactName),
      emergencyContactPhone: !normalizeMobile(form.emergencyContactPhone)
        ? "Enter a valid Indian mobile number."
        : normalizeMobile(form.emergencyContactPhone) === mobile ? "Use a number other than your own." : "",
    };
    setErrors(invalid);
    if (Object.values(invalid).some(Boolean)) return;

    setLoading(true);
    try {
      const application = { ...form };
      delete application.phone;
      const res = await apiFetch("/api/auth/apply-volunteer", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify(application),
      });
      const data = await res.json();
      if (data.success) {
        setStatus("pending");
        setMessage("✅ Application submitted! Admin will review it shortly.");
      } else {
        setErrors(Object.fromEntries((data.errors || []).map(({ field, message: reason }) => [field, reason])));
        setMessage(data.message || "Submission failed");
      }
    } catch {
      setMessage("⚠️ Something went wrong while submitting application");
    } finally {
      setLoading(false);
    }
  };

  if (user?.role === "volunteer" || user?.role === "admin") {
    return (
      <div className="home-page vr-page">
        <div className="card vr-status-card vr-status-card--approved">
          <div className="vr-status-icon">🛡️</div>
          <h2>Verified Community Volunteer</h2>
          <p className="vr-status-desc">
            You are an active, certified responder in the SafeCircle Network.
          </p>
          <div className="vr-status-pill vr-status-pill--active">
            <span className="status-dot-active"></span> READY FOR DISPATCH
          </div>
          <div className="vr-actions-row">
            <Link to="/volunteer-dashboard" className="btn-primary-action">
              ⚡ Open Volunteer Command
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (status === "pending") {
    return (
      <div className="home-page vr-page">
        <div className="card vr-status-card vr-status-card--pending">
          <div className="vr-status-icon">⏳</div>
          <h2>Application Under Review</h2>
          <p className="vr-status-desc">
            Thank you for stepping up to protect your community. Our administrative team is
            reviewing your application and will arrange an in-person identity check.
          </p>
          <div className="vr-review-timeline">
            <div className="timeline-step completed">
              <span className="timeline-dot"></span>
              <span className="timeline-label">Application Received</span>
            </div>
            <div className="timeline-step active">
              <span className="timeline-dot"></span>
              <span className="timeline-label">ID & Details Verification</span>
            </div>
            <div className="timeline-step">
              <span className="timeline-dot"></span>
              <span className="timeline-label">Dispatched to Network</span>
            </div>
          </div>
          <p className="status-note" style={{ marginTop: "16px" }}>
            You will receive notification once your profile is verified.
          </p>
          {!verified && <Link className="auth-accent-link" to="/profile">Verify your account email and mobile</Link>}
        </div>
      </div>
    );
  }

  return (
    <div className="home-page vr-page">
      {/* Onboarding Header */}
      <div className="card vr-header-card">
        <div className="vr-header-flex">
          <h1 className="vr-title">Apply to volunteer</h1>
          <p className="vr-subtitle">
            Verify your contact details and tell us how you can help respond to nearby alerts.
          </p>
        </div>
      </div>

      {/* Main Registration Form */}
      <div className="card vr-form-card">
        <form className="vr-form" onSubmit={handleSubmit}>
          {message && (
            <div
              className={`form-feedback-banner ${
                message.startsWith("✅") ? "feedback-success" : "feedback-error"
              }`}
            >
              {message}
            </div>
          )}

          {/* Section 1: Basic Identity & Contact */}
          <div className="vr-section">
            <div>
              <h2>Contact details</h2>
              <p>Both contact channels must be verified before you apply.</p>
            </div>

            <div className="vr-grid-2">
              <div className="form-group">
                <label htmlFor="vr-name">Full Legal Name *</label>
                <input
                  id="vr-name"
                  name="fullName"
                  value={form.fullName}
                  onChange={handleChange}
                  placeholder="e.g. Priya Sharma"
                  maxLength={100}
                  aria-invalid={Boolean(errors.fullName)}
                  aria-describedby={errors.fullName ? "vr-name-error" : undefined}
                  required
                />
                {errors.fullName && <small id="vr-name-error" className="auth-field-error">{errors.fullName}</small>}
              </div>

              <div className="form-group">
                <label htmlFor="vr-phone">Mobile Phone *</label>
                <input
                  id="vr-phone"
                  name="phone"
                  value={form.phone}
                  onChange={handleChange}
                  type="tel"
                  maxLength={30}
                  placeholder="10-digit primary number"
                  required
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="vr-email">Account email</label>
              <input
                id="vr-email"
                name="email"
                type="email"
                value={account?.email || ""}
                readOnly
                placeholder="you@example.com"
                required
              />

            </div>
            {verified ? <p className="auth-check-status" role="status">Email and mobile verified</p> : (
              <ContactVerification key={mobile} email={account?.email || ""} phone={mobile} account onVerified={saveContact} />
            )}
          </div>

          {/* Section 2: Deployment & Logistics */}
          <div className="vr-section">
            <h2>Location and availability</h2>

            <div className="vr-grid-3">
              <div className="form-group">
                <label htmlFor="vr-city">City / Neighborhood *</label>
                <input
                  id="vr-city"
                  name="city"
                  value={form.city}
                  onChange={handleChange}
                  placeholder="e.g. South Delhi / Saket"
                  required
                />
              </div>

              <div className="form-group">
                <label htmlFor="vr-age">Age</label>
                <input
                  id="vr-age"
                  name="age"
                  type="number"
                  min="18"
                  max="120"
                  value={form.age}
                  onChange={handleChange}
                  placeholder="e.g. 24"
                />
              </div>

              <div className="form-group">
                <label htmlFor="vr-avail">Availability *</label>
                <select
                  id="vr-avail"
                  name="availability"
                  value={form.availability}
                  onChange={handleChange}
                  required
                >
                  <option value="">Select availability</option>
                  <option value="Weekdays">Weekdays</option>
                  <option value="Weekends">Weekends</option>
                  <option value="Evenings">Evenings</option>
                  <option value="Anytime">Anytime / On-Demand</option>
                </select>
              </div>
            </div>

            <div className="vr-grid-2">
              <div className="form-group">
                <label htmlFor="vr-transport">Primary Transport</label>
                <select
                  id="vr-transport"
                  name="transport"
                  value={form.transport}
                  onChange={handleChange}
                >
                  <option value="No vehicle">No vehicle (Foot patrol)</option>
                  <option value="Bike">Two-Wheeler / Bike</option>
                  <option value="Car">Four-Wheeler / Car</option>
                  <option value="Public transport">Public transit</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="vr-lang">Spoken Languages</label>
                <input
                  id="vr-lang"
                  name="languages"
                  value={form.languages}
                  onChange={handleChange}
                  placeholder="e.g. Hindi, English, Punjabi"
                />
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="vr-note">Relevant Experience or Skills (Optional)</label>
              <textarea
                id="vr-note"
                name="note"
                value={form.note}
                onChange={handleChange}
                rows={2}
                placeholder="First aid certification, martial arts, security experience, or community background..."
              ></textarea>
            </div>
          </div>

          {/* Section 3: Emergency Contacts & ID */}
          <div className="vr-section">
            <h2>Emergency contact</h2>

            <div className="vr-grid-2">
              <div className="form-group">
                <label htmlFor="vr-ec-name">Volunteer Emergency Contact Name</label>
                <input
                  id="vr-ec-name"
                  name="emergencyContactName"
                  value={form.emergencyContactName}
                  onChange={handleChange}
                  placeholder="Guardian / Family contact"
                  maxLength={100}
                  aria-invalid={Boolean(errors.emergencyContactName)}
                  aria-describedby={errors.emergencyContactName ? "vr-contact-name-error" : undefined}
                  required
                />
                {errors.emergencyContactName && <small id="vr-contact-name-error" className="auth-field-error">{errors.emergencyContactName}</small>}
              </div>

              <div className="form-group">
                <label htmlFor="vr-ec-phone">Volunteer Emergency Contact Phone</label>
                <input
                  id="vr-ec-phone"
                  name="emergencyContactPhone"
                  value={form.emergencyContactPhone}
                  onChange={handleChange}
                  placeholder="10-digit mobile number"
                  type="tel"
                  maxLength={30}
                  aria-invalid={Boolean(errors.emergencyContactPhone)}
                  aria-describedby={errors.emergencyContactPhone ? "vr-contact-phone-error" : undefined}
                  required
                />
                {errors.emergencyContactPhone && <small id="vr-contact-phone-error" className="auth-field-error">{errors.emergencyContactPhone}</small>}
              </div>
            </div>

            <p>A reviewer will check your identity in person before granting responder access. Keep your ID number and images private.</p>
          </div>

          {/* Guidelines Agreement */}
          <div className="vr-agreement-box">
            <label className="auth-checkbox">
              <input
                type="checkbox"
                name="agree"
                checked={form.agree}
                onChange={handleChange}
                required
              />
              <span>
                I understand that SafeCircle volunteers act as responsible community responders,
                pledge to prioritize victim safety, and agree to follow SafeCircle emergency protocols.
              </span>
            </label>
          </div>

          <button type="submit" className="btn-primary-action vr-submit-btn" disabled={loading}>
            {loading ? "Submitting Application..." : "🤝 Submit Volunteer Application"}
          </button>
        </form>
      </div>

      {/* Process Explainer */}
      <div className="card vr-process-card">
        <h3>What Happens Next</h3>
        <div className="vr-process-grid">
          <div className="vr-process-step">
            <div className="step-badge">1</div>
            <h4>Administrative Review</h4>
            <p>Our safety coordinators review your submitted credentials and contact details.</p>
          </div>
          <div className="vr-process-step">
            <div className="step-badge">2</div>
            <h4>Network Authorization</h4>
            <p>Once approved, your account receives volunteer credentials and command console access.</p>
          </div>
          <div className="vr-process-step">
            <div className="step-badge">3</div>
            <h4>Active Dispatch</h4>
            <p>Toggle your status online whenever you are ready to receive real-time neighborhood alerts.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
