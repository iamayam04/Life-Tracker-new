const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const fs = require("fs");
const admin = require("firebase-admin");
const { getFirestore } = require("firebase-admin/firestore");
require("dotenv").config();

const app = express();
const port = Number(process.env.PORT || 3000);
const publicRoot = path.resolve(__dirname, "..");
const validThemes = new Set(["royal-purple", "ocean-blue", "ruby-red", "golden-yellow", "emerald-glow"]);
const dayColumns = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

app.use(cors());
app.use(express.json({ limit: "15mb" }));
app.use("/server", (req, res) => res.status(404).end());
app.use(express.static(publicRoot));

let db;
let isFirebaseConnected = false;
let localDb = { users: {}, habits: {}, reminders: {} };

const dataFolder = path.join(__dirname, "data");
const usersFile = path.join(dataFolder, "users.json");
const habitsFile = path.join(dataFolder, "habits.json");
const remindersFile = path.join(dataFolder, "reminders.json");

function ensureDirectoryExistence(filePath) {
    const dirname = path.dirname(filePath);
    if (fs.existsSync(dirname)) {
        return true;
    }
    ensureDirectoryExistence(dirname);
    fs.mkdirSync(dirname);
}

function loadLocalData() {
    try {
        if (fs.existsSync(usersFile)) localDb.users = JSON.parse(fs.readFileSync(usersFile, "utf8") || "{}");
        if (fs.existsSync(habitsFile)) localDb.habits = JSON.parse(fs.readFileSync(habitsFile, "utf8") || "{}");
        if (fs.existsSync(remindersFile)) localDb.reminders = JSON.parse(fs.readFileSync(remindersFile, "utf8") || "{}");
    } catch (e) {
        console.error("Failed to load local fallback data:", e.message);
    }
}

function saveLocalData(type) {
    try {
        if (type === "users") {
            ensureDirectoryExistence(usersFile);
            fs.writeFileSync(usersFile, JSON.stringify(localDb.users, null, 4), "utf8");
        } else if (type === "habits") {
            ensureDirectoryExistence(habitsFile);
            fs.writeFileSync(habitsFile, JSON.stringify(localDb.habits, null, 4), "utf8");
        } else if (type === "reminders") {
            ensureDirectoryExistence(remindersFile);
            fs.writeFileSync(remindersFile, JSON.stringify(localDb.reminders, null, 4), "utf8");
        }
    } catch (e) {
        console.error("Failed to save local fallback data:", e.message);
    }
}

async function initializeDatabase() {
    loadLocalData();
    
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (serviceAccountJson) {
        try {
            const serviceAccount = JSON.parse(serviceAccountJson);
            admin.initializeApp({
                credential: admin.cert(serviceAccount)
            });
            db = getFirestore();
            isFirebaseConnected = true;
            console.log("\n========================================================");
            console.log("Firebase Cloud Firestore initialized successfully via env JSON string!");
            console.log("========================================================\n");
            return;
        } catch (err) {
            console.error("Error initializing Firebase with JSON env string:", err.message);
        }
    }

    const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
    if (serviceAccountPath) {
        const fullPath = path.resolve(__dirname, serviceAccountPath);
        if (fs.existsSync(fullPath)) {
            try {
                const serviceAccount = require(fullPath);
                admin.initializeApp({
                    credential: admin.cert(serviceAccount)
                });
                db = getFirestore();
                isFirebaseConnected = true;
                console.log("\n========================================================");
                console.log("Firebase Cloud Firestore initialized successfully!");
                console.log("========================================================\n");
                return;
            } catch (err) {
                console.error("Error initializing Firebase with service account:", err.message);
            }
        } else {
            console.warn(`WARNING: Firebase Service Account file not found at: ${fullPath}`);
        }
    }
    console.warn("\n========================================================");
    console.warn("WARNING: Firebase is NOT connected.");
    console.warn(`Please place your service account credentials key file at: ${serviceAccountPath || "firebase-service-account.json"}`);
    console.warn("Falling back to local file-based database persistence.");
    console.warn("========================================================\n");
}

const dbHelpers = {
    async getUserById(userId) {
        if (isFirebaseConnected) {
            const doc = await db.collection("users").doc(userId).get();
            return doc.exists ? doc.data() : null;
        }
        return localDb.users[userId] || null;
    },

    async getUserByName(name) {
        const normalized = String(name || "").trim().toLowerCase();
        if (isFirebaseConnected) {
            const snapshot = await db.collection("users").where("nameLower", "==", normalized).limit(1).get();
            return snapshot.empty ? null : snapshot.docs[0].data();
        }
        return Object.values(localDb.users).find(u => String(u.name || "").trim().toLowerCase() === normalized) || null;
    },

    async getUserByPhone(phone) {
        const normalized = String(phone || "").trim();
        if (isFirebaseConnected) {
            const snapshot = await db.collection("users").where("phone", "==", normalized).limit(1).get();
            return snapshot.empty ? null : snapshot.docs[0].data();
        }
        return Object.values(localDb.users).find(u => String(u.phone || "").trim() === normalized) || null;
    },

    async saveUser(userId, userData) {
        const nameLower = String(userData.name || "").trim().toLowerCase();
        const fullData = { ...userData, userId, nameLower, updatedAt: new Date().toISOString() };
        if (isFirebaseConnected) {
            await db.collection("users").doc(userId).set(fullData, { merge: true });
        } else {
            localDb.users[userId] = { ...(localDb.users[userId] || {}), ...fullData };
            saveLocalData("users");
        }
        return fullData;
    },

    async getHabits(userId) {
        if (isFirebaseConnected) {
            const snapshot = await db.collection("habits").where("userId", "==", userId).orderBy("createdAt", "asc").get();
            return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
        }
        return (localDb.habits[userId] || []);
    },

    async saveHabits(userId, habitsList) {
        if (isFirebaseConnected) {
            const batch = db.batch();
            const snapshot = await db.collection("habits").where("userId", "==", userId).get();
            snapshot.docs.forEach(doc => batch.delete(doc.ref));
            
            const user = await this.getUserById(userId);
            const userName = user ? user.name : "Unknown";
            
            habitsList.forEach(habit => {
                const docRef = db.collection("habits").doc(habit.id);
                batch.set(docRef, {
                    userId,
                    userName,
                    name: habit.name,
                    days: habit.days,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });
            });
            await batch.commit();
        } else {
            localDb.habits[userId] = habitsList.map(h => ({
                id: h.id,
                name: h.name,
                days: h.days
            }));
            saveLocalData("habits");
        }
    },

    async getReminders(userId) {
        if (isFirebaseConnected) {
            const snapshot = await db.collection("reminders").where("userId", "==", userId).orderBy("createdAt", "asc").get();
            return snapshot.docs.map(doc => ({ ...doc.data(), id: doc.id }));
        }
        return (localDb.reminders[userId] || []);
    },

    async saveReminders(userId, remindersList) {
        if (isFirebaseConnected) {
            const batch = db.batch();
            const snapshot = await db.collection("reminders").where("userId", "==", userId).get();
            snapshot.docs.forEach(doc => batch.delete(doc.ref));
            
            const user = await this.getUserById(userId);
            const userName = user ? user.name : "Unknown";
            
            remindersList.forEach(reminder => {
                const docRef = db.collection("reminders").doc(reminder.id);
                batch.set(docRef, {
                    userId,
                    userName,
                    text: reminder.text,
                    time: reminder.time,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                });
            });
            await batch.commit();
        } else {
            localDb.reminders[userId] = remindersList.map(r => ({
                id: r.id,
                text: r.text,
                time: r.time
            }));
            saveLocalData("reminders");
        }
    }
};

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")){
    const hash = crypto.pbkdf2Sync(password, salt, 120000, 64, "sha512").toString("hex");
    return { salt, hash };
}

function makeUserId(){
    return "LT-" + Math.floor(1000 + Math.random() * 9000) + "-" + Date.now().toString().slice(-4);
}

function mapUser(record){
    if(!record){
        return null;
    }

    return {
        userId: record.userId,
        name: record.name,
        phone: record.phone,
        age: record.age || "",
        xp: record.xp || 0,
        coins: record.coins || 0,
        streak: record.streak || 0,
        rank: record.rank || "Beginner",
        theme: validThemes.has(record.theme) ? record.theme : "royal-purple",
        profilePhoto: record.profilePhoto || "",
        achievements: [],
        isAdmin: Boolean(record.isAdmin),
        lastLoginAt: record.lastLoginAt || ""
    };
}

function mapHabit(record){
    return {
        id: record.id,
        name: record.name,
        days: {
            Mon: Boolean(record.days?.Mon),
            Tue: Boolean(record.days?.Tue),
            Wed: Boolean(record.days?.Wed),
            Thu: Boolean(record.days?.Thu),
            Fri: Boolean(record.days?.Fri),
            Sat: Boolean(record.days?.Sat),
            Sun: Boolean(record.days?.Sun)
        }
    };
}

function cleanHabit(rawHabit){
    const cleanDays = {};
    dayColumns.forEach((day) => {
        cleanDays[day] = Boolean(rawHabit.days && rawHabit.days[day]);
    });

    return {
        id: String(rawHabit.id || Date.now()),
        name: String(rawHabit.name || "").trim().slice(0, 200),
        days: cleanDays
    };
}

function mapReminder(record){
    return {
        id: record.id,
        text: record.text,
        time: record.time
    };
}

function cleanReminder(rawReminder){
    return {
        id: String(rawReminder.id || Date.now()),
        text: String(rawReminder.text || "").trim().slice(0, 200),
        time: String(rawReminder.time || "").trim().slice(0, 30)
    };
}

function asyncHandler(handler){
    return async (req, res) => {
        try{
            await handler(req, res);
        }
        catch(error){
            console.error(error);
            res.status(500).json({ message: "Server error", detail: error.message });
        }
    };
}

app.get("/api/health", asyncHandler(async (req, res) => {
    if (isFirebaseConnected) {
        await db.collection("users").limit(1).get();
    }
    res.json({ ok: true, firebase: isFirebaseConnected });
}));

async function sendSMS(phone, message) {
    console.log(`\n=================== SMS SENDING ===================`);
    console.log(`TO: ${phone}`);
    console.log(`MESSAGE: ${message}`);
    console.log(`===================================================\n`);

    const cleanPhone = phone.replace(/[^0-9]/g, "");
    
    // 1. Fast2SMS
    if (process.env.FAST2SMS_API_KEY) {
        try {
            const targetNumber = cleanPhone.slice(-10);
            const response = await fetch("https://www.fast2sms.com/dev/bulkV2", {
                method: "POST",
                headers: {
                    "authorization": process.env.FAST2SMS_API_KEY,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    "route": "q",
                    "message": message,
                    "language": "english",
                    "numbers": targetNumber
                })
            });
            const data = await response.json();
            console.log("Fast2SMS Response:", data);
            return;
        } catch (err) {
            console.error("Fast2SMS SMS sending failed:", err.message);
        }
    }

    // 2. Twilio
    if (process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_PHONE_NUMBER) {
        try {
            const sid = process.env.TWILIO_ACCOUNT_SID;
            const token = process.env.TWILIO_AUTH_TOKEN;
            const from = process.env.TWILIO_PHONE_NUMBER;
            const authHeader = "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
            
            const to = phone.startsWith("+") ? phone : `+${phone}`;
            
            const params = new URLSearchParams();
            params.append("To", to);
            params.append("From", from);
            params.append("Body", message);

            const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
                method: "POST",
                headers: {
                    "Authorization": authHeader,
                    "Content-Type": "application/x-www-form-urlencoded"
                },
                body: params.toString()
            });
            const data = await response.json();
            console.log("Twilio Response:", data);
            return;
        } catch (err) {
            console.error("Twilio SMS sending failed:", err.message);
        }
    }
}

app.post("/api/register", asyncHandler(async (req, res) => {
    const { name, phone, password } = req.body;

    if(!name || !phone || !password || password.length < 4){
        res.status(400).json({ message: "Please provide valid name, phone and password." });
        return;
    }

    const existingByName = await dbHelpers.getUserByName(name);
    const existingByPhone = await dbHelpers.getUserByPhone(phone);

    if(existingByName || existingByPhone){
        res.status(409).json({ message: "Account already exists. Please login." });
        return;
    }

    const userId = makeUserId();
    const passwordData = hashPassword(password);

    const newUser = {
        userId,
        name: name.trim(),
        phone: phone.trim(),
        passwordHash: passwordData.hash,
        passwordSalt: passwordData.salt,
        theme: "royal-purple",
        xp: 0,
        coins: 0,
        streak: 0,
        rank: "Beginner",
        profilePhoto: ""
    };

    await dbHelpers.saveUser(userId, newUser);
    const userRecord = await dbHelpers.getUserById(userId);

    res.status(201).json({ user: mapUser(userRecord) });
}));

app.post("/api/login", asyncHandler(async (req, res) => {
    const { username, password } = req.body;

    if (username === "ADMIN" && password === "ADMIN5455") {
        let record = await dbHelpers.getUserByName("ADMIN");
        if (!record) {
            const passwordData = hashPassword("ADMIN5455");
            record = {
                userId: "admin-id",
                name: "ADMIN",
                phone: "9999999999",
                passwordHash: passwordData.hash,
                passwordSalt: passwordData.salt,
                theme: "royal-purple",
                xp: 0,
                coins: 0,
                streak: 0,
                rank: "Admin",
                profilePhoto: "",
                isAdmin: true
            };
            await dbHelpers.saveUser(record.userId, record);
        }

        const otp = "2323";
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        record.resetOtp = otp;
        record.resetOtpExpiresAt = expiresAt;
        await dbHelpers.saveUser(record.userId, record);

        res.json({ 
            requiresOtp: true,
            userId: record.userId,
            devOtp: otp
        });
        return;
    }

    const record = await dbHelpers.getUserByName(username);

    if(!record){
        res.status(401).json({ message: "Invalid Username or Password" });
        return;
    }

    const passwordData = hashPassword(String(password || ""), record.passwordSalt);
    if(passwordData.hash !== record.passwordHash){
        res.status(401).json({ message: "Invalid Username or Password" });
        return;
    }

    const otp = String(Math.floor(1000 + Math.random() * 9000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    record.resetOtp = otp;
    record.resetOtpExpiresAt = expiresAt;

    await dbHelpers.saveUser(record.userId, record);

    const smsMessage = `Your LifeTracker login OTP is: ${otp}. Do not share it with anyone.`;
    await sendSMS(record.phone, smsMessage);

    res.json({ 
        requiresOtp: true,
        userId: record.userId,
        devOtp: otp
    });
}));

app.post("/api/login/verify", asyncHandler(async (req, res) => {
    const { userId, otp } = req.body;
    if (!userId || !otp) {
        res.status(400).json({ message: "Please provide user ID and OTP." });
        return;
    }

    const record = await dbHelpers.getUserById(userId);
    const now = new Date().toISOString();
    if (!record || record.resetOtp !== String(otp) || !record.resetOtpExpiresAt || record.resetOtpExpiresAt < now) {
        res.status(401).json({ message: "Invalid or expired OTP." });
        return;
    }

    record.resetOtp = null;
    record.resetOtpExpiresAt = null;
    record.lastLoginAt = new Date().toISOString();
    await dbHelpers.saveUser(userId, record);

    console.log(`\n=================== SMS SIMULATION ===================`);
    console.log(`TO: ${record.phone}`);
    console.log(`MESSAGE: Your account is logged in this device. User: ${record.name}`);
    console.log(`=======================================================\n`);

    res.json({ 
        user: mapUser(record),
        alertMsg: `Your account is logged in this device. Notification sent to: ${record.phone}`
    });
}));

app.post("/api/users/:userId/request-password-change-otp", asyncHandler(async (req, res) => {
    const userId = req.params.userId;
    const record = await dbHelpers.getUserById(userId);
    if (!record) {
        res.status(404).json({ message: "User not found." });
        return;
    }

    const otp = String(Math.floor(1000 + Math.random() * 9000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    record.resetOtp = otp;
    record.resetOtpExpiresAt = expiresAt;

    await dbHelpers.saveUser(userId, record);

    const smsMessage = `Your LifeTracker password change OTP is: ${otp}. Do not share it with anyone.`;
    await sendSMS(record.phone, smsMessage);

    res.json({ message: "OTP generated", devOtp: otp });
}));

app.post("/api/users/:userId/confirm-password-change", asyncHandler(async (req, res) => {
    const userId = req.params.userId;
    const { password, otp } = req.body;

    if (!password || password.length < 4 || !otp) {
        res.status(400).json({ message: "Invalid password or OTP." });
        return;
    }

    const record = await dbHelpers.getUserById(userId);
    const now = new Date().toISOString();
    if (!record || record.resetOtp !== String(otp) || !record.resetOtpExpiresAt || record.resetOtpExpiresAt < now) {
        res.status(401).json({ message: "Invalid or expired OTP." });
        return;
    }

    const passwordData = hashPassword(password);
    record.passwordHash = passwordData.hash;
    record.passwordSalt = passwordData.salt;
    record.resetOtp = null;
    record.resetOtpExpiresAt = null;

    await dbHelpers.saveUser(userId, record);

    res.json({ ok: true });
}));

app.post("/api/request-reset", asyncHandler(async (req, res) => {
    const phone = String(req.body.phone || "").trim();
    const record = await dbHelpers.getUserByPhone(phone);

    if(!record){
        res.status(404).json({ message: "Phone number does not match any account." });
        return;
    }

    const otp = String(Math.floor(1000 + Math.random() * 9000));
    const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    record.resetOtp = otp;
    record.resetOtpExpiresAt = expiresAt;

    await dbHelpers.saveUser(record.userId, record);

    const smsMessage = `Your LifeTracker password reset OTP is: ${otp}. Do not share it with anyone.`;
    await sendSMS(phone, smsMessage);

    res.json({ message: "OTP generated", devOtp: otp });
}));

app.post("/api/reset-password", asyncHandler(async (req, res) => {
    const phone = String(req.body.phone || "").trim();
    const otp = String(req.body.otp || "").trim();
    const newPassword = String(req.body.newPassword || "");

    if(newPassword.length < 4){
        res.status(400).json({ message: "Password must be at least 4 characters." });
        return;
    }

    const record = await dbHelpers.getUserByPhone(phone);
    const now = new Date().toISOString();
    if (!record || record.resetOtp !== String(otp) || !record.resetOtpExpiresAt || record.resetOtpExpiresAt < now) {
        res.status(400).json({ message: "Invalid or expired OTP." });
        return;
    }

    const passwordData = hashPassword(newPassword);
    record.passwordHash = passwordData.hash;
    record.passwordSalt = passwordData.salt;
    record.resetOtp = null;
    record.resetOtpExpiresAt = null;

    await dbHelpers.saveUser(record.userId, record);

    res.json({ ok: true });
}));

app.get("/api/users/:userId/habits", asyncHandler(async (req, res) => {
    const habitsList = await dbHelpers.getHabits(req.params.userId);
    res.json({ habits: habitsList.map(mapHabit) });
}));

app.put("/api/users/:userId/habits", asyncHandler(async (req, res) => {
    const habits = Array.isArray(req.body.habits) ? req.body.habits.map(cleanHabit).filter((habit) => habit.name) : [];
    await dbHelpers.saveHabits(req.params.userId, habits);
    res.json({ habits });
}));

app.get("/api/users/:userId/reminders", asyncHandler(async (req, res) => {
    const remindersList = await dbHelpers.getReminders(req.params.userId);
    res.json({ reminders: remindersList.map(mapReminder) });
}));

app.put("/api/users/:userId/reminders", asyncHandler(async (req, res) => {
    const reminders = Array.isArray(req.body.reminders) ? req.body.reminders.map(cleanReminder).filter((r) => r.text) : [];
    await dbHelpers.saveReminders(req.params.userId, reminders);
    res.json({ reminders });
}));

app.get("/api/users/:userId", asyncHandler(async (req, res) => {
    const record = await dbHelpers.getUserById(req.params.userId);
    if(!record){
        res.status(404).json({ message: "User not found." });
        return;
    }

    res.json({ user: mapUser(record) });
}));

app.get("/api/admin/users", asyncHandler(async (req, res) => {
    let allUsers = [];
    if (isFirebaseConnected) {
        const snapshot = await db.collection("users").get();
        allUsers = snapshot.docs.map(doc => doc.data());
    } else {
        allUsers = Object.values(localDb.users);
    }
    res.json({ users: allUsers.map(mapUser) });
}));

app.patch("/api/users/:userId", asyncHandler(async (req, res) => {
    const user = await dbHelpers.getUserById(req.params.userId);
    if(!user){
        res.status(404).json({ message: "User not found." });
        return;
    }

    const nextName = req.body.name !== undefined ? String(req.body.name).trim() : user.name;
    const nextAge = req.body.age === "" || req.body.age === undefined ? null : Number(req.body.age);
    const nextTheme = validThemes.has(req.body.theme) ? req.body.theme : user.theme;
    const nextPhoto = req.body.profilePhoto === undefined ? user.profilePhoto : String(req.body.profilePhoto || "");
    const nextXp = Number.isFinite(Number(req.body.xp)) ? Number(req.body.xp) : (user.xp || 0);
    const nextCoins = Number.isFinite(Number(req.body.coins)) ? Number(req.body.coins) : (user.coins || 0);
    const nextStreak = Number.isFinite(Number(req.body.streak)) ? Number(req.body.streak) : (user.streak || 0);

    const updatedUser = {
        ...user,
        name: nextName,
        age: nextAge,
        theme: nextTheme,
        profilePhoto: nextPhoto,
        xp: nextXp,
        coins: nextCoins,
        streak: nextStreak
    };

    if(req.body.password){
        const passwordData = hashPassword(String(req.body.password));
        updatedUser.passwordHash = passwordData.hash;
        updatedUser.passwordSalt = passwordData.salt;
    }

    await dbHelpers.saveUser(req.params.userId, updatedUser);

    if (nextName !== user.name) {
        const habits = await dbHelpers.getHabits(req.params.userId);
        await dbHelpers.saveHabits(req.params.userId, habits);

        const reminders = await dbHelpers.getReminders(req.params.userId);
        await dbHelpers.saveReminders(req.params.userId, reminders);
    }

    res.json({ user: mapUser(updatedUser) });
}));

app.get("*", (req, res) => {
    res.sendFile(path.join(publicRoot, "login.html"));
});

async function startApp() {
    try {
        await initializeDatabase();
        app.listen(port, "0.0.0.0", () => {
            console.log(`LifeTracker running on http://localhost:${port}`);
            console.log("Open the same URL with your computer IP address on mobile.");
        });
    } catch (err) {
        console.error("Critical: Could not initialize database. Server cannot start.");
        console.error(err);
        process.exit(1);
    }
}

startApp();
