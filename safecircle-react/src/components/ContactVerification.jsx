import { useEffect, useId, useRef, useState } from "react";
import api from "../api/axios";
import { emailError, normalizeMobile } from "../auth/rules.mjs";
import { mountTurnstile } from "../auth/verification.mjs";

const channels = [
  { id: "email", title: "Email code", destination: "your email" },
  { id: "sms", title: "SMS code", destination: "your mobile" },
];

export default function ContactVerification({ email, phone, account = false, onVerified }) {
  const uid = useId();
  const captcha = useRef(null);
  const widget = useRef();
  const [captchaToken, setCaptchaToken] = useState("");
  const [challenge, setChallenge] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [codes, setCodes] = useState({});
  const [checks, setChecks] = useState({});
  const [cooldowns, setCooldowns] = useState({});
  const [seconds, setSeconds] = useState(0);
  const [done, setDone] = useState(false);
  const prefix = account ? "contact" : "registration";

  useEffect(() => {
    let cancelled = false;
    const element = captcha.current;
    api.get("/auth/verification/config").then(async ({ data }) => {
      if (cancelled) return;
      if (!data.siteKey) {
        setError("Contact verification is temporarily unavailable.");
        return;
      }
      const handle = await mountTurnstile(element, data.siteKey, setCaptchaToken, setError);
      if (cancelled) handle?.destroy();
      else widget.current = handle;
    }).catch(() => {
      if (!cancelled) setError("The security check could not load. Reload to try again.");
    });
    return () => {
      cancelled = true;
      widget.current?.destroy();
      widget.current = undefined;
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);

  const run = async (key, action) => {
    setBusy(key);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure.response?.data?.message || "The request could not be completed. Please try again.");
    } finally {
      setBusy("");
    }
  };

  const start = () => run("start", async () => {
    if (emailError(email) || !normalizeMobile(phone)) {
      setError("Enter a valid email and Indian mobile number.");
      return;
    }
    try {
      const { data } = await api.post(`/auth/${prefix}/start`, { ...(account ? {} : { email }), phone, captchaToken });
      setChallenge(data.challengeId);
    } finally {
      setCaptchaToken("");
      widget.current?.reset();
    }
  });

  const send = (channel) => run(channel, async () => {
    const { data } = await api.post(`/auth/${prefix}/send`, { challengeId: challenge, channel });
    if (data.verified) setChecks((current) => ({ ...current, [channel]: true }));
    else {
      setSeconds(Math.floor(Date.now() / 1000));
      setCooldowns((current) => ({ ...current, [channel]: Math.floor(Date.now() / 1000) + data.resendAfter }));
    }
  });

  const verify = (channel) => run(channel, async () => {
    const { data } = await api.post(`/auth/${prefix}/check`, { challengeId: challenge, channel, code: codes[channel] });
    setChecks((current) => ({ ...current, [channel]: data.verified }));
    setCodes((current) => ({ ...current, [channel]: "" }));
  });

  const complete = () => run("complete", async () => {
    const data = account ? (await api.post("/auth/contact/complete", { challengeId: challenge, phone })).data : undefined;
    onVerified(challenge, data);
    setDone(true);
  });

  return (
    <section className="auth-verification" aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`} className="auth-section-heading">Verify your contact details</h2>
      <p>We’ll send a six-digit code to your email and a separate code by SMS. Each code expires in five minutes.</p>
      <div ref={captcha} className="auth-captcha" hidden={Boolean(challenge)} />
      {!challenge && (
        <button type="button" className="auth-secondary-btn" disabled={!captchaToken || Boolean(busy)} onClick={start}>
          {busy === "start" ? "Starting…" : "Start verification"}
        </button>
      )}
      {challenge && channels.map(({ id, title, destination }) => {
        const wait = Math.max(0, (cooldowns[id] || 0) - seconds);
        return (
          <div className="auth-code-row" key={id}>
            <span className="auth-code-label">{title}</span>
            {checks[id] ? <span className="auth-check-status" role="status">Verified</span> : (
              <>
                <button type="button" className="auth-secondary-btn" disabled={Boolean(busy) || wait > 0} onClick={() => send(id)}>
                  {wait ? `Resend in ${wait}s` : cooldowns[id] ? "Resend code" : `Send to ${destination}`}
                </button>
                {Boolean(cooldowns[id]) && (
                  <>
                    <input id={`${uid}-${id}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                      value={codes[id] || ""} onChange={(event) => setCodes({ ...codes, [id]: event.target.value.replace(/\D/g, "") })}
                      aria-label={title} />
                    <button type="button" className="auth-secondary-btn" disabled={Boolean(busy) || codes[id]?.length !== 6} onClick={() => verify(id)}>Verify code</button>
                  </>
                )}
              </>
            )}
          </div>
        );
      })}
      {checks.email && checks.sms && !done && (
        <button type="button" className="auth-secondary-btn" disabled={Boolean(busy)} onClick={complete}>
          {account ? "Save verified contact details" : "Confirm both verifications"}
        </button>
      )}
      {challenge && (!done || !account) && (
        <button type="button" className="auth-link-btn" disabled={Boolean(busy)} onClick={() => {
          setChallenge(""); setChecks({}); setCodes({}); setCooldowns({}); setError(""); setDone(false);
          onVerified(""); widget.current?.reset();
        }}>Start over</button>
      )}
      {error && <p className="auth-field-error" role="alert">{error}</p>}
    </section>
  );
}
