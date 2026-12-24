const crypto = require("crypto");
const { Type } = require("@google/genai");

const VALID_THEMES = new Set(["royal-purple", "ocean-blue", "ruby-red", "golden-yellow", "emerald-glow"]);
const VALID_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VALID_PRIORITIES = new Set(["low", "medium", "high"]);
const VALID_TASK_STATUSES = new Set(["pending", "in_progress", "completed"]);
const VALID_PAGES = new Set([
    "dashboard",
    "tasks",
    "habits",
    "reminders",
    "analytics",
    "achievements",
    "profile",
    "settings"
]);

const DESTRUCTIVE_TOOLS = new Set([
    "deleteTask",
    "deleteHabit",
    "deleteReminder",
    "clearAllCompletedTasks"
]);

const ALLOWED_TOOLS = new Set([
    "createTask",
    "updateTask",
    "completeTask",
    "deleteTask",
    "getPendingTasks",
    "clearAllCompletedTasks",
    "createHabit",
    "completeHabit",
    "deleteHabit",
    "createReminder",
    "deleteReminder",
    "getUserProgress",
    "getUserStreak",
    "searchItems",
    "generateDailyRoutine",
    "generateProductivitySummary",
    "navigateToPage",
    "changeTheme",
    "updateAssistantMemory"
]);

// Server-side confirmation store (strictly bound to userId, 5-min TTL)
const pendingConfirmations = new Map();
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

function cleanupConfirmations() {
    const now = Date.now();
    for (const [id, entry] of pendingConfirmations.entries()) {
        if (now > entry.expiresAt) {
            pendingConfirmations.delete(id);
        }
    }
}

function getIstDayName() {
    return new Date().toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Kolkata" });
}

function getIstDateStr() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === "year").value;
    const m = parts.find(p => p.type === "month").value;
    const d = parts.find(p => p.type === "day").value;
    return `${y}-${m}-${d}`;
}

function normalizeDayInput(dayInput) {
    if (!dayInput) return getIstDayName();
    const s = String(dayInput).trim().toLowerCase();
    if (s === "today" || s === "aaj" || s === "आज") return getIstDayName();
    const map = {
        mon: "Mon", monday: "Mon", somvar: "Mon",
        tue: "Tue", tues: "Tue", tuesday: "Tue", mangalvar: "Tue",
        wed: "Wed", wednesday: "Wed", budhvar: "Wed",
        thu: "Thu", thur: "Thu", thursday: "Thu", guruvar: "Thu",
        fri: "Fri", friday: "Fri", shukravar: "Fri",
        sat: "Sat", saturday: "Sat", shanivar: "Sat",
        sun: "Sun", sunday: "Sun", ravivar: "Sun"
    };
    return map[s] || getIstDayName();
}

function sanitizeString(val, maxLen = 200) {
    if (val === undefined || val === null) return "";
    return String(val).replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, maxLen);
}

function computeUserStats(habits, tasks, user) {
    const todayDay = getIstDayName();
    const totalHabitSlots = habits.length * 7;
    const completedHabitSlots = habits.reduce((sum, h) => {
        return sum + VALID_DAYS.filter(d => Boolean(h.days && h.days[d])).length;
    }, 0);
    const todayCompletedHabits = habits.filter(h => Boolean(h.days && h.days[todayDay])).length;

    const completedTasks = tasks.filter(t => t.status === "completed").length;
    const pendingTasks = tasks.filter(t => t.status !== "completed").length;

    // Calculate streak
    const todayIdx = VALID_DAYS.indexOf(todayDay);
    let streak = 0;
    for (let i = todayIdx; i >= 0; i--) {
        const d = VALID_DAYS[i];
        const count = habits.filter(h => Boolean(h.days && h.days[d])).length;
        if (habits.length > 0 && count > 0) streak++;
        else break;
    }

    const xp = completedHabitSlots * 5 + completedTasks * 10;
    const coins = completedHabitSlots * 10 + completedTasks * 15;
    let rank = "Beginner";
    if (xp >= 500) rank = "Grandmaster";
    else if (xp >= 250) rank = "Master";
    else if (xp >= 120) rank = "Pro Tracker";
    else if (xp >= 50) rank = "Consistent";
    else if (xp >= 15) rank = "Explorer";

    return {
        todayDay,
        totalHabits: habits.length,
        todayCompletedHabits,
        todayPendingHabits: Math.max(0, habits.length - todayCompletedHabits),
        weeklyHabitCompletionPct: totalHabitSlots === 0 ? 0 : Math.round((completedHabitSlots / totalHabitSlots) * 100),
        completedHabitSlots,
        totalHabitSlots,
        totalTasks: tasks.length,
        completedTasks,
        pendingTasks,
        taskCompletionPct: tasks.length === 0 ? 0 : Math.round((completedTasks / tasks.length) * 100),
        streak,
        xp: Math.max(xp, Number(user?.xp || 0)),
        coins: Math.max(coins, Number(user?.coins || 0)),
        rank
    };
}

// Gemini Function Declarations (Strict Allowlisted Tools)
const TOOL_DECLARATIONS = [
    {
        name: "createTask",
        description: "Create a new task for the authenticated user in LifeTracker.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                title: { type: Type.STRING, description: "Short clear task title (max 200 chars)." },
                description: { type: Type.STRING, description: "Optional task details or notes." },
                priority: { type: Type.STRING, description: "Task priority: low, medium, or high." },
                dueDate: { type: Type.STRING, description: "Optional due date in YYYY-MM-DD format." },
                category: { type: Type.STRING, description: "Optional category like Study, Work, Health, Personal." }
            },
            required: ["title"]
        }
    },
    {
        name: "updateTask",
        description: "Update an existing task's title, priority, dueDate, description, or status.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                taskId: { type: Type.STRING, description: "ID of the task to update (if known)." },
                matchTitle: { type: Type.STRING, description: "Existing task title to match if taskId is not known." },
                title: { type: Type.STRING, description: "New title for the task." },
                description: { type: Type.STRING, description: "Updated description." },
                priority: { type: Type.STRING, description: "New priority: low, medium, or high." },
                dueDate: { type: Type.STRING, description: "New due date (YYYY-MM-DD)." },
                status: { type: Type.STRING, description: "New status: pending, in_progress, or completed." }
            }
        }
    },
    {
        name: "completeTask",
        description: "Mark a pending task as completed and award XP and coins.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                taskId: { type: Type.STRING, description: "ID of the task to complete." },
                title: { type: Type.STRING, description: "Title (or partial title) of the task to mark complete." }
            }
        }
    },
    {
        name: "deleteTask",
        description: "Request deletion of a specific task. Destructive action requiring user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                taskId: { type: Type.STRING, description: "ID of the task to delete." },
                title: { type: Type.STRING, description: "Title of the task to delete." }
            }
        }
    },
    {
        name: "clearAllCompletedTasks",
        description: "Request bulk deletion of all completed tasks. Destructive bulk action requiring user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {}
        }
    },
    {
        name: "getPendingTasks",
        description: "Retrieve all pending and in-progress tasks for the authenticated user.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                priority: { type: Type.STRING, description: "Optional filter: low, medium, or high." },
                search: { type: Type.STRING, description: "Optional keyword filter." }
            }
        }
    },
    {
        name: "createHabit",
        description: "Create a new weekly habit in the user's LifeTracker Weekly Habit Tracker.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                name: { type: Type.STRING, description: "Name of the habit (e.g., Drink 3L Water, Morning Workout)." }
            },
            required: ["name"]
        }
    },
    {
        name: "completeHabit",
        description: "Mark an existing habit as completed for a specific day (defaults to today in IST).",
        parameters: {
            type: Type.OBJECT,
            properties: {
                habitId: { type: Type.STRING, description: "ID of the habit (if known)." },
                habitName: { type: Type.STRING, description: "Name or partial name of the habit to complete." },
                day: { type: Type.STRING, description: "Day of week: Mon, Tue, Wed, Thu, Fri, Sat, Sun, or today." }
            }
        }
    },
    {
        name: "deleteHabit",
        description: "Request deletion of a specific habit. Destructive action requiring user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                habitId: { type: Type.STRING, description: "ID of the habit to delete." },
                habitName: { type: Type.STRING, description: "Name of the habit to delete." }
            }
        }
    },
    {
        name: "createReminder",
        description: "Schedule a new reminder in LifeTracker's reminder system.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                text: { type: Type.STRING, description: "Reminder message text." },
                time: { type: Type.STRING, description: "Time in 24h HH:MM format (e.g. 07:30, 18:00) or YYYY-MM-DD HH:MM." },
                date: { type: Type.STRING, description: "Optional date in YYYY-MM-DD format." }
            },
            required: ["text"]
        }
    },
    {
        name: "deleteReminder",
        description: "Request deletion of a specific reminder. Destructive action requiring user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                reminderId: { type: Type.STRING, description: "ID of the reminder to delete." },
                text: { type: Type.STRING, description: "Text of the reminder to delete." }
            }
        }
    },
    {
        name: "getUserProgress",
        description: "Fetch real daily, weekly, or monthly progress metrics across habits, tasks, reminders, XP, and coins.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                period: { type: Type.STRING, description: "daily, weekly, or monthly." }
            }
        }
    },
    {
        name: "getUserStreak",
        description: "Fetch the user's current streak, XP, coins, rank, and unlocked achievements.",
        parameters: {
            type: Type.OBJECT,
            properties: {}
        }
    },
    {
        name: "searchItems",
        description: "Search across the user's existing tasks, habits, and reminders by keyword.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: { type: Type.STRING, description: "Search keyword." },
                type: { type: Type.STRING, description: "Optional filter: all, tasks, habits, or reminders." }
            },
            required: ["query"]
        }
    },
    {
        name: "generateDailyRoutine",
        description: "Retrieve all of the user's active habits, pending tasks, upcoming reminders, and goals so TASHASTU can craft a personalized daily routine.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                focus: { type: Type.STRING, description: "Optional focus area for today." }
            }
        }
    },
    {
        name: "generateProductivitySummary",
        description: "Retrieve detailed daily/weekly completion metrics to produce a productivity summary and improvement advice.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                period: { type: Type.STRING, description: "daily or weekly." }
            }
        }
    },
    {
        name: "navigateToPage",
        description: "Navigate the user's browser to a LifeTracker page or dashboard section.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                page: {
                    type: Type.STRING,
                    description: "Target page: dashboard, tasks, habits, reminders, analytics, achievements, profile, or settings."
                }
            },
            required: ["page"]
        }
    },
    {
        name: "changeTheme",
        description: "Switch the user's LifeTracker visual theme and persist it to the database.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                theme: {
                    type: Type.STRING,
                    description: "Theme ID: royal-purple, ocean-blue, ruby-red, golden-yellow, or emerald-glow."
                }
            },
            required: ["theme"]
        }
    },
    {
        name: "updateAssistantMemory",
        description: "Save the user's explicit personal goals, routine preferences, or preferred language into their AI memory (only if memory is enabled).",
        parameters: {
            type: Type.OBJECT,
            properties: {
                preferredLanguage: { type: Type.STRING, description: "auto, en, hi, or hinglish." },
                personalGoals: { type: Type.STRING, description: "User's personal goals summary." },
                routinePreferences: { type: Type.STRING, description: "User's routine preferences (e.g., wake up at 6 AM, study in morning)." }
            }
        }
    }
];

function validateToolArgs(toolName, rawArgs) {
    if (!ALLOWED_TOOLS.has(toolName)) {
        return { valid: false, error: `Tool "${toolName}" is not on the allowlist.` };
    }
    const args = rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs) ? rawArgs : {};

    switch (toolName) {
        case "createTask": {
            const title = sanitizeString(args.title, 200);
            if (!title) return { valid: false, error: "Task title is required." };
            const priority = VALID_PRIORITIES.has(String(args.priority || "").toLowerCase())
                ? String(args.priority).toLowerCase()
                : "medium";
            const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(args.dueDate || "").trim())
                ? String(args.dueDate).trim()
                : getIstDateStr();
            return {
                valid: true,
                args: {
                    title,
                    description: sanitizeString(args.description, 500),
                    priority,
                    dueDate,
                    category: sanitizeString(args.category, 50) || "General"
                }
            };
        }
        case "updateTask": {
            const taskId = sanitizeString(args.taskId, 80);
            const matchTitle = sanitizeString(args.matchTitle, 200);
            if (!taskId && !matchTitle) {
                return { valid: false, error: "Either taskId or matchTitle is required to update a task." };
            }
            const clean = { taskId, matchTitle };
            if (args.title !== undefined) clean.title = sanitizeString(args.title, 200);
            if (args.description !== undefined) clean.description = sanitizeString(args.description, 500);
            if (args.priority !== undefined && VALID_PRIORITIES.has(String(args.priority).toLowerCase())) {
                clean.priority = String(args.priority).toLowerCase();
            }
            if (args.dueDate !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(String(args.dueDate).trim())) {
                clean.dueDate = String(args.dueDate).trim();
            }
            if (args.status !== undefined && VALID_TASK_STATUSES.has(String(args.status).toLowerCase())) {
                clean.status = String(args.status).toLowerCase();
            }
            return { valid: true, args: clean };
        }
        case "completeTask":
        case "deleteTask": {
            const taskId = sanitizeString(args.taskId, 80);
            const title = sanitizeString(args.title, 200);
            if (!taskId && !title) {
                return { valid: false, error: "Please specify which task (title or taskId)." };
            }
            return { valid: true, args: { taskId, title } };
        }
        case "clearAllCompletedTasks":
            return { valid: true, args: {} };
        case "getPendingTasks": {
            const priority = VALID_PRIORITIES.has(String(args.priority || "").toLowerCase())
                ? String(args.priority).toLowerCase()
                : "";
            return { valid: true, args: { priority, search: sanitizeString(args.search, 120) } };
        }
        case "createHabit": {
            const name = sanitizeString(args.name, 200);
            if (!name) return { valid: false, error: "Habit name is required." };
            return { valid: true, args: { name } };
        }
        case "completeHabit": {
            const habitId = sanitizeString(args.habitId, 80);
            const habitName = sanitizeString(args.habitName, 200);
            if (!habitId && !habitName) {
                return { valid: false, error: "Please specify which habit to complete." };
            }
            return { valid: true, args: { habitId, habitName, day: normalizeDayInput(args.day) } };
        }
        case "deleteHabit": {
            const habitId = sanitizeString(args.habitId, 80);
            const habitName = sanitizeString(args.habitName, 200);
            if (!habitId && !habitName) {
                return { valid: false, error: "Please specify which habit to delete." };
            }
            return { valid: true, args: { habitId, habitName } };
        }
        case "createReminder": {
            const text = sanitizeString(args.text, 200);
            if (!text) return { valid: false, error: "Reminder text is required." };
            const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(String(args.date || "").trim())
                ? String(args.date).trim()
                : "";
            let timeStr = sanitizeString(args.time, 30);
            // Convert 12h time like "7:30 PM" to "19:30" for existing reminder checker compatibility
            const ampmMatch = timeStr.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/i);
            if (ampmMatch) {
                let h = parseInt(ampmMatch[1], 10);
                const m = ampmMatch[2];
                const ap = ampmMatch[3].toUpperCase();
                if (ap === "PM" && h < 12) h += 12;
                if (ap === "AM" && h === 12) h = 0;
                timeStr = `${String(h).padStart(2, "0")}:${m}`;
            }
            if (!timeStr) {
                timeStr = dateStr || "09:00";
            } else if (dateStr && !timeStr.includes("-") && /^\d{2}:\d{2}$/.test(timeStr)) {
                timeStr = `${dateStr} ${timeStr}`;
            }
            return { valid: true, args: { text, time: timeStr } };
        }
        case "deleteReminder": {
            const reminderId = sanitizeString(args.reminderId, 80);
            const text = sanitizeString(args.text, 200);
            if (!reminderId && !text) {
                return { valid: false, error: "Please specify which reminder to delete." };
            }
            return { valid: true, args: { reminderId, text } };
        }
        case "getUserProgress": {
            const p = String(args.period || "weekly").toLowerCase();
            const period = ["daily", "weekly", "monthly"].includes(p) ? p : "weekly";
            return { valid: true, args: { period } };
        }
        case "getUserStreak":
            return { valid: true, args: {} };
        case "searchItems": {
            const query = sanitizeString(args.query, 120);
            if (!query) return { valid: false, error: "Search query is required." };
            const t = String(args.type || "all").toLowerCase();
            const type = ["all", "tasks", "habits", "reminders"].includes(t) ? t : "all";
            return { valid: true, args: { query, type } };
        }
        case "generateDailyRoutine":
            return { valid: true, args: { focus: sanitizeString(args.focus, 200) } };
        case "generateProductivitySummary": {
            const p = String(args.period || "daily").toLowerCase();
            return { valid: true, args: { period: p === "weekly" ? "weekly" : "daily" } };
        }
        case "navigateToPage": {
            const rawPage = String(args.page || "").trim().toLowerCase();
            const aliasMap = {
                home: "dashboard",
                main: "dashboard",
                setting: "settings",
                achievement: "achievements",
                badge: "achievements",
                badges: "achievements",
                task: "tasks",
                habit: "habits",
                reminder: "reminders",
                progress: "analytics",
                stats: "analytics"
            };
            const page = aliasMap[rawPage] || rawPage;
            if (!VALID_PAGES.has(page)) {
                return { valid: false, error: `Unknown page "${args.page}". Allowed: dashboard, tasks, habits, reminders, analytics, achievements, profile, settings.` };
            }
            return { valid: true, args: { page } };
        }
        case "changeTheme": {
            const raw = String(args.theme || "").trim().toLowerCase().replace(/\s+/g, "-");
            const themeAlias = {
                purple: "royal-purple",
                royal: "royal-purple",
                blue: "ocean-blue",
                ocean: "ocean-blue",
                red: "ruby-red",
                ruby: "ruby-red",
                yellow: "golden-yellow",
                gold: "golden-yellow",
                golden: "golden-yellow",
                green: "emerald-glow",
                emerald: "emerald-glow"
            };
            const theme = themeAlias[raw] || raw;
            if (!VALID_THEMES.has(theme)) {
                return { valid: false, error: `Invalid theme "${args.theme}". Available themes: royal-purple, ocean-blue, ruby-red, golden-yellow, emerald-glow.` };
            }
            return { valid: true, args: { theme } };
        }
        case "updateAssistantMemory": {
            const lang = String(args.preferredLanguage || "").toLowerCase();
            return {
                valid: true,
                args: {
                    preferredLanguage: ["auto", "en", "hi", "hinglish"].includes(lang) ? lang : undefined,
                    personalGoals: args.personalGoals !== undefined ? sanitizeString(args.personalGoals, 500) : undefined,
                    routinePreferences: args.routinePreferences !== undefined ? sanitizeString(args.routinePreferences, 500) : undefined
                }
            };
        }
        default:
            return { valid: false, error: `Unsupported tool "${toolName}".` };
    }
}

async function createDestructiveConfirmation(userId, toolName, validArgs, dbHelpers) {
    cleanupConfirmations();

    // Preview exact target record(s) before requesting confirmation
    let summary = "";
    let targetPreview = null;

    if (toolName === "deleteTask") {
        const tasks = await dbHelpers.getTasks(userId);
        const match = tasks.find(t =>
            (validArgs.taskId && t.id === validArgs.taskId) ||
            (validArgs.title && t.title.toLowerCase().includes(validArgs.title.toLowerCase()))
        );
        if (!match) {
            return { ok: false, error: `No task found matching "${validArgs.title || validArgs.taskId}".` };
        }
        validArgs.taskId = match.id;
        validArgs.title = match.title;
        summary = `Delete task "${match.title}"`;
        targetPreview = { type: "task", id: match.id, label: match.title };
    } else if (toolName === "clearAllCompletedTasks") {
        const tasks = await dbHelpers.getTasks(userId);
        const completed = tasks.filter(t => t.status === "completed");
        if (completed.length === 0) {
            return { ok: false, error: "There are no completed tasks to clear." };
        }
        summary = `Permanently delete ${completed.length} completed task(s)`;
        targetPreview = { type: "bulk_tasks", count: completed.length };
    } else if (toolName === "deleteHabit") {
        const habits = await dbHelpers.getHabits(userId);
        const match = habits.find(h =>
            (validArgs.habitId && h.id === validArgs.habitId) ||
            (validArgs.habitName && h.name.toLowerCase().includes(validArgs.habitName.toLowerCase()))
        );
        if (!match) {
            return { ok: false, error: `No habit found matching "${validArgs.habitName || validArgs.habitId}".` };
        }
        validArgs.habitId = match.id;
        validArgs.habitName = match.name;
        summary = `Delete habit "${match.name}" and its weekly checkmarks`;
        targetPreview = { type: "habit", id: match.id, label: match.name };
    } else if (toolName === "deleteReminder") {
        const reminders = await dbHelpers.getReminders(userId);
        const match = reminders.find(r =>
            (validArgs.reminderId && r.id === validArgs.reminderId) ||
            (validArgs.text && r.text.toLowerCase().includes(validArgs.text.toLowerCase()))
        );
        if (!match) {
            return { ok: false, error: `No reminder found matching "${validArgs.text || validArgs.reminderId}".` };
        }
        validArgs.reminderId = match.id;
        validArgs.text = match.text;
        summary = `Delete reminder "${match.text}" (${match.time})`;
        targetPreview = { type: "reminder", id: match.id, label: match.text };
    }

    const confirmationId = `conf_${crypto.randomBytes(8).toString("hex")}`;
    const entry = {
        confirmationId,
        userId,
        toolName,
        args: validArgs,
        summary,
        targetPreview,
        createdAt: Date.now(),
        expiresAt: Date.now() + CONFIRMATION_TTL_MS
    };
    pendingConfirmations.set(confirmationId, entry);

    return {
        ok: true,
        requiresConfirmation: true,
        confirmation: {
            confirmationId,
            toolName,
            summary,
            targetPreview
        }
    };
}

async function executeVerifiedTool(userId, toolName, rawArgs, dbHelpers, { skipConfirmation = false } = {}) {
    const validation = validateToolArgs(toolName, rawArgs);
    if (!validation.valid) {
        return { ok: false, error: validation.error };
    }
    const args = validation.args;

    // Gate destructive / bulk tools unless explicitly confirmed by the user
    if (DESTRUCTIVE_TOOLS.has(toolName) && !skipConfirmation) {
        return await createDestructiveConfirmation(userId, toolName, args, dbHelpers);
    }

    const clientActions = [];

    switch (toolName) {
        case "createTask": {
            const newTask = await dbHelpers.createTask(userId, args);
            clientActions.push({ type: "REFRESH_TASKS", task: newTask });
            return { ok: true, data: { task: newTask }, clientActions };
        }

        case "updateTask": {
            const tasks = await dbHelpers.getTasks(userId);
            const target = tasks.find(t =>
                (args.taskId && t.id === args.taskId) ||
                (args.matchTitle && t.title.toLowerCase().includes(args.matchTitle.toLowerCase()))
            );
            if (!target) {
                return { ok: false, error: `Could not find task matching "${args.matchTitle || args.taskId}".` };
            }
            const updated = await dbHelpers.updateTask(userId, target.id, {
                title: args.title ?? target.title,
                description: args.description ?? target.description,
                priority: args.priority ?? target.priority,
                dueDate: args.dueDate ?? target.dueDate,
                status: args.status ?? target.status
            });
            clientActions.push({ type: "REFRESH_TASKS", task: updated });
            return { ok: true, data: { task: updated }, clientActions };
        }

        case "completeTask": {
            const tasks = await dbHelpers.getTasks(userId);
            const target = tasks.find(t =>
                (args.taskId && t.id === args.taskId) ||
                (args.title && t.title.toLowerCase().includes(args.title.toLowerCase()))
            );
            if (!target) {
                return { ok: false, error: `No task found matching "${args.title || args.taskId}".` };
            }
            const alreadyDone = target.status === "completed";
            const updated = await dbHelpers.updateTask(userId, target.id, {
                status: "completed",
                completedAt: new Date().toISOString()
            });
            if (!alreadyDone) {
                const user = await dbHelpers.getUserById(userId);
                if (user) {
                    await dbHelpers.saveUser(userId, {
                        ...user,
                        xp: Number(user.xp || 0) + 10,
                        coins: Number(user.coins || 0) + 15
                    });
                }
            }
            clientActions.push({ type: "REFRESH_TASKS", task: updated });
            clientActions.push({ type: "REFRESH_PROFILE" });
            return {
                ok: true,
                data: {
                    task: updated,
                    xpAwarded: alreadyDone ? 0 : 10,
                    coinsAwarded: alreadyDone ? 0 : 15
                },
                clientActions
            };
        }

        case "deleteTask": {
            const deleted = await dbHelpers.deleteTask(userId, args.taskId);
            if (!deleted) return { ok: false, error: "Task not found or already deleted." };
            clientActions.push({ type: "REFRESH_TASKS" });
            return { ok: true, data: { deletedTaskId: args.taskId, title: args.title }, clientActions };
        }

        case "clearAllCompletedTasks": {
            const tasks = await dbHelpers.getTasks(userId);
            const completed = tasks.filter(t => t.status === "completed");
            let count = 0;
            for (const t of completed) {
                const ok = await dbHelpers.deleteTask(userId, t.id);
                if (ok) count++;
            }
            clientActions.push({ type: "REFRESH_TASKS" });
            return { ok: true, data: { clearedCount: count }, clientActions };
        }

        case "getPendingTasks": {
            let tasks = (await dbHelpers.getTasks(userId)).filter(t => t.status !== "completed");
            if (args.priority) {
                tasks = tasks.filter(t => t.priority === args.priority);
            }
            if (args.search) {
                const q = args.search.toLowerCase();
                tasks = tasks.filter(t =>
                    t.title.toLowerCase().includes(q) ||
                    String(t.description || "").toLowerCase().includes(q)
                );
            }
            return { ok: true, data: { count: tasks.length, pendingTasks: tasks }, clientActions };
        }

        case "createHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const exists = habits.find(h => h.name.toLowerCase() === args.name.toLowerCase());
            if (exists) {
                return { ok: false, error: `Habit "${args.name}" already exists.` };
            }
            const newHabit = {
                id: String(Date.now()),
                name: args.name,
                days: { Mon: false, Tue: false, Wed: false, Thu: false, Fri: false, Sat: false, Sun: false }
            };
            habits.push(newHabit);
            await dbHelpers.saveHabits(userId, habits);
            clientActions.push({ type: "REFRESH_HABITS", habits });
            return { ok: true, data: { habit: newHabit }, clientActions };
        }

        case "completeHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const target = habits.find(h =>
                (args.habitId && h.id === args.habitId) ||
                (args.habitName && h.name.toLowerCase().includes(args.habitName.toLowerCase()))
            );
            if (!target) {
                return { ok: false, error: `No habit found matching "${args.habitName || args.habitId}".` };
            }
            const day = args.day;
            const wasDone = Boolean(target.days && target.days[day]);
            target.days = {
                Mon: Boolean(target.days?.Mon),
                Tue: Boolean(target.days?.Tue),
                Wed: Boolean(target.days?.Wed),
                Thu: Boolean(target.days?.Thu),
                Fri: Boolean(target.days?.Fri),
                Sat: Boolean(target.days?.Sat),
                Sun: Boolean(target.days?.Sun),
                [day]: true
            };
            await dbHelpers.saveHabits(userId, habits);

            const tasks = await dbHelpers.getTasks(userId);
            const user = await dbHelpers.getUserById(userId);
            const stats = computeUserStats(habits, tasks, user);
            if (user) {
                await dbHelpers.saveUser(userId, {
                    ...user,
                    xp: wasDone ? Number(user.xp || 0) : Number(user.xp || 0) + 5,
                    coins: wasDone ? Number(user.coins || 0) : Number(user.coins || 0) + 10,
                    streak: stats.streak,
                    rank: stats.rank
                });
            }

            clientActions.push({ type: "REFRESH_HABITS", habits });
            clientActions.push({ type: "REFRESH_PROFILE" });
            return {
                ok: true,
                data: {
                    habit: target,
                    day,
                    xpAwarded: wasDone ? 0 : 5,
                    coinsAwarded: wasDone ? 0 : 10,
                    streak: stats.streak
                },
                clientActions
            };
        }

        case "deleteHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const remaining = habits.filter(h => h.id !== args.habitId);
            if (remaining.length === habits.length) {
                return { ok: false, error: "Habit not found or already deleted." };
            }
            await dbHelpers.saveHabits(userId, remaining);
            clientActions.push({ type: "REFRESH_HABITS", habits: remaining });
            return { ok: true, data: { deletedHabitId: args.habitId, habitName: args.habitName }, clientActions };
        }

        case "createReminder": {
            const reminders = await dbHelpers.getReminders(userId);
            const newReminder = {
                id: String(Date.now()),
                text: args.text,
                time: args.time
            };
            reminders.push(newReminder);
            await dbHelpers.saveReminders(userId, reminders);
            clientActions.push({ type: "REFRESH_REMINDERS", reminders });
            return { ok: true, data: { reminder: newReminder }, clientActions };
        }

        case "deleteReminder": {
            const reminders = await dbHelpers.getReminders(userId);
            const remaining = reminders.filter(r => r.id !== args.reminderId);
            if (remaining.length === reminders.length) {
                return { ok: false, error: "Reminder not found or already deleted." };
            }
            await dbHelpers.saveReminders(userId, remaining);
            clientActions.push({ type: "REFRESH_REMINDERS", reminders: remaining });
            return { ok: true, data: { deletedReminderId: args.reminderId, text: args.text }, clientActions };
        }

        case "getUserProgress": {
            const [user, habits, tasks, reminders] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getReminders(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            const perDayBreakdown = VALID_DAYS.map(d => ({
                day: d,
                completed: habits.filter(h => Boolean(h.days && h.days[d])).length,
                total: habits.length
            }));
            return {
                ok: true,
                data: {
                    period: args.period,
                    dateIST: getIstDateStr(),
                    ...stats,
                    upcomingRemindersCount: reminders.length,
                    perDayBreakdown
                },
                clientActions
            };
        }

        case "getUserStreak": {
            const [user, habits, tasks] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            const unlockedAchievements = [];
            if (stats.totalHabits >= 1) unlockedAchievements.push("First Habit Started");
            if (stats.streak >= 3) unlockedAchievements.push("3-Day Fire Streak");
            if (stats.streak >= 7) unlockedAchievements.push("7-Day Unstoppable Week");
            if (stats.completedTasks >= 1) unlockedAchievements.push("Task Finisher");
            if (stats.xp >= 100) unlockedAchievements.push("Century XP Club");
            return {
                ok: true,
                data: {
                    streak: stats.streak,
                    xp: stats.xp,
                    coins: stats.coins,
                    rank: stats.rank,
                    unlockedAchievements
                },
                clientActions
            };
        }

        case "searchItems": {
            const q = args.query.toLowerCase();
            const [tasks, habits, reminders] = await Promise.all([
                args.type === "all" || args.type === "tasks" ? dbHelpers.getTasks(userId) : Promise.resolve([]),
                args.type === "all" || args.type === "habits" ? dbHelpers.getHabits(userId) : Promise.resolve([]),
                args.type === "all" || args.type === "reminders" ? dbHelpers.getReminders(userId) : Promise.resolve([])
            ]);
            return {
                ok: true,
                data: {
                    query: args.query,
                    tasks: tasks.filter(t => t.title.toLowerCase().includes(q) || String(t.description || "").toLowerCase().includes(q)),
                    habits: habits.filter(h => h.name.toLowerCase().includes(q)),
                    reminders: reminders.filter(r => r.text.toLowerCase().includes(q))
                },
                clientActions
            };
        }

        case "generateDailyRoutine": {
            const [user, habits, tasks, reminders, memory] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getReminders(userId),
                dbHelpers.getAiMemory(userId)
            ]);
            const todayDay = getIstDayName();
            return {
                ok: true,
                data: {
                    todayIST: getIstDateStr(),
                    todayDay,
                    focus: args.focus || "",
                    pendingHabitsToday: habits.filter(h => !h.days?.[todayDay]).map(h => h.name),
                    completedHabitsToday: habits.filter(h => h.days?.[todayDay]).map(h => h.name),
                    pendingTasks: tasks.filter(t => t.status !== "completed").map(t => ({
                        title: t.title,
                        priority: t.priority,
                        dueDate: t.dueDate
                    })),
                    reminders: reminders.map(r => ({ text: r.text, time: r.time })),
                    personalGoals: memory?.memoryEnabled ? memory.personalGoals : "",
                    routinePreferences: memory?.memoryEnabled ? memory.routinePreferences : "",
                    currentStreak: user?.streak || 0
                },
                clientActions
            };
        }

        case "generateProductivitySummary": {
            const [user, habits, tasks, reminders] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getReminders(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            const weakestHabits = habits
                .map(h => ({ name: h.name, doneDays: VALID_DAYS.filter(d => h.days?.[d]).length }))
                .sort((a, b) => a.doneDays - b.doneDays)
                .slice(0, 3);
            const strongestHabits = habits
                .map(h => ({ name: h.name, doneDays: VALID_DAYS.filter(d => h.days?.[d]).length }))
                .sort((a, b) => b.doneDays - a.doneDays)
                .slice(0, 3);
            return {
                ok: true,
                data: {
                    period: args.period,
                    ...stats,
                    remindersCount: reminders.length,
                    strongestHabits,
                    weakestHabits
                },
                clientActions
            };
        }

        case "navigateToPage": {
            const pagePathMap = {
                dashboard: "dashboard.html",
                tasks: "dashboard.html#tasksSection",
                habits: "dashboard.html#habitTable",
                reminders: "dashboard.html#remindersSection",
                analytics: "dashboard.html#habitGraph",
                achievements: "pages/achievements.html",
                profile: "pages/profile.html",
                settings: "pages/setting.html"
            };
            const targetPath = pagePathMap[args.page] || "dashboard.html";
            clientActions.push({ type: "NAVIGATE", page: args.page, path: targetPath });
            return { ok: true, data: { navigatedTo: args.page, path: targetPath }, clientActions };
        }

        case "changeTheme": {
            const user = await dbHelpers.getUserById(userId);
            if (!user) return { ok: false, error: "User not found." };
            await dbHelpers.saveUser(userId, { ...user, theme: args.theme });
            clientActions.push({ type: "CHANGE_THEME", theme: args.theme });
            return { ok: true, data: { theme: args.theme }, clientActions };
        }

        case "updateAssistantMemory": {
            const currentMem = await dbHelpers.getAiMemory(userId);
            if (!currentMem.memoryEnabled) {
                return {
                    ok: false,
                    error: "AI Memory is currently disabled by user preference. Ask the user to enable AI Memory in TASHASTU settings if they want preferences saved."
                };
            }
            const nextMem = { ...currentMem };
            if (args.preferredLanguage !== undefined) nextMem.preferredLanguage = args.preferredLanguage;
            if (args.personalGoals !== undefined) nextMem.personalGoals = args.personalGoals;
            if (args.routinePreferences !== undefined) nextMem.routinePreferences = args.routinePreferences;
            await dbHelpers.saveAiMemory(userId, nextMem);
            clientActions.push({ type: "REFRESH_MEMORY" });
            return { ok: true, data: { savedMemory: true }, clientActions };
        }

        default:
            return { ok: false, error: `Unknown tool: ${toolName}` };
    }
}

async function confirmPendingAction(userId, confirmationId, dbHelpers) {
    cleanupConfirmations();
    const entry = pendingConfirmations.get(confirmationId);
    if (!entry) {
        return { ok: false, status: 404, error: "Confirmation expired or not found. Please ask TASHASTU again." };
    }
    if (entry.userId !== userId) {
        return { ok: false, status: 403, error: "Forbidden: This confirmation belongs to another user." };
    }
    pendingConfirmations.delete(confirmationId);
    const result = await executeVerifiedTool(userId, entry.toolName, entry.args, dbHelpers, { skipConfirmation: true });
    return {
        ...result,
        summary: entry.summary,
        toolName: entry.toolName
    };
}

function cancelPendingAction(userId, confirmationId) {
    const entry = pendingConfirmations.get(confirmationId);
    if (!entry) return { ok: false, error: "Confirmation not found." };
    if (entry.userId !== userId) return { ok: false, error: "Forbidden." };
    pendingConfirmations.delete(confirmationId);
    return { ok: true, summary: entry.summary };
}

module.exports = {
    ALLOWED_TOOLS,
    DESTRUCTIVE_TOOLS,
    TOOL_DECLARATIONS,
    VALID_DAYS,
    getIstDayName,
    getIstDateStr,
    computeUserStats,
    validateToolArgs,
    executeVerifiedTool,
    confirmPendingAction,
    cancelPendingAction
};
