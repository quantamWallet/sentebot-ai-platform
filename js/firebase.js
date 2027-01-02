
import {
  initializeApp,
  getApps,
  getApp
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
  getAuth
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  getDatabase
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

// SenteBot AI - New Firebase Project
const firebaseConfig = {
  apiKey: "AIzaSyBDfU58bJqYnf9haYgTDYqi7vf2nZ8b9Eg",
  authDomain: "sentebot-ai-bbfe0.firebaseapp.com",
  databaseURL: "https://sentebot-ai-bbfe0-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "sentebot-ai-bbfe0",
  storageBucket: "sentebot-ai-bbfe0.firebasestorage.app",
  messagingSenderId: "1016879479690",
  appId: "1:1016879479690:web:d547e988b784d64f4e6673",
  measurementId: "G-FGVER6B0CG"
};

// Initialize Firebase
const app = getApps().length
  ? getApp()
  : initializeApp(firebaseConfig);

// Initialize Firebase Authentication
const auth = getAuth(app);

// Initialize Realtime Database
const db = getDatabase(app);

// Export Firebase services
export {
  app,
  auth,
  db
};
