/**
 * StockPro - Firebase Web Configuration
 * Project: smart-shop-manager-91f19
 */
const FIREBASE_CONFIG = {
  apiKey: "AIzaSyBbz62UoHjbHUXhUHE0BhfU80zgmvtjjRY",
  authDomain: "smart-shop-manager-91f19.firebaseapp.com",
  projectId: "smart-shop-manager-91f19",
  storageBucket: "smart-shop-manager-91f19.firebasestorage.app",
  messagingSenderId: "807443742936",
  appId: "1:807443742936:web:5c6bf083888773fdcb97ad",
  measurementId: "G-2RV0KLQ2GD"
};

if (!firebase.apps.length) {
  firebase.initializeApp(FIREBASE_CONFIG);
}
window.auth = firebase.auth();
window.db = firebase.firestore();
window.STOCKPRO_FIREBASE_CONFIGURED = true;
const auth = window.auth;
const db = window.db;
