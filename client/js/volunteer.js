import { nameError, normalizeMobile } from "/shared/auth/rules.mjs";
import { authRequest, mountLegacyVerification, reportField } from "/shared/auth/verification.mjs";

const form = document.getElementById("volunteerForm");
const field = (id) => document.getElementById(id);
const status = field("volunteerStatus");
const submit = form.querySelector('[type="submit"]');
const token = localStorage.getItem("sc_token");
const fields = {
  fullName: "vName", city: "vCity", age: "vAge", availability: "vAvailability", transport: "vTransport",
  languages: "vLang", note: "vNotes", emergencyContactName: "vEmergencyName", emergencyContactPhone: "vEmergencyPhone",
};

async function setup() {
  submit.disabled = true;
  if (!token) {
    status.textContent = "Sign in to apply as a volunteer.";
    return;
  }
  try {
    const profile = await authRequest("profile", null, token);
    let user = profile.user;
    field("vEmail").value = field("vEmail").defaultValue = user.email;
    field("vEmail").readOnly = true;
    field("vPhone").value = field("vPhone").defaultValue = user.phone || "";
    field("vName").value = field("vName").defaultValue = user.name || "";
    if (user.role !== "user" || user.volunteerStatus === "pending") {
      status.textContent = user.volunteerStatus === "pending" ? "Your application is under review." : "Your account already has responder access.";
      return;
    }
    let contactsVerified = Boolean(user.emailVerifiedAt && user.phoneVerifiedAt);
    const panel = field("volunteerVerification");
    panel.hidden = contactsVerified;
    const resetVerification = mountLegacyVerification(panel, {
      email: field("vEmail"), phone: field("vPhone"), token, onVerified: (_challenge, details) => {
        if (!details) return;
        user = { ...user, phone: details.phone, emailVerifiedAt: details.emailVerifiedAt, phoneVerifiedAt: details.phoneVerifiedAt };
        contactsVerified = true;
        field("vPhone").value = field("vPhone").defaultValue = user.phone;
        panel.hidden = true;
        status.textContent = "Email and mobile verified.";
      },
    });
    field("vPhone").addEventListener("input", () => {
      contactsVerified = Boolean(user.emailVerifiedAt && user.phoneVerifiedAt && normalizeMobile(user.phone) === normalizeMobile(field("vPhone").value));
      panel.hidden = contactsVerified;
    });
    field("volClear").addEventListener("click", () => {
      form.reset();
      resetVerification();
      field("vPhone").dispatchEvent(new Event("input"));
    });
    submit.disabled = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!contactsVerified) {
        status.textContent = "Verify your account email and mobile before applying.";
        return;
      }
      const data = Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, field(id).value]));
      const contactPhone = normalizeMobile(data.emergencyContactPhone);
      const issues = {
        fullName: nameError(data.fullName),
        emergencyContactName: nameError(data.emergencyContactName),
        emergencyContactPhone: !contactPhone ? "Enter a valid Indian mobile number."
          : contactPhone === normalizeMobile(user.phone) ? "Use a number other than your own." : "",
      };
      for (const [key, message] of Object.entries(issues)) reportField(field(fields[key]), message);
      if (Object.values(issues).some(Boolean)) return;
      submit.disabled = true;
      try {
        await authRequest("apply-volunteer", { ...data, agree: field("volAgree").checked }, token);
        const cached = JSON.parse(localStorage.getItem("sc_user") || "{}");
        localStorage.setItem("sc_user", JSON.stringify({ ...cached, volunteerStatus: "pending" }));
        status.textContent = "Application submitted for in-person identity review.";
        field("volClear").disabled = true;
      } catch (error) {
        status.textContent = error.message;
        for (const { field: key, message } of error.fields || []) {
          if (fields[key]) reportField(field(fields[key]), message);
        }
        submit.disabled = false;
      }
    });
  } catch (error) {
    status.textContent = error.message;
  }
}

setup();
