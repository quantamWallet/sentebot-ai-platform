import { auth, db, googleProvider } from "./firebase.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
  sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  ref,
  set,
  get
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

const $ = id => document.getElementById(id);

function notify(message) {
  const box = $("notice");
  if (box) {
    box.textContent = message;
    box.style.display = "block";
  } else {
    alert(message);
  }
}

function errorMessage(error) {
  const messages = {
    "auth/email-already-in-use": "Email already registered.",
    "auth/invalid-email": "Invalid email address.",
    "auth/weak-password": "Password is too weak.",
    "auth/invalid-credential": "Incorrect email or password.",
    "auth/popup-closed-by-user": "Google sign-in cancelled."
  };

  return messages[error.code] || error.message;
}

async function saveProfile(user, details = {}) {
  const profileRef = ref(db, "users/" + user.uid);
  const snapshot = await get(profileRef);

  if (snapshot.exists()) {
    return snapshot.val();
  }

  const profile = {
    uid: user.uid,
    fullName: details.fullName || user.displayName || "New User",
    email: user.email || "",
    username: details.username || "",
    referralCodeEntered: details.referralCodeEntered || "",
    createdAt: Date.now()
  };

  await set(profileRef, profile);
  return profile;
}

// EMAIL REGISTRATION
const registerForm = $("registerForm");

if (registerForm) {
  registerForm.addEventListener("submit", async event => {
    event.preventDefault();

    const fullName = $("fullName").value.trim();
    const username = $("username").value.trim().toLowerCase();
    const email = $("email").value.trim();
    const password = $("password").value;
    const confirmation = $("confirmPassword").value;
    const referralCodeEntered = $("referral").value.trim();

    if (fullName.length < 2) {
      return notify("Enter your full name.");
    }

    if (!/^[a-z0-9_]{3,20}$/.test(username)) {
      return notify("Invalid username.");
    }

    if (password !== confirmation) {
      return notify("Passwords do not match.");
    }

    const button = $("registerButton");
    button.disabled = true;
    button.textContent = "Creating account...";

    try {
      const result = await createUserWithEmailAndPassword(
        auth, email, password
      );

      await updateProfile(result.user, { displayName: fullName });

      await saveProfile(result.user, {
        fullName,
        username,
        referralCodeEntered
      });

      location.href = "dashboard.html";

    } catch (error) {
      notify("Registration/profile error: " + errorMessage(error));
      button.disabled = false;
      button.textContent = "Create account";
    }
  });
}

// EMAIL LOGIN
const loginForm = $("loginForm");

if (loginForm) {
  loginForm.addEventListener("submit", async event => {
    event.preventDefault();

    const button = $("loginButton");
    button.disabled = true;
    button.textContent = "Signing in...";

    try {
      const result = await signInWithEmailAndPassword(
        auth,
        $("email").value.trim(),
        $("password").value
      );

      await saveProfile(result.user);

      location.href = "dashboard.html";

    } catch (error) {
      notify("Login/profile error: " + errorMessage(error));
      button.disabled = false;
      button.textContent = "Sign in";
    }
  });
}

// GOOGLE LOGIN
const googleButton = $("googleButton");

if (googleButton) {
  googleButton.addEventListener("click", async () => {
    googleButton.disabled = true;
    googleButton.textContent = "Connecting...";

    try {
      const result = await signInWithPopup(auth, googleProvider);

      await saveProfile(result.user);

      location.href = "dashboard.html";

    } catch (error) {
      notify("Google/profile error: " + errorMessage(error));
      googleButton.disabled = false;
      googleButton.textContent = "Continue with Google";
    }
  });
}

// PASSWORD RECOVERY
const resetButton = $("resetButton");

if (resetButton) {
  resetButton.addEventListener("click", async () => {
    const email = $("email").value.trim();

    if (!email) {
      return notify("Enter your email first.");
    }

    try {
      await sendPasswordResetEmail(auth, email);
      notify("Password reset email sent.");
    } catch (error) {
      notify(errorMessage(error));
    }
  });
}
