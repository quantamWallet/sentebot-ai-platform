import { initializeApp } from
"https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
  getAuth,
  GoogleAuthProvider
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
  getDatabase
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyB-fH1F35ybvt3LM4YoPvgkmHOdvRnARls",
  authDomain: "sentebot-ai.firebaseapp.com",
  databaseURL: "https://sentebot-ai-default-rtdb.europe-west1.firebasedatabase.app",
  projectId: "sentebot-ai",
  storageBucket: "sentebot-ai.firebasestorage.app",
  messagingSenderId: "134028042849",
  appId: "1:134028042849:web:c37c77bd3fcfbbf3a8c020",
  measurementId: "G-2KBFFHBMLC"
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getDatabase(app);
export const googleProvider = new GoogleAuthProvider();

export default app;
