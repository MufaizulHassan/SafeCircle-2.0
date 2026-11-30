import { contactErrors, emailError, nameError, normalizeMobile, passwordError } from "/shared/auth/rules.mjs";
import { authRequest, mountLegacyVerification, reportField } from "/shared/auth/verification.mjs";

const field = (id) => document.getElementById(id);
const signup = field("signupForm");
const login = field("loginForm");
if (signup || login) window.redirectIfLoggedIn?.();

function saveSession(data) {
  localStorage.setItem("sc_token", data.token);
  localStorage.setItem("sc_user", JSON.stringify(data.user));
  window.location.href = "index.html";
}

if (signup) {
  const button = signup.querySelector('[type="submit"]');
  const status = field("signupStatus");
  const ids = {
    name: "fullName", email: "email", phone: "phone", password: "password",
    confirmPassword: "confirmPassword", termsAccepted: "terms",
  };
  let challengeId = "";
  const touched = new Set();
  signup.noValidate = true;
  mountLegacyVerification(field("signupVerification"), {
    email: field("email"), phone: field("phone"), onVerified: (proof) => { challengeId = proof; },
  });

  function values() {
    const contacts = [1, 2].map((index) => ({
      index, name: field(`contactName${index}`).value, phone: field(`contactPhone${index}`).value,
    })).filter((contact) => contact.name.trim() || contact.phone.trim());
    return { contacts, ...Object.fromEntries(Object.entries(ids).map(([key, id]) =>
      [key, key === "termsAccepted" ? field(id).checked : field(id).value])) };
  }

  function validate(showAll = false) {
    const form = values();
    const byId = {
      fullName: nameError(form.name),
      email: emailError(form.email),
      phone: normalizeMobile(form.phone) ? "" : "Enter a valid Indian mobile number.",
      password: passwordError(form.password, form),
      confirmPassword: form.confirmPassword && form.password === form.confirmPassword ? "" : "Passwords must match.",
      terms: form.termsAccepted ? "" : "Accept the terms to continue.",
      contactName1: "", contactPhone1: "", contactName2: "", contactPhone2: "",
    };
    for (const [key, message] of Object.entries(contactErrors(form.contacts, form.phone))) {
      const [, index, property] = key.split(".");
      byId[`contact${property === "name" ? "Name" : "Phone"}${form.contacts[index].index}`] = message;
    }
    for (const [id, message] of Object.entries(byId)) {
      if (showAll || touched.has(id)) reportField(field(id), message);
      if (showAll) touched.add(id);
    }
    return Object.keys(byId).find((id) => byId[id]);
  }

  signup.addEventListener("focusout", (event) => { touched.add(event.target.id); validate(); });
  signup.addEventListener("input", () => validate());
  signup.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.textContent = "";
    const firstError = validate(true);
    if (firstError) return field(firstError).focus();
    if (!challengeId) {
      status.textContent = "Verify your email and mobile before creating your account.";
      return;
    }
    button.disabled = true;
    try {
      const { contacts, ...form } = values();
      saveSession(await authRequest("signup", {
        ...form, trustedContacts: contacts.map(({ name, phone }) => ({ name, phone })), challengeId,
      }));
    } catch (error) {
      status.textContent = error.message;
      for (const { field: key, message } of error.fields || []) {
        if (ids[key]) reportField(field(ids[key]), message);
      }
    } finally {
      button.disabled = false;
    }
  });
}

if (login) {
  const status = field("loginStatus");
  login.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = login.querySelector('[type="submit"]');
    button.disabled = true;
    status.textContent = "";
    try {
      saveSession(await authRequest("login", { email: field("loginEmail").value, password: field("loginPassword").value }));
    } catch (error) {
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
