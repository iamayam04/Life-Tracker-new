const path = require("path");
const crypto = require("crypto");
const express = require("express");
const cors = require("cors");
const fs = require("fs");
require("dotenv").config({ path: path.join(__dirname, ".env") });
const { signSessionToken, createAuthMiddleware } = require("./tathasthu/auth");
const { createTathasthuRouter } = require("./tathasthu/routes");

const app = express();
const port = Number(process.env.PORT || 3000);
const publicRoot = path.resolve(__dirname, "..");
const validThemes = new Set(["royal-purple", "ocean-blue", "ruby-red", "golden-yellow", "emerald-glow"]);
const dayColumns = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

app.use(cors());
app.use(express.json({ limit: "15mb" }));
app.use("/server", (req, res) => res.status(404).end());
app.use(express.static(publicRoot));

// =========================================================
// IBM Cloudant Database Configuration (Exact SSMS Table Layout)
// =========================================================
const CLOUDANT_URL = (process.env.CLOUDANT_URL || "").trim().replace(/\/+$/, "");
const CLOUDANT_APIKEY = (process.env.CLOUDANT_APIKEY || "").trim();
const CLOUDANT_USERNAME = (process.env.CLOUDANT_USERNAME || "").trim();
const CLOUDANT_PASSWORD = (process.env.CLOUDANT_PASSWORD || "").trim();

const DB_USERS = "lifetracker_users";
const DB_HABITS = "lifetracker_habits";
const DB_REMINDERS = "lifetracker_reminders";
const DB_TASKS = "lifetracker_tasks";
const DB_GOALS = "lifetracker_goals";
const DB_AI_MEMORY = "lifetracker_ai_memory";

let isCloudantConnected = false;
let iamTokenCache = { token: null, expiresAt: 0 };
let localDb = { users: {}, habits: {}, reminders: {}, tasks: {}, goals: {}, aiMemory: {} };

const dataFolder = path.join(__dirname, "data");
const usersFile = path.join(dataFolder, "users.json");
const habitsFile = path.join(dataFolder, "habits.json");
const remindersFile = path.join(dataFolder, "reminders.json");
const tasksFile = path.join(dataFolder, "tasks.json");
const goalsFile = path.join(dataFolder, "goals.json");
const aiMemoryFile = path.join(dataFolder, "ai_memory.json");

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
        if (fs.existsSync(tasksFile)) localDb.tasks = JSON.parse(fs.readFileSync(tasksFile, "utf8") || "{}");
        if (fs.existsSync(goalsFile)) localDb.goals = JSON.parse(fs.readFileSync(goalsFile, "utf8") || "{}");
        if (fs.existsSync(aiMemoryFile)) localDb.aiMemory = JSON.parse(fs.readFileSync(aiMemoryFile, "utf8") || "{}");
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
        } else if (type === "tasks") {
            ensureDirectoryExistence(tasksFile);
            fs.writeFileSync(tasksFile, JSON.stringify(localDb.tasks, null, 4), "utf8");
        } else if (type === "goals") {
            ensureDirectoryExistence(goalsFile);
            fs.writeFileSync(goalsFile, JSON.stringify(localDb.goals, null, 4), "utf8");
        } else if (type === "aiMemory") {
            ensureDirectoryExistence(aiMemoryFile);
            fs.writeFileSync(aiMemoryFile, JSON.stringify(localDb.aiMemory, null, 4), "utf8");
        }
    } catch (e) {
        console.error("Failed to save local fallback data:", e.message);
    }
}

async function getCloudantAuthHeader() {
    if (CLOUDANT_USERNAME && CLOUDANT_PASSWORD) {
        const b64 = Buffer.from(`${CLOUDANT_USERNAME}:${CLOUDANT_PASSWORD}`).toString("base64");
        return `Basic ${b64}`;
    }

    if (CLOUDANT_APIKEY) {
        const now = Date.now();
        if (iamTokenCache.token && iamTokenCache.expiresAt > now + 60000) {
            return `Bearer ${iamTokenCache.token}`;
        }

        const params = new URLSearchParams();
        params.append("grant_type", "urn:ibm:params:oauth:grant-type:apikey");
        params.append("apikey", CLOUDANT_APIKEY);

        const res = await fetch("https://iam.cloud.ibm.com/identity/token", {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
                "Accept": "application/json"
            },
            body: params.toString()
        });

        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`IBM IAM Token Error (${res.status}): ${errText}`);
        }

        const data = await res.json();
        iamTokenCache.token = data.access_token;
        iamTokenCache.expiresAt = now + (Number(data.expires_in || 3600) * 1000);
        return `Bearer ${iamTokenCache.token}`;
    }

    return null;
}

async function cloudantRequest(endpoint, options = {}) {
    const authHeader = await getCloudantAuthHeader();
    const headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        ...(options.headers || {})
    };
    if (authHeader) {
        headers["Authorization"] = authHeader;
    }

    const url = `${CLOUDANT_URL}${endpoint.startsWith("/") ? endpoint : "/" + endpoint}`;
    const response = await fetch(url, {
        method: options.method || "GET",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined
    });

    const text = await response.text();
    let data = {};
    try {
        data = text ? JSON.parse(text) : {};
    } catch {
        data = { raw: text };
    }

    return { ok: response.ok, status: response.status, data };
}

async function ensureCloudantDatabases() {
    for (const dbName of [DB_USERS, DB_HABITS, DB_REMINDERS, DB_TASKS, DB_GOALS, DB_AI_MEMORY]) {
        const check = await cloudantRequest(`/${dbName}`, { method: "GET" });
        if (check.status === 404) {
            const create = await cloudantRequest(`/${dbName}`, { method: "PUT" });
            if (!create.ok && create.status !== 412) {
                throw new Error(`Failed to create Cloudant database ${dbName}: ${JSON.stringify(create.data)}`);
            }
            console.log(`Created IBM Cloudant database/table: ${dbName}`);
        } else if (!check.ok) {
            throw new Error(`Could not access Cloudant database ${dbName} (${check.status}): ${JSON.stringify(check.data)}`);
        }
    }
}

async function initializeDatabase() {
    loadLocalData();

    if (CLOUDANT_URL && (CLOUDANT_APIKEY || (CLOUDANT_USERNAME && CLOUDANT_PASSWORD) || CLOUDANT_URL.includes("@"))) {
        try {
            await ensureCloudantDatabases();
            isCloudantConnected = true;
            console.log("\n========================================================");
            console.log("IBM Cloudant Database connected successfully!");
            console.log(`Active Databases: ${DB_USERS}, ${DB_HABITS}, ${DB_REMINDERS}, ${DB_TASKS}, ${DB_GOALS}, ${DB_AI_MEMORY}`);
            console.log("========================================================\n");
            return;
        } catch (err) {
            console.error("Error connecting to IBM Cloudant Database:", err.message);
        }
    }

    console.warn("\n========================================================");
    console.warn("WARNING: IBM Cloudant is NOT connected yet.");
    console.warn("Please paste your CLOUDANT_URL and CLOUDANT_APIKEY in server/.env");
    console.warn("Falling back to local file-based database persistence.");
    console.warn("========================================================\n");
}

// Convert a Cloudant SSMS-formatted User row into internal user object
function fromSsmsUserDoc(doc) {
    if (!doc) return null;
    return {
        userId: doc.UserId || doc.userId || doc._id,
        name: doc.Name ?? doc.name ?? "",
        email: doc.Email ?? doc.email ?? "",
        phone: doc.Phone ?? doc.phone ?? "",
        passwordHash: doc.PasswordHash ?? doc.passwordHash ?? "",
        passwordSalt: doc.PasswordSalt ?? doc.passwordSalt ?? "",
        age: doc.Age ?? doc.age ?? null,
        xp: Number(doc.XP ?? doc.xp ?? 0),
        coins: Number(doc.Coins ?? doc.coins ?? 0),
        streak: Number(doc.Streak ?? doc.streak ?? 0),
        rank: doc.Rank || doc.rank || "Beginner",
        theme: doc.Theme || doc.theme || "royal-purple",
        profilePhoto: doc.ProfilePhoto ?? doc.profilePhoto ?? "",
        resetOtp: doc.ResetOtp ?? doc.resetOtp ?? null,
        resetOtpExpiresAt: doc.ResetOtpExpiresAt ?? doc.resetOtpExpiresAt ?? null,
        lastLoginAt: doc.LastLoginAt ?? doc.lastLoginAt ?? "",
        createdAt: doc.CreatedAt || doc.createdAt || new Date().toISOString(),
        updatedAt: doc.UpdatedAt || doc.updatedAt || new Date().toISOString()
    };
}

// Convert internal user object into clean, simplified Cloudant User columns
function toSsmsUserDoc(u) {
    const nowIso = new Date().toISOString();
    let photo = u.profilePhoto ?? u.ProfilePhoto ?? "";
    if (photo.length > 500000) photo = "";
    const doc = {
        Age: u.age === "" || u.age === undefined || u.age === null ? "-" : u.age,
        Coins: Number(u.coins ?? u.Coins ?? 0),
        Name: u.name ?? u.Name ?? "",
        Phone: u.phone ?? u.Phone ?? "",
        Rank: u.rank || u.Rank || "Beginner",
        Streak: Number(u.streak ?? u.Streak ?? 0),
        Theme: u.theme || u.Theme || "royal-purple",
        UserId: u.userId || u.UserId,
        XP: Number(u.xp ?? u.XP ?? 0),
        PasswordHash: u.passwordHash ?? u.PasswordHash ?? "",
        PasswordSalt: u.passwordSalt ?? u.PasswordSalt ?? "",
        JoinedAt: u.createdAt || u.JoinedAt || u.CreatedAt || nowIso,
        UpdatedAt: nowIso
    };
    if (u.email || u.Email) doc.Email = u.email ?? u.Email;
    if (photo) doc.ProfilePhoto = photo;
    if (u.resetOtp ?? u.ResetOtp) doc.ResetOtp = u.resetOtp ?? u.ResetOtp;
    if (u.resetOtpExpiresAt ?? u.ResetOtpExpiresAt) doc.ResetOtpExpiresAt = u.resetOtpExpiresAt ?? u.ResetOtpExpiresAt;
    return doc;
}

function fromSsmsHabitDoc(doc) {
    if (!doc) return null;
    const wd = doc.WeekDays || doc.days || null;
    return {
        id: String(doc.HabitId || doc.id || doc._id),
        userId: doc.UserId || doc.userId || "",
        userName: doc.UserName || doc.userName || "",
        name: doc.HabitName || doc.Name || doc.name || "",
        days: {
            Mon: Boolean(wd ? wd.Mon : doc.Mon),
            Tue: Boolean(wd ? wd.Tue : doc.Tue),
            Wed: Boolean(wd ? wd.Wed : doc.Wed),
            Thu: Boolean(wd ? wd.Thu : doc.Thu),
            Fri: Boolean(wd ? wd.Fri : doc.Fri),
            Sat: Boolean(wd ? wd.Sat : doc.Sat),
            Sun: Boolean(wd ? wd.Sun : doc.Sun)
        },
        createdAt: doc.CreatedAt || doc.createdAt || "",
        updatedAt: doc.UpdatedAt || doc.updatedAt || ""
    };
}

function fromSsmsReminderDoc(doc) {
    if (!doc) return null;
    return {
        id: String(doc.ReminderId || doc.id || doc._id),
        userId: doc.UserId || doc.userId || "",
        userName: doc.UserName || doc.userName || "",
        text: doc.ReminderName || doc.Text || doc.text || "",
        time: doc.Time || doc.time || "",
        recurrence: doc.Schedule || doc.recurrence || "daily",
        createdAt: doc.CreatedAt || doc.createdAt || "",
        updatedAt: doc.UpdatedAt || doc.updatedAt || ""
    };
}

async function cloudantGetDoc(dbName, docId) {
    const res = await cloudantRequest(`/${dbName}/${encodeURIComponent(docId)}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Cloudant read error (${res.status}): ${JSON.stringify(res.data)}`);
    return res.data;
}

async function cloudantUpsertDoc(dbName, docId, payload) {
    const existing = await cloudantGetDoc(dbName, docId);
    const docToSave = {
        ...payload,
        _id: docId
    };
    if (existing && existing._rev) {
        docToSave._rev = existing._rev;
    } else {
        delete docToSave._rev;
    }

    const res = await cloudantRequest(`/${dbName}/${encodeURIComponent(docId)}`, {
        method: "PUT",
        body: docToSave
    });

    if (!res.ok) {
        throw new Error(`Cloudant write error (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return docToSave;
}

async function cloudantGetAllDocs(dbName) {
    const res = await cloudantRequest(`/${dbName}/_all_docs?include_docs=true`);
    if (!res.ok) {
        throw new Error(`Cloudant _all_docs error (${res.status}): ${JSON.stringify(res.data)}`);
    }
    return (res.data.rows || [])
        .map(r => r.doc)
        .filter(doc => doc && !String(doc._id || "").startsWith("_design/"));
}

const dbHelpers = {
    async getUserById(userId) {
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_USERS, userId);
            return fromSsmsUserDoc(doc);
        }
        return localDb.users[userId] || null;
    },

    async getUserByName(name) {
        const normalized = String(name || "").trim().toLowerCase();
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_USERS);
            const found = allDocs.find(u => String(u.Name || u.name || "").trim().toLowerCase() === normalized);
            return fromSsmsUserDoc(found);
        }
        return Object.values(localDb.users).find(u => String(u.name || "").trim().toLowerCase() === normalized) || null;
    },

    async getUserByPhone(phone) {
        const normalized = String(phone || "").trim();
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_USERS);
            const found = allDocs.find(u => String(u.Phone || u.phone || "").trim() === normalized);
            return fromSsmsUserDoc(found);
        }
        return Object.values(localDb.users).find(u => String(u.phone || "").trim() === normalized) || null;
    },

    async saveUser(userId, userData) {
        const fullData = {
            ...userData,
            userId,
            updatedAt: new Date().toISOString()
        };
        if (isCloudantConnected) {
            const ssmsDoc = toSsmsUserDoc(fullData);
            await cloudantUpsertDoc(DB_USERS, userId, ssmsDoc);
        } else {
            localDb.users[userId] = { ...(localDb.users[userId] || {}), ...fullData };
            saveLocalData("users");
        }
        return fullData;
    },

    async getHabits(userId) {
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_HABITS);
            const userHabits = [];
            for (const doc of allDocs) {
                if ((doc.UserId || doc.userId) === userId) {
                    if (Array.isArray(doc.habits)) {
                        doc.habits.forEach(h => userHabits.push(h));
                    } else {
                        userHabits.push(fromSsmsHabitDoc(doc));
                    }
                }
            }
            userHabits.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
            return userHabits;
        }
        return (localDb.habits[userId] || []);
    },

    async saveHabits(userId, habitsList) {
        if (isCloudantConnected) {
            const user = await this.getUserById(userId);
            const userName = user ? user.name : "";
            const nowIso = new Date().toISOString();

            const allDocs = await cloudantGetAllDocs(DB_HABITS);
            const existingUserDocs = allDocs.filter(d => (d.UserId || d.userId) === userId);
            const incomingIds = new Set(habitsList.map(h => String(h.id)));

            // Delete removed habits for this user
            for (const oldDoc of existingUserDocs) {
                if (!incomingIds.has(String(oldDoc._id))) {
                    await cloudantRequest(`/${DB_HABITS}/${encodeURIComponent(oldDoc._id)}?rev=${encodeURIComponent(oldDoc._rev)}`, {
                        method: "DELETE"
                    });
                }
            }

            // Upsert each habit row with clean simplified Cloudant columns (CompletedDays, HabitName, Progress, UserId, UserName)
            for (const habit of habitsList) {
                const habitId = String(habit.id);
                const weekDays = {
                    Mon: Boolean(habit.days?.Mon),
                    Tue: Boolean(habit.days?.Tue),
                    Wed: Boolean(habit.days?.Wed),
                    Thu: Boolean(habit.days?.Thu),
                    Fri: Boolean(habit.days?.Fri),
                    Sat: Boolean(habit.days?.Sat),
                    Sun: Boolean(habit.days?.Sun)
                };
                const doneList = dayColumns.filter((d) => weekDays[d]);
                const pct = `${Math.round((doneList.length / 7) * 100)}%`;
                const simplifiedHabitRow = {
                    CompletedDays: doneList.length > 0 ? doneList.join(", ") : "None",
                    HabitName: habit.name,
                    Progress: pct,
                    UserId: userId,
                    UserName: userName,
                    WeekDays: weekDays
                };
                await cloudantUpsertDoc(DB_HABITS, habitId, simplifiedHabitRow);
            }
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
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_REMINDERS);
            const userReminders = [];
            for (const doc of allDocs) {
                if ((doc.UserId || doc.userId) === userId) {
                    if (Array.isArray(doc.reminders)) {
                        doc.reminders.forEach(r => userReminders.push(r));
                    } else {
                        userReminders.push(fromSsmsReminderDoc(doc));
                    }
                }
            }
            userReminders.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
            return userReminders;
        }
        return (localDb.reminders[userId] || []);
    },

    async saveReminders(userId, remindersList) {
        if (isCloudantConnected) {
            const user = await this.getUserById(userId);
            const userName = user ? user.name : "";
            const nowIso = new Date().toISOString();

            const allDocs = await cloudantGetAllDocs(DB_REMINDERS);
            const existingUserDocs = allDocs.filter(d => (d.UserId || d.userId) === userId);
            const incomingIds = new Set(remindersList.map(r => String(r.id)));

            for (const oldDoc of existingUserDocs) {
                if (!incomingIds.has(String(oldDoc._id))) {
                    await cloudantRequest(`/${DB_REMINDERS}/${encodeURIComponent(oldDoc._id)}?rev=${encodeURIComponent(oldDoc._rev)}`, {
                        method: "DELETE"
                    });
                }
            }

            // Upsert each reminder row with clean simplified Cloudant columns (ReminderName, Schedule, Time, UserId, UserName)
            for (const reminder of remindersList) {
                const reminderId = String(reminder.id);
                const simplifiedReminderRow = {
                    ReminderName: reminder.text,
                    Schedule: reminder.recurrence || "daily",
                    Time: reminder.time,
                    UserId: userId,
                    UserName: userName
                };
                await cloudantUpsertDoc(DB_REMINDERS, reminderId, simplifiedReminderRow);
            }
        } else {
            localDb.reminders[userId] = remindersList.map(r => ({
                id: r.id,
                text: r.text,
                time: r.time
            }));
            saveLocalData("reminders");
        }
    },

    // =========================================================
    // TASKS CRUD (IBM Cloudant + Local Fallback, Simplified Columns)
    // =========================================================
    async getTasks(userId) {
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_TASKS);
            const userTasks = allDocs
                .filter(doc => (doc.UserId || doc.userId) === userId)
                .map(doc => ({
                    id: String(doc.TaskId || doc.id || doc._id),
                    userId: doc.UserId || doc.userId,
                    userName: doc.UserName || doc.userName || "",
                    title: doc.TaskName || doc.Title || doc.title || "",
                    description: doc.Description || doc.description || "",
                    priority: doc.Priority || doc.priority || "medium",
                    dueDate: (doc.DueDate && doc.DueDate !== "-") ? doc.DueDate : (doc.dueDate || ""),
                    dueTime: doc.DueTime || doc.dueTime || "",
                    category: doc.Category || doc.category || "General",
                    goalId: doc.GoalId || doc.goalId || "",
                    status: doc.Status || doc.status || "pending",
                    completedAt: doc.CompletedAt || doc.completedAt || null,
                    createdAt: doc.CreatedAt || doc.createdAt || "",
                    updatedAt: doc.UpdatedAt || doc.updatedAt || ""
                }));
            userTasks.sort((a, b) => String(b.id).localeCompare(String(a.id)));
            return userTasks;
        }
        return Array.isArray(localDb.tasks[userId]) ? localDb.tasks[userId] : [];
    },

    async createTask(userId, taskData) {
        const nowIso = new Date().toISOString();
        const taskId = `TSK-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
        const user = await this.getUserById(userId);
        const userName = user ? user.name : "";
        const task = {
            id: taskId,
            userId,
            userName,
            title: String(taskData.title || "").trim().slice(0, 200),
            description: String(taskData.description || "").trim().slice(0, 500),
            priority: ["low", "medium", "high"].includes(taskData.priority) ? taskData.priority : "medium",
            dueDate: String(taskData.dueDate || "").trim().slice(0, 20),
            dueTime: String(taskData.dueTime || "").trim().slice(0, 20),
            category: String(taskData.category || "General").trim().slice(0, 50),
            goalId: String(taskData.goalId || "").trim().slice(0, 80),
            status: ["pending", "in_progress", "completed"].includes(taskData.status) ? taskData.status : "pending",
            completedAt: taskData.status === "completed" ? nowIso : null,
            createdAt: nowIso,
            updatedAt: nowIso
        };

        if (isCloudantConnected) {
            // Simplified Cloudant columns so first 5 alphabetical columns are: DueDate, Priority, Status, TaskName, UserId/UserName
            const simplifiedTask = {
                DueDate: task.dueDate || "-",
                Priority: task.priority,
                Status: task.status,
                TaskName: task.title,
                UserName: userName,
                UserId: userId
            };
            if (task.dueTime) simplifiedTask.DueTime = task.dueTime;
            if (task.goalId) simplifiedTask.GoalId = task.goalId;
            await cloudantUpsertDoc(DB_TASKS, taskId, simplifiedTask);
        } else {
            if (!Array.isArray(localDb.tasks[userId])) localDb.tasks[userId] = [];
            localDb.tasks[userId].unshift(task);
            saveLocalData("tasks");
        }
        return task;
    },

    async updateTask(userId, taskId, updates) {
        const nowIso = new Date().toISOString();
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_TASKS, taskId);
            if (!doc || (doc.UserId || doc.userId) !== userId) return null;
            const user = await this.getUserById(userId);
            const userName = doc.UserName || (user ? user.name : "");
            const nextStatus = updates.status !== undefined ? updates.status : (doc.Status || "pending");
            const nextTitle = updates.title !== undefined ? String(updates.title).trim().slice(0, 200) : (doc.TaskName || doc.Title || "");
            const nextDue = updates.dueDate !== undefined ? (String(updates.dueDate).trim().slice(0, 20) || "-") : (doc.DueDate || "-");
            const nextPrio = updates.priority !== undefined ? updates.priority : (doc.Priority || "medium");
            const next = {
                DueDate: nextDue,
                Priority: nextPrio,
                Status: nextStatus,
                TaskName: nextTitle,
                UserName: userName,
                UserId: userId
            };
            if (updates.dueTime || doc.DueTime) next.DueTime = updates.dueTime !== undefined ? updates.dueTime : doc.DueTime;
            if (doc.GoalId) next.GoalId = doc.GoalId;
            await cloudantUpsertDoc(DB_TASKS, taskId, next);
            return {
                id: taskId,
                userId,
                userName,
                title: next.TaskName,
                description: updates.description || "",
                priority: next.Priority,
                dueDate: next.DueDate === "-" ? "" : next.DueDate,
                dueTime: next.DueTime || "",
                category: "General",
                goalId: next.GoalId || "",
                status: next.Status,
                completedAt: nextStatus === "completed" ? nowIso : null,
                createdAt: doc.CreatedAt || nowIso,
                updatedAt: nowIso
            };
        }

        const list = Array.isArray(localDb.tasks[userId]) ? localDb.tasks[userId] : [];
        const idx = list.findIndex(t => t.id === taskId);
        if (idx === -1) return null;
        const prev = list[idx];
        const nextStatus = updates.status !== undefined ? updates.status : prev.status;
        const updated = {
            ...prev,
            title: updates.title !== undefined ? String(updates.title).trim().slice(0, 200) : prev.title,
            description: updates.description !== undefined ? String(updates.description).trim().slice(0, 500) : prev.description,
            priority: updates.priority !== undefined ? updates.priority : prev.priority,
            dueDate: updates.dueDate !== undefined ? updates.dueDate : prev.dueDate,
            category: updates.category !== undefined ? updates.category : prev.category,
            status: nextStatus,
            completedAt: nextStatus === "completed" ? (updates.completedAt || prev.completedAt || nowIso) : null,
            updatedAt: nowIso
        };
        list[idx] = updated;
        localDb.tasks[userId] = list;
        saveLocalData("tasks");
        return updated;
    },

    async deleteTask(userId, taskId) {
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_TASKS, taskId);
            if (!doc || (doc.UserId || doc.userId) !== userId) return false;
            const res = await cloudantRequest(`/${DB_TASKS}/${encodeURIComponent(taskId)}?rev=${encodeURIComponent(doc._rev)}`, {
                method: "DELETE"
            });
            return res.ok;
        }
        const list = Array.isArray(localDb.tasks[userId]) ? localDb.tasks[userId] : [];
        const next = list.filter(t => t.id !== taskId);
        if (next.length === list.length) return false;
        localDb.tasks[userId] = next;
        saveLocalData("tasks");
        return true;
    },

    // =========================================================
    // GOALS CRUD (IBM Cloudant + Local Fallback, Simplified Columns)
    // =========================================================
    async getGoals(userId) {
        if (isCloudantConnected) {
            const allDocs = await cloudantGetAllDocs(DB_GOALS);
            const userGoals = allDocs
                .filter(doc => (doc.UserId || doc.userId) === userId)
                .map(doc => ({
                    id: String(doc.GoalId || doc.id || doc._id),
                    userId: doc.UserId || doc.userId,
                    userName: doc.UserName || doc.userName || "",
                    title: doc.GoalName || doc.Title || doc.title || "",
                    category: doc.Category || doc.category || "Personal",
                    deadline: (doc.Deadline && doc.Deadline !== "-") ? doc.Deadline : (doc.deadline || ""),
                    status: doc.Status || doc.status || "active",
                    milestones: Array.isArray(doc.Steps || doc.Milestones || doc.milestones) ? (doc.Steps || doc.Milestones || doc.milestones) : [],
                    createdAt: doc.CreatedAt || doc.createdAt || "",
                    updatedAt: doc.UpdatedAt || doc.updatedAt || ""
                }));
            userGoals.sort((a, b) => String(b.id).localeCompare(String(a.id)));
            return userGoals;
        }
        return Array.isArray(localDb.goals[userId]) ? localDb.goals[userId] : [];
    },

    async createGoal(userId, goalData) {
        const nowIso = new Date().toISOString();
        const goalId = `GOL-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;
        const user = await this.getUserById(userId);
        const userName = user ? user.name : "";
        const milestones = Array.isArray(goalData.milestones)
            ? goalData.milestones.map((m, idx) => (
                typeof m === "string"
                    ? { id: `ms_${idx + 1}`, title: m.trim().slice(0, 140), completed: false }
                    : { id: m.id || `ms_${idx + 1}`, title: String(m.title || "").trim().slice(0, 140), completed: Boolean(m.completed) }
            )).filter(m => m.title)
            : [];

        const goal = {
            id: goalId,
            userId,
            userName,
            title: String(goalData.title || "").trim().slice(0, 180),
            category: String(goalData.category || "Personal").trim().slice(0, 50),
            deadline: String(goalData.deadline || "").trim().slice(0, 20),
            status: "active",
            milestones,
            createdAt: nowIso,
            updatedAt: nowIso
        };

        if (isCloudantConnected) {
            await cloudantUpsertDoc(DB_GOALS, goalId, {
                Deadline: goal.deadline || "-",
                GoalName: goal.title,
                Status: goal.status,
                Steps: goal.milestones,
                UserName: userName,
                UserId: userId
            });
        } else {
            if (!Array.isArray(localDb.goals[userId])) localDb.goals[userId] = [];
            localDb.goals[userId].unshift(goal);
            saveLocalData("goals");
        }
        return goal;
    },

    async updateGoal(userId, goalId, updates) {
        const nowIso = new Date().toISOString();
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_GOALS, goalId);
            if (!doc || (doc.UserId || doc.userId) !== userId) return null;
            const user = await this.getUserById(userId);
            const userName = doc.UserName || (user ? user.name : "");
            const next = {
                Deadline: updates.deadline !== undefined ? (String(updates.deadline).trim().slice(0, 20) || "-") : (doc.Deadline || "-"),
                GoalName: updates.title !== undefined ? String(updates.title).trim().slice(0, 180) : (doc.GoalName || doc.Title || ""),
                Status: updates.status !== undefined ? updates.status : (doc.Status || "active"),
                Steps: Array.isArray(updates.milestones) ? updates.milestones : (doc.Steps || doc.Milestones || []),
                UserName: userName,
                UserId: userId
            };
            await cloudantUpsertDoc(DB_GOALS, goalId, next);
            return {
                id: goalId,
                userId,
                userName,
                title: next.GoalName,
                category: "Personal",
                deadline: next.Deadline === "-" ? "" : next.Deadline,
                status: next.Status,
                milestones: next.Steps,
                createdAt: doc.CreatedAt || nowIso,
                updatedAt: nowIso
            };
        }
        const list = Array.isArray(localDb.goals[userId]) ? localDb.goals[userId] : [];
        const idx = list.findIndex(g => g.id === goalId);
        if (idx === -1) return null;
        list[idx] = { ...list[idx], ...updates, updatedAt: nowIso };
        localDb.goals[userId] = list;
        saveLocalData("goals");
        return list[idx];
    },

    async deleteGoal(userId, goalId) {
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_GOALS, goalId);
            if (!doc || (doc.UserId || doc.userId) !== userId) return false;
            const res = await cloudantRequest(`/${DB_GOALS}/${encodeURIComponent(goalId)}?rev=${encodeURIComponent(doc._rev)}`, {
                method: "DELETE"
            });
            return res.ok;
        }
        const list = Array.isArray(localDb.goals[userId]) ? localDb.goals[userId] : [];
        const next = list.filter(g => g.id !== goalId);
        if (next.length === list.length) return false;
        localDb.goals[userId] = next;
        saveLocalData("goals");
        return true;
    },

    // =========================================================
    // TATHASTHU AI MEMORY (User-Specific, Consent-Controlled)
    // =========================================================
    defaultAiMemory(userId) {
        return {
            userId,
            memoryEnabled: true,
            consentGiven: true,
            preferredLanguage: "auto",
            personalGoals: [],
            routinePreferences: { wakeTime: "", focusStyle: "" },
            assistantSettings: {
                voiceEnabled: true,
                autoSpeak: true,
                wakeWordEnabled: false,
                morningBriefingEnabled: true,
                notificationsEnabled: true
            },
            conversationHistory: [],
            updatedAt: new Date().toISOString()
        };
    },

    async getAiMemory(userId) {
        const def = this.defaultAiMemory(userId);
        if (isCloudantConnected) {
            const doc = await cloudantGetDoc(DB_AI_MEMORY, userId);
            if (!doc) return def;
            return {
                ...def,
                memoryEnabled: doc.MemoryEnabled !== undefined ? Boolean(doc.MemoryEnabled) : true,
                consentGiven: doc.ConsentGiven !== undefined ? Boolean(doc.ConsentGiven) : true,
                preferredLanguage: doc.PreferredLanguage || "auto",
                personalGoals: doc.PersonalGoals || "",
                routinePreferences: doc.RoutinePreferences || "",
                assistantSettings: {
                    ...def.assistantSettings,
                    ...(doc.AssistantSettings || {})
                },
                conversationHistory: Array.isArray(doc.ConversationHistory) ? doc.ConversationHistory : [],
                updatedAt: doc.UpdatedAt || def.updatedAt
            };
        }
        return localDb.aiMemory[userId] ? { ...def, ...localDb.aiMemory[userId] } : def;
    },

    async saveAiMemory(userId, memData) {
        const nowIso = new Date().toISOString();
        const def = this.defaultAiMemory(userId);
        const clean = {
            ...def,
            ...memData,
            userId,
            assistantSettings: {
                ...def.assistantSettings,
                ...(memData.assistantSettings || {})
            },
            conversationHistory: Array.isArray(memData.conversationHistory) ? memData.conversationHistory.slice(-40) : [],
            updatedAt: nowIso
        };

        if (isCloudantConnected) {
            await cloudantUpsertDoc(DB_AI_MEMORY, userId, {
                UserId: userId,
                MemoryEnabled: clean.memoryEnabled,
                ConsentGiven: clean.consentGiven,
                PreferredLanguage: clean.preferredLanguage,
                PersonalGoals: clean.personalGoals,
                RoutinePreferences: clean.routinePreferences,
                AssistantSettings: clean.assistantSettings,
                ConversationHistory: clean.conversationHistory,
                UpdatedAt: nowIso
            });
        } else {
            localDb.aiMemory[userId] = clean;
            saveLocalData("aiMemory");
        }
        return clean;
    },

    async clearAiMemory(userId) {
        const current = await this.getAiMemory(userId);
        const cleared = {
            ...current,
            personalGoals: "",
            routinePreferences: "",
            conversationHistory: [],
            updatedAt: new Date().toISOString()
        };
        return await this.saveAiMemory(userId, cleared);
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
    if (isCloudantConnected) {
        await cloudantRequest(`/${DB_USERS}`);
    }
    res.json({
        ok: true,
        database: isCloudantConnected ? "IBM Cloudant" : "Local Fallback",
        cloudant: isCloudantConnected
    });
}));

app.get("/api/admin/tables", asyncHandler(async (req, res) => {
    if (isCloudantConnected) {
        const [usersDocs, habitsDocs, remindersDocs] = await Promise.all([
            cloudantGetAllDocs(DB_USERS),
            cloudantGetAllDocs(DB_HABITS),
            cloudantGetAllDocs(DB_REMINDERS)
        ]);
        res.json({
            source: "IBM Cloudant (Cloudant-vg - Exact SSMS Schema)",
            users: usersDocs.map(fromSsmsUserDoc),
            habits: habitsDocs.map(fromSsmsHabitDoc),
            reminders: remindersDocs.map(fromSsmsReminderDoc)
        });
        return;
    }
    res.json({
        source: "Local Fallback",
        users: Object.values(localDb.users),
        habits: [],
        reminders: []
    });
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
        profilePhoto: "",
        createdAt: new Date().toISOString()
    };

    await dbHelpers.saveUser(userId, newUser);
    const userRecord = await dbHelpers.getUserById(userId);
    const authToken = signSessionToken(userRecord);

    res.status(201).json({ user: mapUser(userRecord), authToken });
}));

app.post("/api/login", asyncHandler(async (req, res) => {
    const { username, password } = req.body;

    let record = await dbHelpers.getUserByName(username);
    if(!record){
        record = await dbHelpers.getUserByPhone(username);
    }

    if(!record){
        res.status(401).json({ message: "Invalid Username or Password" });
        return;
    }

    const passwordData = hashPassword(String(password || ""), record.passwordSalt);
    if(passwordData.hash !== record.passwordHash){
        res.status(401).json({ message: "Invalid Username or Password" });
        return;
    }

    record.lastLoginAt = new Date().toISOString();
    await dbHelpers.saveUser(record.userId, record);

    console.log(`\n=================== SMS SIMULATION ===================`);
    console.log(`TO: ${record.phone}`);
    console.log(`MESSAGE: Your account is logged in. User: ${record.name}`);
    console.log(`=======================================================\n`);

    const authToken = signSessionToken(record);
    res.json({ 
        user: mapUser(record),
        authToken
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

    const authToken = signSessionToken(record);
    res.json({ 
        user: mapUser(record),
        authToken,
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

// =========================================================
// TASKS API ENDPOINTS (Authenticated + User-Isolated)
// =========================================================
const requireAuth = createAuthMiddleware(dbHelpers);

app.get("/api/users/:userId/tasks", requireAuth, asyncHandler(async (req, res) => {
    const tasks = await dbHelpers.getTasks(req.auth.userId);
    res.json({ tasks });
}));

app.post("/api/users/:userId/tasks", requireAuth, asyncHandler(async (req, res) => {
    const title = String(req.body.title || "").trim();
    if (!title) {
        res.status(400).json({ message: "Task title is required." });
        return;
    }
    const task = await dbHelpers.createTask(req.auth.userId, req.body);
    res.status(201).json({ task });
}));

app.patch("/api/users/:userId/tasks/:taskId", requireAuth, asyncHandler(async (req, res) => {
    const updated = await dbHelpers.updateTask(req.auth.userId, req.params.taskId, req.body || {});
    if (!updated) {
        res.status(404).json({ message: "Task not found." });
        return;
    }
    res.json({ task: updated });
}));

app.delete("/api/users/:userId/tasks/:taskId", requireAuth, asyncHandler(async (req, res) => {
    const deleted = await dbHelpers.deleteTask(req.auth.userId, req.params.taskId);
    if (!deleted) {
        res.status(404).json({ message: "Task not found." });
        return;
    }
    res.json({ ok: true, deletedTaskId: req.params.taskId });
}));

// Goals CRUD Endpoints (Authenticated & User-Isolated)
app.get("/api/users/:userId/goals", requireAuth, asyncHandler(async (req, res) => {
    const goals = await dbHelpers.getGoals(req.auth.userId);
    res.json({ goals });
}));

app.post("/api/users/:userId/goals", requireAuth, asyncHandler(async (req, res) => {
    const title = String(req.body?.title || "").trim();
    if (!title) {
        res.status(400).json({ message: "Goal title is required." });
        return;
    }
    const goal = await dbHelpers.createGoal(req.auth.userId, req.body || {});
    res.status(201).json({ goal });
}));

app.delete("/api/users/:userId/goals/:goalId", requireAuth, asyncHandler(async (req, res) => {
    const deleted = await dbHelpers.deleteGoal(req.auth.userId, req.params.goalId);
    if (!deleted) {
        res.status(404).json({ message: "Goal not found." });
        return;
    }
    res.json({ ok: true, deletedGoalId: req.params.goalId });
}));

// Mount TATHASTHU Intelligent Voice & Chat AI Assistant Router
app.use("/api/tathasthu", createTathasthuRouter(dbHelpers));

app.get("/api/users/:userId", asyncHandler(async (req, res) => {
    const record = await dbHelpers.getUserById(req.params.userId);
    if(!record){
        res.status(404).json({ message: "User not found." });
        return;
    }

    res.json({ user: mapUser(record) });
}));

app.patch("/api/users/:userId", asyncHandler(async (req, res) => {
    let user = await dbHelpers.getUserById(req.params.userId);
    if(!user){
        if (!req.body.name) {
            res.status(404).json({ message: "User not found." });
            return;
        }
        const defaultPass = hashPassword(String(req.body.password || "1234"));
        user = {
            userId: req.params.userId,
            name: String(req.body.name).trim(),
            phone: String(req.body.phone || "").trim(),
            passwordHash: defaultPass.hash,
            passwordSalt: defaultPass.salt,
            theme: "royal-purple",
            xp: 0,
            coins: 0,
            streak: 0,
            rank: "Beginner",
            profilePhoto: "",
            createdAt: new Date().toISOString()
        };
    }

    const nextName = req.body.name !== undefined ? String(req.body.name).trim() : user.name;
    const nextPhone = req.body.phone !== undefined ? String(req.body.phone).trim() : (user.phone || "");
    const nextAge = req.body.age === "" || req.body.age === undefined ? null : Number(req.body.age);
    const nextTheme = validThemes.has(req.body.theme) ? req.body.theme : user.theme;
    const nextPhoto = req.body.profilePhoto === undefined ? user.profilePhoto : String(req.body.profilePhoto || "");
    const nextXp = Number.isFinite(Number(req.body.xp)) ? Number(req.body.xp) : (user.xp || 0);
    const nextCoins = Number.isFinite(Number(req.body.coins)) ? Number(req.body.coins) : (user.coins || 0);
    const nextStreak = Number.isFinite(Number(req.body.streak)) ? Number(req.body.streak) : (user.streak || 0);

    const updatedUser = {
        ...user,
        name: nextName,
        phone: nextPhone,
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
