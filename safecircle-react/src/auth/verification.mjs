import { emailError, normalizeMobile } from "./rules.mjs";

let scriptLoad;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptLoad) {
    scriptLoad = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => resolve(window.turnstile);
      script.onerror = () => {
        script.remove();
        scriptLoad = undefined;
        reject(new Error("The security check could not load. Try reloading the page."));
      };
      document.head.append(script);
    });
  }
  return scriptLoad;
}

export async function mountTurnstile(element, sitekey, onToken, onError) {
  const widget = await loadTurnstile();
  if (!element.isConnected) return undefined;
  const id = widget.render(element, {
    sitekey,
    action: "safecircle_verify",
    size: window.matchMedia("(max-width: 480px)").matches ? "compact" : "flexible",
    callback: onToken,
    "expired-callback": () => onToken(""),
    "error-callback": () => {
      onToken("");
      onError("The security check could not complete. Please try again.");
    },
  });
  return { reset: () => widget.reset(id), destroy: () => widget.remove(id) };
}

export async function authRequest(path, body, token) {
  const headers = { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const response = await fetch(`/api/auth/${path}`, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(data.message || "The request could not be completed. Please try again.");
    failure.fields = data.errors;
    throw failure;
  }
  return data;
}

export function reportField(input, message) {
  const id = `${input.id}-validation`;
  let error = document.getElementById(id);
  if (!error) {
    error = document.createElement("small");
    error.id = id;
    error.className = "auth-field-error";
    input.after(error);
  }
  error.textContent = message;
  input.setAttribute("aria-invalid", String(Boolean(message)));
  if (message) input.setAttribute("aria-describedby", id);
  else if (input.getAttribute("aria-describedby") === id) input.removeAttribute("aria-describedby");
}

export function mountLegacyVerification(container, { email, phone, token, onVerified }) {
  const prefix = token ? "contact" : "registration";
  const heading = Object.assign(document.createElement("h3"), { textContent: "Verify your contact details" });
  const hint = Object.assign(document.createElement("p"), { textContent: "Get a six-digit code by email and a separate code by SMS." });
  const captcha = document.createElement("div");
  const button = (text, action) => {
    const control = Object.assign(document.createElement("button"), { type: "button", textContent: text, className: "secondary-btn" });
    control.addEventListener("click", action);
    return control;
  };
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const rows = document.createElement("div");
  let handle;
  let captchaToken = "";
  let challengeId = "";
  let state = {};
  const notices = { email: "email", sms: "mobile" };

  function reset() {
    challengeId = "";
    state = {};
    onVerified("");
    rows.replaceChildren();
    status.textContent = "";
    captcha.hidden = false;
    start.hidden = false;
    handle?.reset();
  }

  async function run(control, action) {
    control.disabled = true;
    status.textContent = "";
    try { await action(); }
    catch (error) { status.textContent = error.message; }
    finally { control.disabled = false; }
  }

  function draw() {
    rows.replaceChildren();
    for (const channel of Object.keys(notices)) {
      const current = state[channel];
      const row = document.createElement("div");
      row.className = "auth-code-row";
      if (current?.verified) {
        row.textContent = `${channel === "email" ? "Email" : "Mobile"} verified`;
      } else {
        row.append(button(current ? "Resend code" : `Send code to ${notices[channel]}`, (event) => run(event.currentTarget, async () => {
          if (current?.after > Date.now()) throw new Error("Wait one minute before requesting another code.");
          const res = await authRequest(`${prefix}/send`, { challengeId, channel }, token);
          state[channel] = { verified: res.verified, after: Date.now() + (res.resendAfter || 0) * 1000 };
          status.textContent = `Code sent to your ${notices[channel]}.`;
          draw();
        })));
        if (current) {
          const input = Object.assign(document.createElement("input"), {
            type: "text", inputMode: "numeric", maxLength: 6, autoComplete: "one-time-code",
          });
          input.setAttribute("aria-label", `${channel === "email" ? "Email" : "SMS"} verification code`);
          row.append(input, button(`Verify ${channel === "email" ? "email" : "SMS"} code`, (event) => run(event.currentTarget, async () => {
            const code = input.value.trim();
            if (!/^\d{6}$/.test(code)) throw new Error("Enter the six-digit code.");
            const result = await authRequest(`${prefix}/check`, { challengeId, channel, code }, token);
            state[channel].verified = result.verified;
            draw();
          })));
        }
      }
      rows.append(row);
    }
    if (state.email?.verified && state.sms?.verified) {
      rows.append(button(token ? "Save verified contact details" : "Confirm both verifications", (event) => run(event.currentTarget, async () => {
        const result = token ? await authRequest("contact/complete", { challengeId, phone: phone.value }, token) : undefined;
        onVerified(challengeId, result);
        rows.replaceChildren();
        rows.append(button("Start over", reset));
        status.textContent = "Email and mobile verified.";
      })));
    }
    rows.append(button("Start over", reset));
  }

  const start = button("Start verification", (event) => run(event.currentTarget, async () => {
    if (emailError(email.value) || !normalizeMobile(phone.value)) throw new Error("Enter a valid email and Indian mobile number.");
    if (!captchaToken) throw new Error("Complete the security check first.");
    try {
      const result = await authRequest(`${prefix}/start`, { ...(token ? {} : { email: email.value }), phone: phone.value, captchaToken }, token);
      challengeId = result.challengeId;
      start.hidden = true;
      captcha.hidden = true;
      draw();
    } finally {
      captchaToken = "";
      handle?.reset();
    }
  }));
  container.append(heading, hint, captcha, start, rows, status);
  const invalidate = () => { if (challengeId) reset(); };
  email.addEventListener("input", invalidate);
  phone.addEventListener("input", invalidate);
  authRequest("verification/config").then(({ siteKey }) => {
    if (!siteKey) throw new Error("Contact verification is temporarily unavailable.");
    return mountTurnstile(captcha, siteKey, (value) => { captchaToken = value; }, (message) => { status.textContent = message; });
  }).then((value) => { handle = value; }).catch((error) => { status.textContent = error.message; });
  return reset;
}
