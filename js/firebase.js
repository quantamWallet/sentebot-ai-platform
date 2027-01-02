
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

// SenteBot AI Firebase Configuration
const firebaseConfig = {
  apiKey: "AIzaSyB-fH1H35ybvt3LM4YoPvgkmHOdvRnARls",
  authDomain: "sentebot-ai.firebaseapp.com",
  databaseURL: "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "sentebot-ai",
  storageBucket: "sentebot-ai.firebasestorage.app",
  messagingSenderId: "134028042849",
  appId: "1:134028042849:web:c37c77bd3fcfbbf3a8c020",
  measurementId: "G-2KBFFHBMLC"
};

// Initialize Firebase
const app = getApps().length
  ? getApp()
  : initializeApp(firebaseConfig);

console.log("SenteBot Firebase project:", app.options.projectId);
console.log("SenteBot Firebase API key:", app.options.apiKey);

// Initialize Authentication
const auth = getAuth(app);

// Initialize Realtime Database
const db = getDatabase(app);

// Export Firebase services
export {
  app,
  auth,
  db
};
