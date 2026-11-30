import { passwordError } from "/shared/auth/rules.mjs";
import { mountLegacyVerification } from "/shared/auth/verification.mjs";

let token = localStorage.getItem("sc_token");
const userRaw = localStorage.getItem("sc_user");

// redirect if not logged in
if (!token || !userRaw) {
  window.location.href = "login.html";
}

const phoneInput = document.getElementById("editPhone");
const panel = document.getElementById("profileVerification");
const mobileButton = document.getElementById("editMobileBtn");
let storedPhone = "";
let resetMobile;
mobileButton.addEventListener("click", () => {
  panel.hidden = !panel.hidden;
  phoneInput.readOnly = panel.hidden;
  mobileButton.textContent = panel.hidden ? "Verify or change mobile" : "Cancel mobile verification";
  if (panel.hidden) {
    resetMobile?.();
    phoneInput.value = storedPhone;
  } else if (!resetMobile) {
    resetMobile = mountLegacyVerification(panel, {
      token, phone: phoneInput, email: document.getElementById("editEmail"),
      onVerified: (_challenge, details) => {
        if (!details) return;
        storedPhone = phoneInput.value = details.phone;
        document.getElementById("profileStatus").textContent = "Email and mobile verified.";
        mobileButton.click();
      },
    });
  }
});

// ===== LOAD PROFILE =====
async function loadProfile() {
  try {
    const res = await fetch("/api/auth/profile", {
      headers: { Authorization: `Bearer ${token}` }
    });

    const data = await res.json();
    if (!data.success) {
      window.location.href = "login.html";
      return;
    }

    const u = data.user;

    // get initials
    const initials = u.name
      .split(" ")
      .map(n => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);

    // fill header
    document.getElementById("avatarCircle").textContent = initials;
    document.getElementById("profileName").textContent = u.name;
    document.getElementById("profileEmail").textContent = u.email;
    document.getElementById("profileRole").textContent = u.role;
    document.getElementById("profileJoined").textContent =
      `Member since ${new Date(u.createdAt).toLocaleDateString()}`;

    // fill form
    document.getElementById("editName").value = u.name;
    document.getElementById("editEmail").value = u.email;
    storedPhone = phoneInput.value = u.phone || "";

    // fill trusted contacts
    if (u.trustedContacts && u.trustedContacts[0]) {
      document.getElementById("c1Name").value = u.trustedContacts[0].name || "";
      document.getElementById("c1Phone").value = u.trustedContacts[0].phone || "";
    }
    if (u.trustedContacts && u.trustedContacts[1]) {
      document.getElementById("c2Name").value = u.trustedContacts[1].name || "";
      document.getElementById("c2Phone").value = u.trustedContacts[1].phone || "";
    }

  } catch (err) {
    console.error("Load profile error:", err);
  }
}

// ===== SAVE PROFILE =====
document.getElementById("saveProfileBtn").addEventListener("click", async () => {
  const status = document.getElementById("profileStatus");
  status.style.color = "#ffffff";
  status.textContent = "Saving...";

  const name = document.getElementById("editName").value;
  const phone = phoneInput.value;

  const contacts = [];
  const c1n = document.getElementById("c1Name").value.trim();
  const c1p = document.getElementById("c1Phone").value.trim();
  const c2n = document.getElementById("c2Name").value.trim();
  const c2p = document.getElementById("c2Phone").value.trim();

  if (c1n || c1p) contacts.push({ name: c1n, phone: c1p });
  if (c2n || c2p) contacts.push({ name: c2n, phone: c2p });

  if (!name) {
    status.style.color = "#ff9aa2";
    status.textContent = "Name cannot be empty.";
    return;
  }

  try {
    const res = await fetch("/api/auth/update-profile", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ name, phone, trustedContacts: contacts })
    });

    const data = await res.json();

    if (data.success) {
      // update localStorage
      localStorage.setItem("sc_token", data.token);
      token = data.token;
      localStorage.setItem("sc_user", JSON.stringify(data.user));

      status.style.color = "#9fffba";
      status.textContent = "✅ Profile updated successfully!";

      // update header
      const initials = data.user.name
        .split(" ")
        .map(n => n[0])
        .join("")
        .toUpperCase()
        .slice(0, 2);
      document.getElementById("avatarCircle").textContent = initials;
      document.getElementById("profileName").textContent = data.user.name;

    } else {
      status.style.color = "#ff9aa2";
      status.textContent = data.message || "Update failed.";
    }

  } catch (err) {
    status.style.color = "#ff9aa2";
    status.textContent = "Server error. Please try again.";
    console.error("Save profile error:", err);
  }
});

// ===== CHANGE PASSWORD =====
document.getElementById("changePassBtn").addEventListener("click", async () => {
  const status = document.getElementById("passStatus");
  status.style.color = "#ffffff";
  status.textContent = "Updating...";

  const currentPassword = document.getElementById("currentPass").value;
  const newPassword = document.getElementById("newPass").value;
  const confirmPassword = document.getElementById("confirmPass").value;

  if (!currentPassword || !newPassword || !confirmPassword) {
    status.style.color = "#ff9aa2";
    status.textContent = "Please fill all password fields.";
    return;
  }

  if (newPassword !== confirmPassword) {
    status.style.color = "#ff9aa2";
    status.textContent = "New passwords do not match.";
    return;
  }

  const weak = passwordError(newPassword);
  if (weak) {
    status.style.color = "#ff9aa2";
    status.textContent = weak;
    return;
  }

  try {
    const res = await fetch("/api/auth/change-password", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ currentPassword, newPassword, confirmPassword })
    });

    const data = await res.json();

    if (data.success) {
      token = data.token;
      localStorage.setItem("sc_token", token);
      localStorage.setItem("sc_user", JSON.stringify(data.user));
      // Reload the shared verification controls with the rotated session.
      if (resetMobile) window.location.reload();
      status.style.color = "#9fffba";
      status.textContent = "✅ Password changed successfully!";
      document.getElementById("currentPass").value = "";
      document.getElementById("newPass").value = "";
      document.getElementById("confirmPass").value = "";
    } else {
      status.style.color = "#ff9aa2";
      status.textContent = data.message || "Failed to change password.";
    }

  } catch (err) {
    status.style.color = "#ff9aa2";
    status.textContent = "Server error. Please try again.";
    console.error("Change password error:", err);
  }
});

// ===== INIT =====
document.addEventListener("DOMContentLoaded", loadProfile);
