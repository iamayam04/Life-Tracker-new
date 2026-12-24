const crypto = require("crypto");
const { Type } = require("@google/genai");

const VALID_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VALID_THEMES = new Set(["royal-purple", "ocean-blue", "ruby-red", "golden-yellow", "emerald-glow"]);
const VALID_PRIORITIES = new Set(["low", "medium", "high"]);
const VALID_TASK_STATUSES = new Set(["pending", "in_progress", "completed"]);
const VALID_RECURRENCES = new Set(["once", "daily", "weekly", "weekdays"]);
const VALID_PAGES = new Set([
    "dashboard",
    "tasks",
    "habits",
    "reminders",
    "analytics",
    "reports",
    "achievements",
    "profile",
    "settings"
]);

// Strict allowlist of executable tools — TATHASTHU can ONLY call these
const ALLOWED_TOOLS = new Set([
    "createTask",
    "updateTask",
    "completeTask",
    "deleteTask",
    "clearAllCompletedTasks",
    "getPendingTasks",
    "createHabit",
    "updateHabit",
    "completeHabit",
    "getPendingHabits",
    "deleteHabit",
    "createReminder",
    "suggestReminders",
    "deleteReminder",
    "createGoal",
    "getGoals",
    "updateGoalProgress",
    "deleteGoal",
    "getUserProgress",
    "getUserStreak",
    "getPersonalizedRecommendations",
    "getPredictiveAnalysis",
    "generateDailyPlan",
    "generateDailyReview",
    "getMotivationalBoost",
    "searchItems",
    "navigateToPage",
    "changeTheme",
    "updateAssistantMemory"
]);

// Operations that MUST require explicit user confirmation before executing
const DESTRUCTIVE_OR_BULK_TOOLS = new Set([
    "deleteTask",
    "deleteHabit",
    "deleteReminder",
    "deleteGoal",
    "clearAllCompletedTasks"
]);

// Server-side pending confirmations store (TTL 10 minutes, bound strictly to userId)
const pendingConfirmations = new Map();
const CONFIRMATION_TTL_MS = 10 * 60 * 1000;

setInterval(() => {
    const now = Date.now();
    for (const [id, entry] of pendingConfirmations.entries()) {
        if (now - entry.createdAt > CONFIRMATION_TTL_MS) {
            pendingConfirmations.delete(id);
        }
    }
}, 60 * 1000).unref();

function getIstDayName(date = new Date()) {
    return date.toLocaleDateString("en-US", { weekday: "short", timeZone: "Asia/Kolkata" });
}

function getIstDateStr(date = new Date()) {
    return date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function sanitizeString(value, maxLen = 200) {
    if (value === undefined || value === null) return "";
    return String(value).replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, maxLen);
}

function normalizeDay(input) {
    if (!input) return getIstDayName();
    const raw = String(input).trim().toLowerCase();
    if (raw === "today" || raw === "aaj" || raw === "आज") return getIstDayName();
    if (raw === "yesterday" || raw === "kal") {
        const d = new Date(Date.now() - 86400000);
        return getIstDayName(d);
    }
    const map = {
        mon: "Mon", monday: "Mon", somvar: "Mon", somwar: "Mon", सोमवार: "Mon",
        tue: "Tue", tues: "Tue", tuesday: "Tue", mangalvar: "Tue", mangalwar: "Tue", मंगलवार: "Tue",
        wed: "Wed", wednesday: "Wed", budhvar: "Wed", budhwar: "Wed", बुधवार: "Wed",
        thu: "Thu", thur: "Thu", thurs: "Thu", thursday: "Thu", guruvar: "Thu", virvar: "Thu", गुरुवार: "Thu",
        fri: "Fri", friday: "Fri", shukravar: "Fri", shukrawar: "Fri", शुक्रवार: "Fri",
        sat: "Sat", saturday: "Sat", shanivar: "Sat", shaniwar: "Sat", शनिवार: "Sat",
        sun: "Sun", sunday: "Sun", ravivar: "Sun", itwar: "Sun", रविवार: "Sun"
    };
    return map[raw] || null;
}

function normalizeTime24h(rawTime) {
    if (!rawTime) return "";
    const str = String(rawTime).trim();
    if (/^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}$/.test(str)) return str;
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
    if (/^\d{1,2}:\d{2}$/.test(str)) {
        const [h, m] = str.split(":").map(Number);
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
            return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        }
    }
    const ampmMatch = str.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i);
    if (ampmMatch) {
        let h = Number(ampmMatch[1]);
        const m = Number(ampmMatch[2] || 0);
        const meridiem = ampmMatch[3].toLowerCase();
        if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
            if (meridiem === "pm" && h < 12) h += 12;
            if (meridiem === "am" && h === 12) h = 0;
            return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        }
    }
    return "";
}

function computeUserStats(habits, tasks, user) {
    const todayDay = getIstDayName();
    const totalPossible = habits.length * VALID_DAYS.length;
    const totalCompletedHabitChecks = habits.reduce(
        (sum, h) => sum + VALID_DAYS.filter((d) => Boolean(h.days && h.days[d])).length,
        0
    );
    const weeklyHabitCompletionPct = totalPossible === 0 ? 0 : Math.round((totalCompletedHabitChecks / totalPossible) * 100);
    const todayCompletedHabits = habits.filter((h) => Boolean(h.days && h.days[todayDay])).length;

    const currentIdx = VALID_DAYS.indexOf(todayDay);
    let streak = 0;
    for (let i = currentIdx; i >= 0; i--) {
        const day = VALID_DAYS[i];
        const doneOnDay = habits.filter((h) => Boolean(h.days && h.days[day])).length;
        if (habits.length > 0 && doneOnDay > 0) {
            streak++;
        } else {
            break;
        }
    }

    const completedTasks = tasks.filter((t) => t.status === "completed").length;
    const pendingTasks = tasks.filter((t) => t.status !== "completed").length;
    const xp = totalCompletedHabitChecks * 5 + completedTasks * 10;
    const coins = totalCompletedHabitChecks * 10 + completedTasks * 15;

    let rank = "Beginner";
    if (xp >= 250) rank = "Master Tracker";
    else if (xp >= 120) rank = "Pro Tracker";
    else if (xp >= 40) rank = "Consistent Achiever";

    const achievements = [];
    if (habits.length >= 1) achievements.push("First Habit Created");
    if (streak >= 3) achievements.push("3-Day Streak Champion");
    if (streak >= 7) achievements.push("Full Week Warrior");
    if (completedTasks >= 1) achievements.push("Task Finisher");
    if (completedTasks >= 5) achievements.push("Productivity Pro");
    if (xp >= 100) achievements.push("Century XP Club");

    return {
        todayDay,
        xp: Math.max(xp, Number(user?.xp || 0)),
        coins: Math.max(coins, Number(user?.coins || 0)),
        streak,
        rank,
        totalHabits: habits.length,
        todayCompletedHabits,
        weeklyHabitCompletionPct,
        totalTasks: tasks.length,
        completedTasks,
        pendingTasks,
        achievements
    };
}

// Gemini Function Declarations
const TOOL_DECLARATIONS = [
    {
        name: "createTask",
        description: "Create a new task for the authenticated user in LifeTracker.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                title: { type: Type.STRING, description: "Short clear task title." },
                description: { type: Type.STRING, description: "Optional task details or notes." },
                priority: { type: Type.STRING, description: "low, medium, or high." },
                dueDate: { type: Type.STRING, description: "Optional YYYY-MM-DD due date." },
                dueTime: { type: Type.STRING, description: "Optional time like 14:00 or 6:30 PM." },
                category: { type: Type.STRING, description: "Optional category e.g. Work, Study, Health, Personal." },
                goalId: { type: Type.STRING, description: "Optional linked Goal ID." }
            },
            required: ["title"]
        }
    },
    {
        name: "updateTask",
        description: "Update an existing task's title, priority, dueDate, dueTime, status, or description.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                taskId: { type: Type.STRING, description: "Task ID if known." },
                matchTitle: { type: Type.STRING, description: "Current task title to search for if taskId is unknown." },
                title: { type: Type.STRING, description: "New title." },
                description: { type: Type.STRING, description: "New description." },
                priority: { type: Type.STRING, description: "low, medium, or high." },
                dueDate: { type: Type.STRING, description: "YYYY-MM-DD due date." },
                dueTime: { type: Type.STRING, description: "Optional time." },
                status: { type: Type.STRING, description: "pending, in_progress, or completed." }
            }
        }
    },
    {
        name: "completeTask",
        description: "Mark an existing task as completed.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                taskId: { type: Type.STRING, description: "ID of the task to complete." },
                title: { type: Type.STRING, description: "Title (or partial title) of the task to complete." }
            }
        }
    },
    {
        name: "deleteTask",
        description: "Request deletion of a specific task. Destructive action requiring explicit user confirmation.",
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
        description: "Request bulk deletion of all completed tasks. Destructive action requiring explicit user confirmation.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "getPendingTasks",
        description: "Retrieve the user's pending and in-progress tasks.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                priority: { type: Type.STRING, description: "Optional priority filter: low, medium, or high." }
            }
        }
    },
    {
        name: "createHabit",
        description: "Create a new habit in the user's Weekly Habit Tracker.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                name: { type: Type.STRING, description: "Habit name e.g. Morning Walk, Reading 20 min." },
                schedule: { type: Type.STRING, description: "Optional frequency note e.g. daily, weekdays, Mon/Wed/Fri." }
            },
            required: ["name"]
        }
    },
    {
        name: "updateHabit",
        description: "Rename or modify an existing habit.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                habitId: { type: Type.STRING, description: "Habit ID if known." },
                matchName: { type: Type.STRING, description: "Current habit name to match." },
                newName: { type: Type.STRING, description: "New habit name." }
            },
            required: ["newName"]
        }
    },
    {
        name: "completeHabit",
        description: "Mark a habit as completed (or uncompleted) for a day (defaults to today) and update streak, XP, and coins.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                habitId: { type: Type.STRING, description: "Habit ID if known." },
                habitName: { type: Type.STRING, description: "Habit name (or partial name)." },
                day: { type: Type.STRING, description: "Optional day: today, Mon, Tue, Wed, Thu, Fri, Sat, Sun, or Hindi day name." },
                completed: { type: Type.BOOLEAN, description: "true to mark done (default), false to undo." }
            }
        }
    },
    {
        name: "getPendingHabits",
        description: "Retrieve habits that are still pending for today.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "deleteHabit",
        description: "Request deletion of a habit. Destructive action requiring explicit user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                habitId: { type: Type.STRING, description: "Habit ID." },
                habitName: { type: Type.STRING, description: "Habit name." }
            }
        }
    },
    {
        name: "createReminder",
        description: "Create a one-time or recurring reminder in LifeTracker.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                text: { type: Type.STRING, description: "Reminder message text." },
                time: { type: Type.STRING, description: "Time like 07:30, 18:00, 7:30 PM, or YYYY-MM-DD HH:MM." },
                date: { type: Type.STRING, description: "Optional YYYY-MM-DD date for one-time reminder." },
                recurrence: { type: Type.STRING, description: "Optional: once, daily, weekly, or weekdays." }
            },
            required: ["text"]
        }
    },
    {
        name: "suggestReminders",
        description: "Analyse pending tasks and habits to suggest smart reminders for the user.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "deleteReminder",
        description: "Request deletion of a reminder. Destructive action requiring explicit user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                reminderId: { type: Type.STRING, description: "Reminder ID." },
                text: { type: Type.STRING, description: "Reminder text." }
            }
        }
    },
    {
        name: "createGoal",
        description: "Create a long-term goal with milestones, deadline, and optional actionable subtasks.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                title: { type: Type.STRING, description: "Goal title e.g. Crack Placement Coding Interviews." },
                deadline: { type: Type.STRING, description: "Optional target YYYY-MM-DD deadline." },
                category: { type: Type.STRING, description: "Optional category e.g. Career, Health, Study." },
                milestones: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                    description: "List of 2-6 actionable milestone steps."
                },
                createSubtasks: {
                    type: Type.BOOLEAN,
                    description: "If true, also add each milestone as a tracked task in My Tasks."
                }
            },
            required: ["title"]
        }
    },
    {
        name: "getGoals",
        description: "Fetch the user's long-term goals along with automatically calculated completion progress.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "updateGoalProgress",
        description: "Mark a goal milestone completed or update a goal's status.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                goalId: { type: Type.STRING, description: "Goal ID if known." },
                goalTitle: { type: Type.STRING, description: "Goal title to search for." },
                milestoneTitle: { type: Type.STRING, description: "Optional milestone step to mark completed." },
                status: { type: Type.STRING, description: "Optional status: active or completed." }
            }
        }
    },
    {
        name: "deleteGoal",
        description: "Request deletion of a goal. Destructive action requiring explicit user confirmation.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                goalId: { type: Type.STRING, description: "Goal ID." },
                goalTitle: { type: Type.STRING, description: "Goal title." }
            }
        }
    },
    {
        name: "getUserProgress",
        description: "Fetch real daily, weekly, or monthly progress metrics across habits, tasks, goals, reminders, XP, and coins.",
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
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "getPersonalizedRecommendations",
        description: "Analyse the user's real goals, habits, and task performance to return personalized improvement suggestions.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "getPredictiveAnalysis",
        description: "Analyse historical habit and task completion patterns to predict likely missed items and goal trends. Explicitly flags insufficient data when history is too small.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "generateDailyPlan",
        description: "Generate a conflict-free personalized daily schedule based on existing tasks, habits, reminders, and available time. Optionally queue proposed tasks for explicit user approval before creating them.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                focus: { type: Type.STRING, description: "Optional main focus for today." },
                startTime: { type: Type.STRING, description: "Optional start time e.g. 08:00." },
                endTime: { type: Type.STRING, description: "Optional end time e.g. 22:00." },
                proposedTasks: {
                    type: Type.ARRAY,
                    items: {
                        type: Type.OBJECT,
                        properties: {
                            title: { type: Type.STRING },
                            priority: { type: Type.STRING },
                            dueTime: { type: Type.STRING }
                        }
                    },
                    description: "Optional new tasks to propose adding to today's plan (requires user approval card before creation)."
                }
            }
        }
    },
    {
        name: "generateDailyReview",
        description: "Generate an end-of-day performance review showing completed tasks, missed habits today, pending goals, and tomorrow's top priorities.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "getMotivationalBoost",
        description: "Fetch real milestones, streak, and recent wins so TATHASTHU can deliver authentic, personalized motivation.",
        parameters: { type: Type.OBJECT, properties: {} }
    },
    {
        name: "searchItems",
        description: "Search across the user's existing tasks, habits, reminders, and goals by keyword.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                query: { type: Type.STRING, description: "Search keyword." },
                type: { type: Type.STRING, description: "Optional filter: all, tasks, habits, reminders, or goals." }
            },
            required: ["query"]
        }
    },
    {
        name: "navigateToPage",
        description: "Navigate to a LifeTracker page or dashboard section.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                page: {
                    type: Type.STRING,
                    description: "Target: dashboard, tasks, habits, reminders, analytics, reports, achievements, profile, or settings."
                }
            },
            required: ["page"]
        }
    },
    {
        name: "changeTheme",
        description: "Change the user's LifeTracker theme immediately and persist it.",
        parameters: {
            type: Type.OBJECT,
            properties: {
                theme: {
                    type: Type.STRING,
                    description: "royal-purple, ocean-blue, ruby-red, golden-yellow, or emerald-glow."
                }
            },
            required: ["theme"]
        }
    },
    {
        name: "updateAssistantMemory",
        description: "Update the user's TATHASTHU preferences such as preferred language, personal goals, or routine preferences (only when AI memory is enabled).",
        parameters: {
            type: Type.OBJECT,
            properties: {
                preferredLanguage: { type: Type.STRING, description: "auto, en, hi, or hinglish." },
                personalGoals: { type: Type.STRING, description: "Short summary of user goals." },
                routinePreferences: { type: Type.STRING, description: "Preferred wake time or work routine." }
            }
        }
    }
];

function validateToolArgs(toolName, rawArgs) {
    if (!ALLOWED_TOOLS.has(toolName)) {
        return { valid: false, error: `Tool "${toolName}" is not allowed.` };
    }
    const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

    switch (toolName) {
        case "createTask": {
            const title = sanitizeString(args.title, 180);
            if (!title) return { valid: false, error: "Task title is required." };
            const priority = VALID_PRIORITIES.has(String(args.priority || "").toLowerCase())
                ? String(args.priority).toLowerCase()
                : "medium";
            const dueDate = sanitizeString(args.dueDate, 20);
            if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
                return { valid: false, error: "dueDate must be YYYY-MM-DD format." };
            }
            const dueTime = args.dueTime ? normalizeTime24h(args.dueTime) : "";
            return {
                valid: true,
                args: {
                    title,
                    description: sanitizeString(args.description, 500),
                    priority,
                    dueDate,
                    dueTime,
                    category: sanitizeString(args.category, 50) || "General",
                    goalId: sanitizeString(args.goalId, 80)
                }
            };
        }
        case "updateTask": {
            const taskId = sanitizeString(args.taskId, 80);
            const matchTitle = sanitizeString(args.matchTitle, 180);
            if (!taskId && !matchTitle) return { valid: false, error: "Specify which task to update." };
            const out = { taskId, matchTitle };
            if (args.title !== undefined) out.title = sanitizeString(args.title, 180);
            if (args.description !== undefined) out.description = sanitizeString(args.description, 500);
            if (args.priority !== undefined) {
                const p = String(args.priority).toLowerCase();
                if (VALID_PRIORITIES.has(p)) out.priority = p;
            }
            if (args.dueDate !== undefined) out.dueDate = sanitizeString(args.dueDate, 20);
            if (args.dueTime !== undefined) out.dueTime = normalizeTime24h(args.dueTime);
            if (args.status !== undefined) {
                const s = String(args.status).toLowerCase();
                if (VALID_TASK_STATUSES.has(s)) out.status = s;
            }
            return { valid: true, args: out };
        }
        case "completeTask":
        case "deleteTask": {
            const taskId = sanitizeString(args.taskId, 80);
            const title = sanitizeString(args.title, 180);
            if (!taskId && !title) return { valid: false, error: "Specify taskId or task title." };
            return { valid: true, args: { taskId, title } };
        }
        case "clearAllCompletedTasks":
        case "getPendingHabits":
        case "suggestReminders":
        case "getGoals":
        case "getUserStreak":
        case "getPersonalizedRecommendations":
        case "getPredictiveAnalysis":
        case "generateDailyReview":
        case "getMotivationalBoost":
            return { valid: true, args: {} };
        case "getPendingTasks": {
            const p = String(args.priority || "").toLowerCase();
            return { valid: true, args: { priority: VALID_PRIORITIES.has(p) ? p : "" } };
        }
        case "createHabit": {
            const name = sanitizeString(args.name, 140);
            if (!name) return { valid: false, error: "Habit name is required." };
            return { valid: true, args: { name, schedule: sanitizeString(args.schedule, 60) || "daily" } };
        }
        case "updateHabit": {
            const habitId = sanitizeString(args.habitId, 80);
            const matchName = sanitizeString(args.matchName, 140);
            const newName = sanitizeString(args.newName, 140);
            if ((!habitId && !matchName) || !newName) {
                return { valid: false, error: "Provide the existing habit name and the new name." };
            }
            return { valid: true, args: { habitId, matchName, newName } };
        }
        case "completeHabit": {
            const habitId = sanitizeString(args.habitId, 80);
            const habitName = sanitizeString(args.habitName, 140);
            if (!habitId && !habitName) return { valid: false, error: "Specify which habit to mark." };
            const day = normalizeDay(args.day);
            if (!day) return { valid: false, error: `Invalid day "${args.day}".` };
            return { valid: true, args: { habitId, habitName, day, completed: args.completed !== false } };
        }
        case "deleteHabit": {
            const habitId = sanitizeString(args.habitId, 80);
            const habitName = sanitizeString(args.habitName, 140);
            if (!habitId && !habitName) return { valid: false, error: "Specify which habit to delete." };
            return { valid: true, args: { habitId, habitName } };
        }
        case "createReminder": {
            const text = sanitizeString(args.text, 200);
            if (!text) return { valid: false, error: "Reminder text is required." };
            const datePart = sanitizeString(args.date, 20);
            const timePart = normalizeTime24h(args.time);
            if (datePart && !/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
                return { valid: false, error: "Date must be YYYY-MM-DD." };
            }
            let finalTime = "";
            if (datePart && timePart && !timePart.includes(" ")) {
                finalTime = `${datePart} ${timePart}`;
            } else if (timePart) {
                finalTime = timePart;
            } else if (datePart) {
                finalTime = datePart;
            } else {
                finalTime = "09:00";
            }
            const rec = String(args.recurrence || (datePart ? "once" : "daily")).toLowerCase();
            return {
                valid: true,
                args: {
                    text,
                    time: finalTime,
                    recurrence: VALID_RECURRENCES.has(rec) ? rec : "daily"
                }
            };
        }
        case "deleteReminder": {
            const reminderId = sanitizeString(args.reminderId, 80);
            const text = sanitizeString(args.text, 200);
            if (!reminderId && !text) return { valid: false, error: "Specify which reminder to delete." };
            return { valid: true, args: { reminderId, text } };
        }
        case "createGoal": {
            const title = sanitizeString(args.title, 180);
            if (!title) return { valid: false, error: "Goal title is required." };
            const deadline = sanitizeString(args.deadline, 20);
            const milestones = Array.isArray(args.milestones)
                ? args.milestones.map((m) => sanitizeString(m, 140)).filter(Boolean).slice(0, 8)
                : [];
            return {
                valid: true,
                args: {
                    title,
                    deadline: /^\d{4}-\d{2}-\d{2}$/.test(deadline) ? deadline : "",
                    category: sanitizeString(args.category, 50) || "Personal",
                    milestones,
                    createSubtasks: Boolean(args.createSubtasks)
                }
            };
        }
        case "updateGoalProgress": {
            const goalId = sanitizeString(args.goalId, 80);
            const goalTitle = sanitizeString(args.goalTitle, 180);
            if (!goalId && !goalTitle) return { valid: false, error: "Specify goalId or goalTitle." };
            const status = ["active", "completed"].includes(String(args.status || "").toLowerCase())
                ? String(args.status).toLowerCase()
                : "";
            return {
                valid: true,
                args: {
                    goalId,
                    goalTitle,
                    milestoneTitle: sanitizeString(args.milestoneTitle, 140),
                    status
                }
            };
        }
        case "deleteGoal": {
            const goalId = sanitizeString(args.goalId, 80);
            const goalTitle = sanitizeString(args.goalTitle, 180);
            if (!goalId && !goalTitle) return { valid: false, error: "Specify goalId or goalTitle." };
            return { valid: true, args: { goalId, goalTitle } };
        }
        case "getUserProgress": {
            const p = String(args.period || "weekly").toLowerCase();
            return { valid: true, args: { period: ["daily", "weekly", "monthly"].includes(p) ? p : "weekly" } };
        }
        case "generateDailyPlan": {
            const proposedTasks = Array.isArray(args.proposedTasks)
                ? args.proposedTasks
                    .map((t) => ({
                        title: sanitizeString(t?.title, 160),
                        priority: VALID_PRIORITIES.has(String(t?.priority || "").toLowerCase()) ? String(t.priority).toLowerCase() : "medium",
                        dueTime: t?.dueTime ? normalizeTime24h(t.dueTime) : ""
                    }))
                    .filter((t) => t.title)
                    .slice(0, 8)
                : [];
            return {
                valid: true,
                args: {
                    focus: sanitizeString(args.focus, 200),
                    startTime: normalizeTime24h(args.startTime) || "08:00",
                    endTime: normalizeTime24h(args.endTime) || "22:00",
                    proposedTasks
                }
            };
        }
        case "searchItems": {
            const query = sanitizeString(args.query, 120);
            if (!query) return { valid: false, error: "Search query is required." };
            const t = String(args.type || "all").toLowerCase();
            return { valid: true, args: { query, type: ["all", "tasks", "habits", "reminders", "goals"].includes(t) ? t : "all" } };
        }
        case "navigateToPage": {
            const rawPage = String(args.page || "").trim().toLowerCase();
            const aliasMap = {
                home: "dashboard", main: "dashboard",
                setting: "settings",
                achievement: "achievements", badge: "achievements", badges: "achievements",
                task: "tasks", habit: "habits", reminder: "reminders",
                progress: "analytics", stats: "analytics", report: "reports"
            };
            const page = aliasMap[rawPage] || rawPage;
            if (!VALID_PAGES.has(page)) {
                return { valid: false, error: `Unknown page "${args.page}".` };
            }
            return { valid: true, args: { page } };
        }
        case "changeTheme": {
            const raw = String(args.theme || "").trim().toLowerCase().replace(/\s+/g, "-");
            const themeAlias = {
                purple: "royal-purple", royal: "royal-purple",
                blue: "ocean-blue", ocean: "ocean-blue",
                red: "ruby-red", ruby: "ruby-red",
                yellow: "golden-yellow", gold: "golden-yellow", golden: "golden-yellow",
                green: "emerald-glow", emerald: "emerald-glow"
            };
            const theme = themeAlias[raw] || raw;
            if (!VALID_THEMES.has(theme)) {
                return { valid: false, error: `Invalid theme "${args.theme}".` };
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
            return { valid: false, error: "Unsupported tool." };
    }
}

function createApprovalCard(userId, toolName, validArgs, summary, kind = "destructive") {
    const confirmationId = `conf_${crypto.randomBytes(8).toString("hex")}`;
    const entry = {
        confirmationId,
        userId,
        toolName,
        args: validArgs,
        summary,
        kind,
        createdAt: Date.now()
    };
    pendingConfirmations.set(confirmationId, entry);
    return {
        ok: true,
        requiresConfirmation: true,
        confirmation: {
            confirmationId,
            toolName,
            summary,
            kind
        }
    };
}

async function createDestructiveConfirmation(userId, toolName, validArgs, dbHelpers) {
    let summary = "";

    if (toolName === "deleteTask") {
        const tasks = await dbHelpers.getTasks(userId);
        const match = tasks.find((t) =>
            (validArgs.taskId && t.id === validArgs.taskId) ||
            (validArgs.title && t.title.toLowerCase().includes(validArgs.title.toLowerCase()))
        );
        if (!match) return { ok: false, error: `No task found matching "${validArgs.title || validArgs.taskId}".` };
        validArgs.taskId = match.id;
        validArgs.title = match.title;
        summary = `Delete task "${match.title}"`;
    } else if (toolName === "clearAllCompletedTasks") {
        const tasks = await dbHelpers.getTasks(userId);
        const completed = tasks.filter((t) => t.status === "completed");
        if (completed.length === 0) return { ok: false, error: "No completed tasks to clear." };
        summary = `Delete ${completed.length} completed task(s)`;
    } else if (toolName === "deleteHabit") {
        const habits = await dbHelpers.getHabits(userId);
        const match = habits.find((h) =>
            (validArgs.habitId && h.id === validArgs.habitId) ||
            (validArgs.habitName && h.name.toLowerCase().includes(validArgs.habitName.toLowerCase()))
        );
        if (!match) return { ok: false, error: `No habit found matching "${validArgs.habitName || validArgs.habitId}".` };
        validArgs.habitId = match.id;
        validArgs.habitName = match.name;
        summary = `Delete habit "${match.name}"`;
    } else if (toolName === "deleteReminder") {
        const reminders = await dbHelpers.getReminders(userId);
        const match = reminders.find((r) =>
            (validArgs.reminderId && r.id === validArgs.reminderId) ||
            (validArgs.text && r.text.toLowerCase().includes(validArgs.text.toLowerCase()))
        );
        if (!match) return { ok: false, error: `No reminder found matching "${validArgs.text || validArgs.reminderId}".` };
        validArgs.reminderId = match.id;
        validArgs.text = match.text;
        summary = `Delete reminder "${match.text}" (${match.time})`;
    } else if (toolName === "deleteGoal") {
        const goals = await dbHelpers.getGoals(userId);
        const match = goals.find((g) =>
            (validArgs.goalId && g.id === validArgs.goalId) ||
            (validArgs.goalTitle && g.title.toLowerCase().includes(validArgs.goalTitle.toLowerCase()))
        );
        if (!match) return { ok: false, error: `No goal found matching "${validArgs.goalTitle || validArgs.goalId}".` };
        validArgs.goalId = match.id;
        validArgs.goalTitle = match.title;
        summary = `Delete goal "${match.title}"`;
    }

    return createApprovalCard(userId, toolName, validArgs, summary, "destructive");
}

async function confirmPendingAction(userId, confirmationId, dbHelpers) {
    const entry = pendingConfirmations.get(confirmationId);
    if (!entry) {
        return { ok: false, status: 404, error: "This confirmation has expired. Please ask TATHASTHU again." };
    }
    if (entry.userId !== userId) {
        return { ok: false, status: 403, error: "You are not authorized to confirm this action." };
    }
    if (Date.now() - entry.createdAt > CONFIRMATION_TTL_MS) {
        pendingConfirmations.delete(confirmationId);
        return { ok: false, status: 410, error: "Confirmation expired. Please try again." };
    }

    pendingConfirmations.delete(confirmationId);

    // Special handler for AI Daily Planner bulk task approval
    if (entry.toolName === "approveDailyPlanTasks") {
        const created = [];
        const today = getIstDateStr();
        const existing = await dbHelpers.getTasks(userId);
        for (const item of entry.args.proposedTasks || []) {
            const dup = existing.find((t) => t.status !== "completed" && t.title.toLowerCase() === item.title.toLowerCase());
            if (!dup) {
                const task = await dbHelpers.createTask(userId, {
                    title: item.title,
                    priority: item.priority || "medium",
                    dueDate: today,
                    dueTime: item.dueTime || "",
                    category: "Daily Plan"
                });
                created.push(task);
            }
        }
        return {
            ok: true,
            toolName: entry.toolName,
            summary: entry.summary,
            data: { createdTasks: created, count: created.length },
            clientActions: [{ type: "REFRESH_TASKS" }]
        };
    }

    const result = await executeVerifiedTool(userId, entry.toolName, entry.args, dbHelpers, { skipConfirmation: true });
    return {
        ...result,
        toolName: entry.toolName,
        summary: entry.summary
    };
}

function cancelPendingAction(userId, confirmationId) {
    const entry = pendingConfirmations.get(confirmationId);
    if (!entry || entry.userId !== userId) {
        return { ok: false, error: "Confirmation not found." };
    }
    pendingConfirmations.delete(confirmationId);
    return { ok: true, summary: entry.summary };
}

function computeGoalCompletion(goal, tasks) {
    const milestones = Array.isArray(goal.milestones) ? goal.milestones : [];
    const linkedTasks = tasks.filter((t) => t.goalId && t.goalId === goal.id);
    if (linkedTasks.length > 0) {
        const done = linkedTasks.filter((t) => t.status === "completed").length;
        return Math.round((done / linkedTasks.length) * 100);
    }
    if (milestones.length > 0) {
        const done = milestones.filter((m) => m.completed).length;
        return Math.round((done / milestones.length) * 100);
    }
    return goal.status === "completed" ? 100 : 0;
}

async function executeVerifiedTool(userId, toolName, rawArgs, dbHelpers, options = {}) {
    const validation = validateToolArgs(toolName, rawArgs);
    if (!validation.valid) {
        return { ok: false, error: validation.error };
    }
    const args = validation.args;

    if (DESTRUCTIVE_OR_BULK_TOOLS.has(toolName) && !options.skipConfirmation) {
        return createDestructiveConfirmation(userId, toolName, args, dbHelpers);
    }

    const clientActions = [];
    const nowMs = Date.now();

    switch (toolName) {
        case "createTask": {
            // Prevent duplicates on retry (same title within 20 seconds or identical pending title)
            const existing = await dbHelpers.getTasks(userId);
            const recentDup = existing.find((t) =>
                t.title.toLowerCase() === args.title.toLowerCase() &&
                t.status !== "completed" &&
                (nowMs - new Date(t.createdAt || 0).getTime() < 20000)
            );
            if (recentDup) {
                clientActions.push({ type: "REFRESH_TASKS" });
                return { ok: true, data: { task: recentDup, deduplicated: true }, clientActions };
            }
            const task = await dbHelpers.createTask(userId, args);
            clientActions.push({ type: "REFRESH_TASKS" });
            return { ok: true, data: { task }, clientActions };
        }

        case "updateTask": {
            const tasks = await dbHelpers.getTasks(userId);
            const match = tasks.find((t) =>
                (args.taskId && t.id === args.taskId) ||
                (args.matchTitle && t.title.toLowerCase().includes(args.matchTitle.toLowerCase()))
            );
            if (!match) return { ok: false, error: `Task "${args.matchTitle || args.taskId}" nahi mila.` };
            const updates = {};
            if (args.title) updates.title = args.title;
            if (args.description !== undefined) updates.description = args.description;
            if (args.priority) updates.priority = args.priority;
            if (args.dueDate !== undefined) updates.dueDate = args.dueDate;
            if (args.dueTime !== undefined) updates.dueTime = args.dueTime;
            if (args.status) updates.status = args.status;
            const updated = await dbHelpers.updateTask(userId, match.id, updates);
            clientActions.push({ type: "REFRESH_TASKS" }, { type: "REFRESH_PROFILE" });
            return { ok: true, data: { task: updated }, clientActions };
        }

        case "completeTask": {
            const tasks = await dbHelpers.getTasks(userId);
            const match = tasks.find((t) =>
                (args.taskId && t.id === args.taskId) ||
                (args.title && t.title.toLowerCase().includes(args.title.toLowerCase()))
            );
            if (!match) return { ok: false, error: `Task "${args.title || args.taskId}" nahi mila.` };
            const updated = await dbHelpers.updateTask(userId, match.id, {
                status: "completed",
                completedAt: new Date().toISOString()
            });
            const [habits, latestTasks, user] = await Promise.all([
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getUserById(userId)
            ]);
            const stats = computeUserStats(habits, latestTasks, user);
            if (user) {
                await dbHelpers.saveUser(userId, { ...user, xp: stats.xp, coins: stats.coins, streak: stats.streak, rank: stats.rank });
            }
            clientActions.push({ type: "REFRESH_TASKS" }, { type: "REFRESH_PROFILE" });
            return { ok: true, data: { task: updated, xp: stats.xp, coins: stats.coins }, clientActions };
        }

        case "deleteTask": {
            const deleted = await dbHelpers.deleteTask(userId, args.taskId);
            if (!deleted) return { ok: false, error: "Task delete nahi ho paya." };
            clientActions.push({ type: "REFRESH_TASKS" });
            return { ok: true, data: { deletedTaskId: args.taskId, title: args.title }, clientActions };
        }

        case "clearAllCompletedTasks": {
            const tasks = await dbHelpers.getTasks(userId);
            const completed = tasks.filter((t) => t.status === "completed");
            for (const task of completed) {
                await dbHelpers.deleteTask(userId, task.id);
            }
            clientActions.push({ type: "REFRESH_TASKS" });
            return { ok: true, data: { deletedCount: completed.length }, clientActions };
        }

        case "getPendingTasks": {
            const tasks = await dbHelpers.getTasks(userId);
            let pending = tasks.filter((t) => t.status !== "completed");
            if (args.priority) pending = pending.filter((t) => t.priority === args.priority);
            return { ok: true, data: { count: pending.length, tasks: pending }, clientActions };
        }

        case "createHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const existing = habits.find((h) => h.name.toLowerCase() === args.name.toLowerCase());
            if (existing) {
                clientActions.push({ type: "REFRESH_HABITS" });
                return { ok: true, data: { habit: existing, alreadyExists: true }, clientActions };
            }
            const newHabit = {
                id: String(Date.now()),
                name: args.name,
                schedule: args.schedule || "daily",
                days: { Mon: false, Tue: false, Wed: false, Thu: false, Fri: false, Sat: false, Sun: false }
            };
            habits.push(newHabit);
            await dbHelpers.saveHabits(userId, habits);
            clientActions.push({ type: "REFRESH_HABITS" });
            return { ok: true, data: { habit: newHabit }, clientActions };
        }

        case "updateHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const match = habits.find((h) =>
                (args.habitId && h.id === args.habitId) ||
                (args.matchName && h.name.toLowerCase().includes(args.matchName.toLowerCase()))
            );
            if (!match) return { ok: false, error: `Habit "${args.matchName || args.habitId}" nahi mili.` };
            match.name = args.newName;
            await dbHelpers.saveHabits(userId, habits);
            clientActions.push({ type: "REFRESH_HABITS" });
            return { ok: true, data: { habit: match }, clientActions };
        }

        case "completeHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const match = habits.find((h) =>
                (args.habitId && h.id === args.habitId) ||
                (args.habitName && h.name.toLowerCase().includes(args.habitName.toLowerCase()))
            );
            if (!match) return { ok: false, error: `Habit "${args.habitName || args.habitId}" nahi mili.` };
            if (!match.days) match.days = { Mon: false, Tue: false, Wed: false, Thu: false, Fri: false, Sat: false, Sun: false };
            match.days[args.day] = args.completed;
            await dbHelpers.saveHabits(userId, habits);

            const [tasks, user] = await Promise.all([dbHelpers.getTasks(userId), dbHelpers.getUserById(userId)]);
            const stats = computeUserStats(habits, tasks, user);
            if (user) {
                await dbHelpers.saveUser(userId, { ...user, xp: stats.xp, coins: stats.coins, streak: stats.streak, rank: stats.rank });
            }
            clientActions.push({ type: "REFRESH_HABITS" }, { type: "REFRESH_PROFILE" });
            return { ok: true, data: { habit: match, day: args.day, completed: args.completed, stats }, clientActions };
        }

        case "getPendingHabits": {
            const habits = await dbHelpers.getHabits(userId);
            const todayDay = getIstDayName();
            const pending = habits.filter((h) => !h.days?.[todayDay]).map((h) => ({ id: h.id, name: h.name }));
            const completed = habits.filter((h) => h.days?.[todayDay]).map((h) => ({ id: h.id, name: h.name }));
            return { ok: true, data: { todayDay, pendingCount: pending.length, pending, completed }, clientActions };
        }

        case "deleteHabit": {
            const habits = await dbHelpers.getHabits(userId);
            const next = habits.filter((h) => h.id !== args.habitId);
            await dbHelpers.saveHabits(userId, next);
            clientActions.push({ type: "REFRESH_HABITS" });
            return { ok: true, data: { deletedHabitId: args.habitId, habitName: args.habitName }, clientActions };
        }

        case "createReminder": {
            const reminders = await dbHelpers.getReminders(userId);
            const dup = reminders.find((r) =>
                r.text.toLowerCase() === args.text.toLowerCase() && r.time === args.time
            );
            if (dup) {
                clientActions.push({ type: "REFRESH_REMINDERS" });
                return { ok: true, data: { reminder: dup, deduplicated: true }, clientActions };
            }
            const newReminder = {
                id: String(Date.now()),
                text: args.text,
                time: args.time,
                recurrence: args.recurrence || "daily"
            };
            reminders.push(newReminder);
            await dbHelpers.saveReminders(userId, reminders);
            clientActions.push({ type: "REFRESH_REMINDERS" });
            return { ok: true, data: { reminder: newReminder }, clientActions };
        }

        case "suggestReminders": {
            const [tasks, habits, reminders] = await Promise.all([
                dbHelpers.getTasks(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getReminders(userId)
            ]);
            const existingTexts = new Set(reminders.map((r) => r.text.toLowerCase()));
            const todayDay = getIstDayName();
            const suggestions = [];
            tasks.filter((t) => t.status !== "completed").slice(0, 3).forEach((t) => {
                if (!existingTexts.has(t.title.toLowerCase())) {
                    suggestions.push({ text: t.title, suggestedTime: t.dueTime || (t.priority === "high" ? "10:00" : "16:00"), recurrence: "once", reason: `${t.priority} priority pending task` });
                }
            });
            habits.filter((h) => !h.days?.[todayDay]).slice(0, 3).forEach((h) => {
                if (!existingTexts.has(h.name.toLowerCase())) {
                    suggestions.push({ text: h.name, suggestedTime: "08:00", recurrence: "daily", reason: "Pending daily habit" });
                }
            });
            return { ok: true, data: { suggestions }, clientActions };
        }

        case "deleteReminder": {
            const reminders = await dbHelpers.getReminders(userId);
            const next = reminders.filter((r) => r.id !== args.reminderId);
            await dbHelpers.saveReminders(userId, next);
            clientActions.push({ type: "REFRESH_REMINDERS" });
            return { ok: true, data: { deletedReminderId: args.reminderId, text: args.text }, clientActions };
        }

        case "createGoal": {
            const existing = await dbHelpers.getGoals(userId);
            const dup = existing.find((g) => g.title.toLowerCase() === args.title.toLowerCase() && g.status !== "completed");
            if (dup) {
                return { ok: true, data: { goal: dup, deduplicated: true }, clientActions };
            }
            const goal = await dbHelpers.createGoal(userId, args);
            const createdTasks = [];
            if (args.createSubtasks && args.milestones.length > 0) {
                for (const step of args.milestones) {
                    const t = await dbHelpers.createTask(userId, {
                        title: step,
                        priority: "medium",
                        dueDate: args.deadline || "",
                        category: args.category || "Goal",
                        goalId: goal.id
                    });
                    createdTasks.push(t);
                }
                clientActions.push({ type: "REFRESH_TASKS" });
            }
            return { ok: true, data: { goal, createdSubtasks: createdTasks }, clientActions };
        }

        case "getGoals": {
            const [goals, tasks] = await Promise.all([dbHelpers.getGoals(userId), dbHelpers.getTasks(userId)]);
            const enriched = goals.map((g) => ({ ...g, progressPct: computeGoalCompletion(g, tasks) }));
            return { ok: true, data: { count: enriched.length, goals: enriched }, clientActions };
        }

        case "updateGoalProgress": {
            const goals = await dbHelpers.getGoals(userId);
            const match = goals.find((g) =>
                (args.goalId && g.id === args.goalId) ||
                (args.goalTitle && g.title.toLowerCase().includes(args.goalTitle.toLowerCase()))
            );
            if (!match) return { ok: false, error: `Goal "${args.goalTitle || args.goalId}" nahi mila.` };
            const milestones = Array.isArray(match.milestones) ? [...match.milestones] : [];
            if (args.milestoneTitle) {
                const ms = milestones.find((m) => m.title.toLowerCase().includes(args.milestoneTitle.toLowerCase()));
                if (ms) ms.completed = true;
            }
            const allDone = milestones.length > 0 && milestones.every((m) => m.completed);
            const nextStatus = args.status || (allDone ? "completed" : match.status || "active");
            const updated = await dbHelpers.updateGoal(userId, match.id, { milestones, status: nextStatus });
            const tasks = await dbHelpers.getTasks(userId);
            return {
                ok: true,
                data: { goal: { ...updated, progressPct: computeGoalCompletion(updated, tasks) } },
                clientActions
            };
        }

        case "deleteGoal": {
            await dbHelpers.deleteGoal(userId, args.goalId);
            return { ok: true, data: { deletedGoalId: args.goalId, goalTitle: args.goalTitle }, clientActions };
        }

        case "getUserProgress": {
            const [user, habits, tasks, reminders, goals] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getReminders(userId),
                dbHelpers.getGoals(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            return {
                ok: true,
                data: {
                    period: args.period,
                    ...stats,
                    remindersCount: reminders.length,
                    activeGoals: goals.filter((g) => g.status !== "completed").length,
                    habitBreakdown: habits.map((h) => ({
                        name: h.name,
                        completedDays: VALID_DAYS.filter((d) => h.days?.[d]).length,
                        doneToday: Boolean(h.days?.[stats.todayDay])
                    }))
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
            return {
                ok: true,
                data: {
                    streak: stats.streak,
                    xp: stats.xp,
                    coins: stats.coins,
                    rank: stats.rank,
                    achievements: stats.achievements
                },
                clientActions
            };
        }

        case "getPersonalizedRecommendations": {
            const [user, habits, tasks, goals] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getGoals(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            const weakestHabits = habits
                .map((h) => ({ name: h.name, doneDays: VALID_DAYS.filter((d) => h.days?.[d]).length }))
                .sort((a, b) => a.doneDays - b.doneDays)
                .slice(0, 3);
            const overdueTasks = tasks.filter((t) => t.status !== "completed" && t.dueDate && t.dueDate < getIstDateStr());
            const highPriorityPending = tasks.filter((t) => t.status !== "completed" && t.priority === "high");
            return {
                ok: true,
                data: {
                    stats,
                    weakestHabits,
                    overdueTasks: overdueTasks.map((t) => ({ title: t.title, dueDate: t.dueDate })),
                    highPriorityPending: highPriorityPending.map((t) => ({ title: t.title, dueDate: t.dueDate })),
                    activeGoals: goals.filter((g) => g.status !== "completed").map((g) => ({
                        title: g.title,
                        deadline: g.deadline,
                        progressPct: computeGoalCompletion(g, tasks)
                    }))
                },
                clientActions
            };
        }

        case "getPredictiveAnalysis": {
            const [habits, tasks, goals] = await Promise.all([
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getGoals(userId)
            ]);
            const todayIdx = VALID_DAYS.indexOf(getIstDayName());
            const trackedDaysSoFar = Math.max(1, todayIdx + 1);
            const totalHabitChecks = habits.reduce((s, h) => s + VALID_DAYS.filter((d) => h.days?.[d]).length, 0);

            if (habits.length === 0 && tasks.length < 2) {
                return {
                    ok: true,
                    data: {
                        insufficientData: true,
                        reason: "Abhi predictions ke liye kaafi history data nahi hai. Kam se kam 2-3 habits ya tasks track karne ke baad accurate prediction mil jayegi."
                    },
                    clientActions
                };
            }

            const atRiskHabits = habits
                .map((h) => {
                    const done = VALID_DAYS.slice(0, trackedDaysSoFar).filter((d) => h.days?.[d]).length;
                    const rate = Math.round((done / trackedDaysSoFar) * 100);
                    return { name: h.name, completionRatePct: rate };
                })
                .filter((h) => h.completionRatePct < 55);

            const todayDate = getIstDateStr();
            const atRiskTasks = tasks
                .filter((t) => t.status !== "completed" && (t.priority === "high" || (t.dueDate && t.dueDate <= todayDate)))
                .map((t) => ({ title: t.title, priority: t.priority, dueDate: t.dueDate || "No deadline" }));

            const goalTrends = goals.map((g) => ({
                title: g.title,
                deadline: g.deadline || "No deadline",
                progressPct: computeGoalCompletion(g, tasks)
            }));

            return {
                ok: true,
                data: {
                    insufficientData: totalHabitChecks < 2 && tasks.length < 3,
                    confidenceNote: totalHabitChecks < 4
                        ? "Limited history — early trend estimate based on current week data."
                        : "Based on your current weekly habit consistency and task backlog.",
                    atRiskHabits,
                    atRiskTasks,
                    goalTrends
                },
                clientActions
            };
        }

        case "generateDailyPlan": {
            const [habits, tasks, reminders, goals, memory] = await Promise.all([
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getReminders(userId),
                dbHelpers.getGoals(userId),
                dbHelpers.getAiMemory(userId)
            ]);
            const todayDay = getIstDayName();
            const todayDate = getIstDateStr();
            const pendingTasks = tasks.filter((t) => t.status !== "completed");
            const pendingHabits = habits.filter((h) => !h.days?.[todayDay]).map((h) => h.name);

            const planData = {
                todayDate,
                todayDay,
                startTime: args.startTime,
                endTime: args.endTime,
                focus: args.focus || "",
                pendingTasks: pendingTasks.map((t) => ({ title: t.title, priority: t.priority, dueDate: t.dueDate, dueTime: t.dueTime })),
                pendingHabits,
                existingReminders: reminders.map((r) => ({ text: r.text, time: r.time })),
                activeGoals: goals.filter((g) => g.status !== "completed").map((g) => g.title),
                routinePreferences: memory?.memoryEnabled ? memory.routinePreferences : ""
            };

            // If Gemini proposed new tasks to add for the plan, require explicit user approval first!
            if (args.proposedTasks && args.proposedTasks.length > 0) {
                const approval = createApprovalCard(
                    userId,
                    "approveDailyPlanTasks",
                    { proposedTasks: args.proposedTasks },
                    `Add ${args.proposedTasks.length} planned task(s) to today's My Tasks: ${args.proposedTasks.map((t) => t.title).join(", ")}`,
                    "plan_approval"
                );
                return {
                    ...approval,
                    data: planData,
                    clientActions
                };
            }

            return { ok: true, data: planData, clientActions };
        }

        case "generateDailyReview": {
            const [user, habits, tasks, goals] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getGoals(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            const todayDay = stats.todayDay;
            const todayDate = getIstDateStr();

            const completedTasksToday = tasks.filter((t) => t.status === "completed" && (!t.completedAt || t.completedAt.startsWith(todayDate)));
            const pendingTasks = tasks.filter((t) => t.status !== "completed");
            const missedHabitsToday = habits.filter((h) => !h.days?.[todayDay]).map((h) => h.name);
            const completedHabitsToday = habits.filter((h) => h.days?.[todayDay]).map((h) => h.name);
            const tomorrowPriorities = pendingTasks
                .sort((a, b) => ({ high: 0, medium: 1, low: 2 }[a.priority] ?? 1) - ({ high: 0, medium: 1, low: 2 }[b.priority] ?? 1))
                .slice(0, 3)
                .map((t) => ({ title: t.title, priority: t.priority }));

            return {
                ok: true,
                data: {
                    date: todayDate,
                    day: todayDay,
                    completedTasksToday: completedTasksToday.map((t) => t.title),
                    completedHabitsToday,
                    missedHabitsToday,
                    pendingGoals: goals.filter((g) => g.status !== "completed").map((g) => ({ title: g.title, progressPct: computeGoalCompletion(g, tasks) })),
                    tomorrowPriorities,
                    streak: stats.streak,
                    xp: stats.xp,
                    coins: stats.coins
                },
                clientActions
            };
        }

        case "getMotivationalBoost": {
            const [user, habits, tasks, goals] = await Promise.all([
                dbHelpers.getUserById(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getTasks(userId),
                dbHelpers.getGoals(userId)
            ]);
            const stats = computeUserStats(habits, tasks, user);
            return {
                ok: true,
                data: {
                    userName: user?.name || "Friend",
                    streak: stats.streak,
                    xp: stats.xp,
                    coins: stats.coins,
                    rank: stats.rank,
                    achievements: stats.achievements,
                    completedTasks: stats.completedTasks,
                    todayCompletedHabits: stats.todayCompletedHabits,
                    activeGoalsCount: goals.filter((g) => g.status !== "completed").length
                },
                clientActions
            };
        }

        case "searchItems": {
            const q = args.query.toLowerCase();
            const [tasks, habits, reminders, goals] = await Promise.all([
                dbHelpers.getTasks(userId),
                dbHelpers.getHabits(userId),
                dbHelpers.getReminders(userId),
                dbHelpers.getGoals(userId)
            ]);
            const matched = {};
            if (args.type === "all" || args.type === "tasks") {
                matched.tasks = tasks.filter((t) => t.title.toLowerCase().includes(q) || (t.description || "").toLowerCase().includes(q));
            }
            if (args.type === "all" || args.type === "habits") {
                matched.habits = habits.filter((h) => h.name.toLowerCase().includes(q));
            }
            if (args.type === "all" || args.type === "reminders") {
                matched.reminders = reminders.filter((r) => r.text.toLowerCase().includes(q));
            }
            if (args.type === "all" || args.type === "goals") {
                matched.goals = goals.filter((g) => g.title.toLowerCase().includes(q));
            }
            return { ok: true, data: { query: args.query, matches: matched }, clientActions };
        }

        case "navigateToPage": {
            const pagePathMap = {
                dashboard: "dashboard.html",
                tasks: "dashboard.html#tasksSection",
                habits: "dashboard.html#habitTable",
                reminders: "dashboard.html#remindersSection",
                analytics: "dashboard.html#habitGraph",
                reports: "dashboard.html#habitGraph",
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
                return { ok: false, error: "Conversation Memory abhi off hai. Settings mein jakar on karein." };
            }
            const nextMem = {
                ...currentMem,
                preferredLanguage: args.preferredLanguage || currentMem.preferredLanguage,
                personalGoals: args.personalGoals !== undefined ? args.personalGoals : currentMem.personalGoals,
                routinePreferences: args.routinePreferences !== undefined ? args.routinePreferences : currentMem.routinePreferences
            };
            await dbHelpers.saveAiMemory(userId, nextMem);
            clientActions.push({ type: "REFRESH_MEMORY" });
            return { ok: true, data: { updated: true }, clientActions };
        }

        default:
            return { ok: false, error: "Unsupported tool." };
    }
}

module.exports = {
    ALLOWED_TOOLS,
    DESTRUCTIVE_OR_BULK_TOOLS,
    TOOL_DECLARATIONS,
    VALID_DAYS,
    VALID_THEMES,
    computeUserStats,
    getIstDayName,
    getIstDateStr,
    validateToolArgs,
    executeVerifiedTool,
    confirmPendingAction,
    cancelPendingAction
};
