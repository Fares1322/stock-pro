/**
 * StockPro - Authentication
 */
const Auth = {
  currentUser: null,
  profile: null,
  role: "manager",
  ownerUid: null,
  branchId: null,
  permissions: {},

  // Register the signed-in StockPro account with AppMint Push on this install.
  // This lets other signed-in devices target this account in future.
  syncPushUser(userId) {
    const id = userId ? String(userId) : "";
    try {
      if (window.AppMint && typeof window.AppMint.setPushUser === "function") {
        return window.AppMint.setPushUser(id);
      }
      if (window.WebToApk && typeof window.WebToApk.setPushUser === "function") {
        return window.WebToApk.setPushUser(id);
      }
    } catch (e) {
      console.warn("StockPro: AppMint Push user registration failed", e);
    }
    return false;
  },

  init() {
    return new Promise((resolve) => {
      auth.onAuthStateChanged(async (user) => {
        this.currentUser = user;
        if (user) {
          this.syncPushUser(user.uid);
          try {
            const memberSnap = await db.collection("employeeMemberships").doc(user.uid).get();
            if (memberSnap.exists) {
              const m = memberSnap.data();
              if (m.active !== true || m.role !== "worker") {
                await auth.signOut(); window.location.href = "login.html"; resolve(null); return;
              }
              this.role = "worker"; this.ownerUid = m.ownerUid; this.branchId = m.branchId; this.permissions = m.permissions || {};
              // Workers must not read the manager's private profile document.
              // Store the non-sensitive shop label in their membership instead.
              this.profile = { storeName: m.storeName || "Stock Pro", email: user.email, worker: true, employeeName: m.name || user.email };
              db.collection("employeeMemberships").doc(user.uid).update({ lastActiveAt: firebase.firestore.FieldValue.serverTimestamp() }).catch(e => console.warn("Could not update worker activity time", e));
            } else {
              this.role = "manager"; this.ownerUid = user.uid; this.branchId = null; this.permissions = {};
              const snap = await db.collection("users").doc(user.uid).get();
              this.profile = snap.exists ? snap.data() : { email: user.email, storeName: "" };
            }
          } catch (e) {
            console.error(e);
            this.profile = { email: user.email, storeName: "" };
          }
        } else {
          this.profile = null; this.role = "manager"; this.ownerUid = null; this.branchId = null; this.permissions = {};
        }
        resolve(user);
      });
    });
  },

  requireAuth() {
    return new Promise((resolve, reject) => {
      const unsub = auth.onAuthStateChanged((user) => {
        unsub();
        if (user) {
          this.currentUser = user;
          resolve(user);
        } else {
          window.location.href = "login.html";
          reject(new Error("Not authenticated"));
        }
      });
    });
  },

  async register(email, password, storeName) {
    const cred = await auth.createUserWithEmailAndPassword(email, password);
    await db.collection("users").doc(cred.user.uid).set({
      email,
      storeName: storeName || "",
      createdAt: firebase.firestore.FieldValue.serverTimestamp(),
      settings: { language: "ar", theme: "light", minStockDefault: 5 }
    });
    this.currentUser = cred.user;
    this.profile = { email, storeName };
    this.syncPushUser(cred.user.uid);
    return cred.user;
  },

  async login(email, password, selectedRole = "manager") {
    const cred = await auth.signInWithEmailAndPassword(email, password);
    this.currentUser = cred.user; this.syncPushUser(cred.user.uid);
    const memberSnap = await db.collection("employeeMemberships").doc(cred.user.uid).get();
    const member = memberSnap.exists ? memberSnap.data() : null;
    if (selectedRole === "worker") {
      if (!member || member.active !== true || member.role !== "worker") { await auth.signOut(); throw new Error("هذا الحساب غير مفعّل كعامل. تحقق من المدير."); }
      this.role = "worker"; this.ownerUid = member.ownerUid; this.branchId = member.branchId; this.permissions = member.permissions || {};
      // Avoid reading /users/{ownerUid}; Firestore intentionally keeps it owner-only.
      this.profile = { storeName: member.storeName || "Stock Pro", email, worker: true, employeeName: member.name || email };
      db.collection("employeeMemberships").doc(cred.user.uid).update({ lastActiveAt: firebase.firestore.FieldValue.serverTimestamp() }).catch(e => console.warn("Could not update worker activity time", e));
    } else {
      if (member && member.active === true) { await auth.signOut(); throw new Error("هذا حساب عامل. اختر الدخول كعامل."); }
      const snap = await db.collection("users").doc(cred.user.uid).get();
      if (!snap.exists) { await auth.signOut(); throw new Error("حساب المدير غير موجود."); }
      this.role = "manager"; this.ownerUid = cred.user.uid; this.branchId = null; this.permissions = {}; this.profile = snap.data();
    }
    return cred.user;
  },

  async createEmployee({ email, password, name, branchId, permissions }) {
    if (this.role !== "manager" || !this.currentUser) throw new Error("العملية متاحة للمدير فقط");
    if (!email || !password || password.length < 6 || !branchId) throw new Error("أدخل البريد وكلمة مرور مؤقتة والفرع");
    const branch = await db.collection("users").doc(this.ownerUid).collection("branches").doc(branchId).get();
    if (!branch.exists || branch.data().active === false) throw new Error("الفرع غير موجود أو غير نشط");
    const secondaryName = "StockProEmployeeCreator";
    let secondary = firebase.apps.find(a => a.name === secondaryName);
    if (!secondary) secondary = firebase.initializeApp(FIREBASE_CONFIG, secondaryName);
    const secondaryAuth = secondary.auth();
    try {
      const credential = await secondaryAuth.createUserWithEmailAndPassword(email, password);
      const workerUid = credential.user.uid;
      await db.collection("employeeMemberships").doc(workerUid).set({
        ownerUid: this.ownerUid, branchId, role: "worker", email: String(email).trim().toLowerCase(), name: String(name || "").trim(),
        storeName: String((this.profile && this.profile.storeName) || "Stock Pro"), active: true,
        permissions: permissions || { viewProducts: true, viewSales: true, createSales: true,
          createProducts: false, editProducts: false, deleteProducts: false, adjustStock: false,
          viewPurchases: false, managePurchases: false, inputPurchaseCost: false,
          viewExpenses: false, manageExpenses: false, viewReports: false, viewInvoices: false,
          viewPurchasePrice: false, setPurchasePrice: false, editPurchasePrice: false,
          viewInventoryCost: false, viewFinancialReports: false },
        createdAt: firebase.firestore.FieldValue.serverTimestamp(), updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      await secondaryAuth.signOut();
      return workerUid;
    } finally { try { await secondaryAuth.signOut(); } catch (_) {} }
  },

  async getEmployees() {
    if (this.role !== "manager") throw new Error("المدير فقط");
    const snap = await db.collection("employeeMemberships").where("ownerUid", "==", this.ownerUid).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  },

  async updateEmployee(uid, data) {
    if (this.role !== "manager") throw new Error("المدير فقط");
    const ref = db.collection("employeeMemberships").doc(uid);
    const snap = await ref.get();
    if (!snap.exists || snap.data().ownerUid !== this.ownerUid) throw new Error("العامل غير تابع لهذا المحل");
    await ref.update({ ...data, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });
  },

  async sendWorkerPasswordReset(email) {
    const normalizedEmail = String(email || "").trim().toLowerCase();
    if (!normalizedEmail) throw new Error("أدخل بريدك الإلكتروني أولاً.");
    // Firebase sends the reset link to the account's registered email.
    // This does not change the worker role, branch, or current session.
    await auth.sendPasswordResetEmail(normalizedEmail);
    return normalizedEmail;
  },

  async sendEmployeePasswordReset(uid) {
    if (this.role !== "manager") throw new Error("إعادة تعيين كلمة المرور متاحة للمدير فقط");
    const snap = await db.collection("employeeMemberships").doc(uid).get();
    if (!snap.exists || snap.data().ownerUid !== this.ownerUid) throw new Error("العامل غير تابع لهذا المحل");
    const email = String(snap.data().email || "").trim();
    if (!email) throw new Error("بريد العامل غير محفوظ. أعد إضافة بيانات بريده من إدارة العمال.");
    await auth.sendPasswordResetEmail(email);
    return email;
  },

  async logout() {
    // Clear this install's push identity before signing out.
    this.syncPushUser("");
    await auth.signOut();
    this.currentUser = null; this.profile = null; this.role = "manager"; this.ownerUid = null; this.branchId = null; this.permissions = {};
    window.location.href = "login.html";
  },

  uid() {
    return this.currentUser ? (this.ownerUid || this.currentUser.uid) : null;
  },

  async updateProfile(data) {
    const uid = this.uid();
    if (!uid) throw new Error("Not authenticated");
    await db.collection("users").doc(uid).set(data, { merge: true });
    this.profile = { ...this.profile, ...data };
  },

  mapError(err) {
    const code = err && err.code ? err.code : "";
    const map = {
      "auth/email-already-in-use": "هذا البريد مستخدم مسبقاً / Email already in use",
      "auth/invalid-email": t("invalidEmail"),
      "auth/weak-password": t("weakPassword"),
      "auth/user-not-found": "حساب غير موجود / User not found",
      "auth/wrong-password": "كلمة مرور خاطئة / Wrong password",
      "auth/invalid-credential": "بيانات الدخول غير صحيحة / Invalid credentials",
      "auth/too-many-requests": "محاولات كثيرة، حاول لاحقاً / Too many requests",
      "auth/network-request-failed": t("offline"),
    };
    return map[code] || (err && err.message) || t("error");
  }
};
