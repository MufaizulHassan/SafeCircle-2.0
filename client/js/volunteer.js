document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("volunteerForm");
  if (!form) return;

  const field = (id) => document.getElementById(id);
  const emailInput = field("vEmail");
  const otpInput = field("vOtp");
  const otpButton = field("sendVolOtp");
  const otpStatus = field("otpStatus");
  const status = field("volunteerStatus");
  const submit = form.querySelector('[type="submit"]');
  const token = localStorage.getItem("sc_token");
  let user;
  try {
    user = JSON.parse(localStorage.getItem("sc_user") || "null");
  } catch {
    user = null;
  }
  if (!token || !user) {
    status.textContent = "Sign in to apply as a volunteer.";
    otpButton.disabled = true;
    submit.disabled = true;
    return;
  }

  emailInput.value = emailInput.defaultValue = user.email;
  emailInput.readOnly = true;
  field("vName").value = field("vName").defaultValue = user.name || "";
  field("vPhone").value = field("vPhone").defaultValue = user.phone || "";
  if (user.role === "volunteer" || user.role === "admin" || user.volunteerStatus === "pending") {
    status.textContent = user.volunteerStatus === "pending"
      ? "Your application is under review."
      : "Your account already has responder access.";
    otpButton.disabled = true;
    submit.disabled = true;
    return;
  }
  let otpSent = false;
  let verified = false;

  async function post(route, data) {
    const response = await fetch(`/api/auth/${route}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(data),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.message || "Request failed. Please try again.");
    return result;
  }

  otpButton.addEventListener("click", async () => {
    otpButton.disabled = true;
    try {
      if (!otpSent) {
        const result = await post("send-volunteer-otp", { email: user.email });
        otpSent = true;
        otpButton.textContent = "Verify OTP";
        otpStatus.textContent = result.message;
      } else {
        const result = await post("verify-volunteer-otp", { email: user.email, otp: otpInput.value.trim() });
        verified = result.valid;
        otpStatus.textContent = result.message;
        if (verified) otpInput.disabled = true;
      }
    } catch (error) {
      otpStatus.textContent = error.message;
    } finally {
      otpButton.disabled = verified;
    }
  });

  field("volClear").addEventListener("click", () => {
    form.reset();
    otpSent = false;
    verified = false;
    otpInput.disabled = false;
    otpButton.disabled = false;
    otpButton.textContent = "Send OTP";
    otpStatus.textContent = "";
    status.textContent = "";
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!verified || !field("volAgree").checked) {
      status.textContent = "Verify your email and accept the guidelines before applying.";
      return;
    }
    submit.disabled = true;
    try {
      await post("apply-volunteer", {
        fullName: field("vName").value.trim(),
        city: field("vCity").value.trim(),
        age: field("vAge").value ? Number(field("vAge").value) : undefined,
        availability: field("vAvailability").value,
        transport: field("vTransport").value,
        languages: field("vLang").value.trim(),
        note: field("vNotes").value.trim(),
        emergencyContactName: field("vEmergencyName").value.trim(),
        emergencyContactPhone: field("vEmergencyPhone").value.trim(),
        idProof: field("vProof").value.trim(),
      });
      localStorage.setItem("sc_user", JSON.stringify({ ...user, volunteerStatus: "pending" }));
      status.textContent = "Application submitted for review.";
      field("volClear").disabled = true;
    } catch (error) {
      status.textContent = error.message;
      submit.disabled = false;
    }
  });
});
