import { useState } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useDispatch } from "react-redux";
import api from "../api/axios";
import { setAuth } from "../redux/slices/authSlice";
import ContactVerification from "../components/ContactVerification";
import { contactErrors, emailError, nameError, normalizeEmail, normalizeMobile, passwordError } from "../auth/rules.mjs";

const accountFields = [
  ["name", "Full name", "text", "name", 100],
  ["email", "Email address", "email", "email", 254],
  ["phone", "Indian mobile number", "tel", "tel", 30],
  ["password", "Password", "password", "new-password", 256],
  ["confirmPassword", "Confirm password", "password", "new-password", 256],
];

export default function Signup() {
  const [form, setForm] = useState({ name: "", email: "", phone: "", password: "", confirmPassword: "", termsAccepted: false });
  const [contacts, setContacts] = useState([{ name: "", phone: "" }, { name: "", phone: "" }]);
  const [proof, setProof] = useState();
  const [verificationTarget, setVerificationTarget] = useState("");
  const [touched, setTouched] = useState({});
  const [remoteErrors, setRemoteErrors] = useState({});
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const dispatch = useDispatch();
  const navigate = useNavigate();

  const activeContacts = contacts.map((contact, index) => ({ ...contact, index }))
    .filter((contact) => contact.name.trim() || contact.phone.trim());
  const email = normalizeEmail(form.email);
  const phone = normalizeMobile(form.phone);
  const verificationKey = `${email}|${phone}`;
  const errors = {
    name: nameError(form.name),
    email: emailError(form.email),
    phone: phone ? "" : "Enter a valid Indian mobile number.",
    password: passwordError(form.password, form),
    confirmPassword: form.confirmPassword && form.confirmPassword === form.password ? "" : "Passwords must match.",
    termsAccepted: form.termsAccepted ? "" : "Accept the terms to continue.",
  };
  for (const [field, message] of Object.entries(contactErrors(activeContacts, form.phone))) {
    const [, index, property] = field.split(".");
    errors[`contact-${activeContacts[index].index}-${property}`] = message;
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    setSubmitted(true);
    setError("");
    setRemoteErrors({});
    if (Object.values(errors).some(Boolean)) {
      const first = Object.keys(errors).find((field) => errors[field]);
      document.getElementById(`signup-${first}`)?.focus();
      return;
    }
    if (!proof?.challengeId || proof.key !== verificationKey) {
      setError("Verify your email and mobile before creating your account.");
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.post("/auth/signup", {
        ...form, trustedContacts: activeContacts.map(({ name, phone: number }) => ({ name, phone: number })),
        challengeId: proof.challengeId,
      });
      dispatch(setAuth({ token: data.token, user: data.user }));
      navigate("/");
    } catch (failure) {
      const response = failure.response?.data;
      const fields = {};
      for (const { field, message } of response?.errors || []) {
        const [, index, property] = field.split(".");
        const contact = index === undefined ? undefined : activeContacts[Number(index)];
        fields[contact ? `contact-${contact.index}-${property}` : field] = message;
      }
      setRemoteErrors(fields);
      setError(response?.message || "Your account could not be created. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const fieldError = (field) => remoteErrors[field] || ((submitted || touched[field]) ? errors[field] : "");
  const input = (field, label, type, autoComplete, maxLength, value, update, required = true) => {
    const id = `signup-${field}`;
    const errorMessage = fieldError(field);
    return (
      <div className="auth-field" key={field}>
        <label htmlFor={id}>{label}</label>
        <input id={id} type={type} className="auth-input" autoComplete={autoComplete} maxLength={maxLength} value={value}
          required={required} aria-invalid={Boolean(errorMessage)}
          aria-describedby={errorMessage ? `${id}-error` : field === "password" ? "signup-password-hint" : undefined}
          onBlur={() => setTouched({ ...touched, [field]: true })}
          onChange={(event) => { update(event.target.value); setRemoteErrors({}); }}
        />
        {field === "password" && <small id="signup-password-hint">Use a unique passphrase of at least 15 characters.</small>}
        {errorMessage && <small className="auth-field-error" id={`${id}-error`}>{errorMessage}</small>}
      </div>
    );
  };

  return (
    <div className="auth-page auth-page--signup">
      <form className="auth-card auth-card--wide" onSubmit={handleSubmit} noValidate>
        <header className="auth-heading">
          <h1 className="auth-title">Create an account</h1>
          <p className="auth-subtitle">Set up your SafeCircle account and verify your contact details.</p>
        </header>
        {error && <div className="auth-error-banner" role="alert">{error}</div>}
        <section className="auth-form-section">
          <h2 className="auth-section-heading">Account details</h2>
          <div className="auth-registration-grid">
            {accountFields.map(([field, label, type, autocomplete, max]) =>
              input(field, label, type, autocomplete, max, form[field], (value) => setForm({ ...form, [field]: value })))}
          </div>
        </section>
        {verificationTarget === verificationKey && email && phone ? (
          <ContactVerification key={verificationKey} email={email} phone={phone}
            onVerified={(challengeId) => setProof({ key: verificationKey, challengeId })} />
        ) : (
          <section className="auth-verification">
            <h2 className="auth-section-heading">Contact verification</h2>
            <p>Verify your email and mobile before creating your account.</p>
            <button type="button" className="auth-secondary-btn" onClick={() => {
              setTouched((current) => ({ ...current, email: true, phone: true }));
              if (!errors.email && !errors.phone) {
                setProof(undefined);
                setVerificationTarget(verificationKey);
              } else document.getElementById(errors.email ? "signup-email" : "signup-phone")?.focus();
            }}>Verify email and mobile</button>
          </section>
        )}
        <section className="auth-form-section">
          <h2 className="auth-section-heading">Emergency contacts <small>(optional)</small></h2>
          <div className="auth-registration-grid">
            {contacts.flatMap((contact, index) => ["name", "phone"].map((field) => input(
              `contact-${index}-${field}`, `Contact ${index + 1} ${field === "name" ? "name" : "mobile number"}`,
              field === "name" ? "text" : "tel", "off", field === "name" ? 100 : 30, contact[field],
              (value) => setContacts((current) => current.map((item, position) => position === index ? { ...item, [field]: value } : item)),
              false,
            )))}
          </div>
        </section>
        <details className="auth-terms">
          <summary>Read the SafeCircle terms and safety guidelines</summary>
          <p>Use SafeCircle for genuine safety needs. Use your own email and mobile, and add only contacts who have agreed to be listed.
            Starting an SOS can share your location with responders and request recording permissions.</p>
        </details>
        <label className="auth-terms-label" htmlFor="signup-termsAccepted">
          <input id="signup-termsAccepted" type="checkbox" required checked={form.termsAccepted}
            aria-invalid={Boolean(fieldError("termsAccepted"))} aria-describedby={fieldError("termsAccepted") ? "signup-terms-error" : undefined}
            onChange={(event) => setForm({ ...form, termsAccepted: event.target.checked })} />
          I accept the SafeCircle terms and safety guidelines.
        </label>
        {fieldError("termsAccepted") && <p id="signup-terms-error" className="auth-field-error">{fieldError("termsAccepted")}</p>}
        <button className="auth-submit-btn" type="submit" disabled={loading}>{loading ? "Creating account…" : "Create account"}</button>
        <p className="auth-footer-text">Already have an account? <Link to="/login" className="auth-accent-link">Sign in</Link></p>
        <p className="auth-footer-text">Need immediate emergency help in India? <a href="tel:112" className="auth-accent-link">Call 112</a>.</p>
      </form>
    </div>
  );
}
