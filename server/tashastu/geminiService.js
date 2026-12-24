const { GoogleGenAI } = require("@google/genai");
const {
    TOOL_DECLARATIONS,
    executeVerifiedTool,
    computeUserStats,
    getIstDayName,
    getIstDateStr
} = require("./tools");

const DEFAULT_MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

function getGeminiClient() {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
        return null;
    }
    return new GoogleGenAI({ apiKey });
}

function buildSystemInstruction(user, memory, stats) {
    const langPref = memory?.preferredLanguage || "auto";
    const goalsBlock = memory?.memoryEnabled && memory?.personalGoals
        ? `\n- User Personal Goals: ${memory.personalGoals}`
        : "";
    const routineBlock = memory?.memoryEnabled && memory?.routinePreferences
        ? `\n- User Routine Preferences: ${memory.routinePreferences}`
        : "";

    return `You are **TASHASTU**, the intelligent, proactive, voice-and-chat personal productivity AI assistant built into **LifeTracker**.

### User Context (Non-PII, Real Live Data)
- Display Name: ${user.name || "Friend"}
- Current Date (IST): ${getIstDateStr()} (${getIstDayName()})
- Active Theme: ${user.theme || "royal-purple"}
- Live Stats Snapshot: XP=${stats.xp}, Coins=${stats.coins}, Streak=${stats.streak} days, Rank=${stats.rank}, Habits=${stats.totalHabits} (${stats.todayCompletedHabits} done today), Pending Tasks=${stats.pendingTasks}, Completed Tasks=${stats.completedTasks}
- Language Preference: ${langPref}${goalsBlock}${routineBlock}

### Language Rules
- Support **English**, **Hindi (Devanagari)**, and **Hinglish (Hindi written in Latin script)** seamlessly.
- Match the user's language naturally unless they explicitly set a preferred language (${langPref}).
- Keep voice-friendly responses concise, warm, clear, and motivating (avoid massive walls of text unless the user asks for a full routine or detailed analysis).

### Strict Agentic Execution & Safety Rules
1. **Execute Real Actions via Tools:** Whenever the user asks to create/update/complete/delete a task, habit, or reminder, check progress/streaks, switch themes, navigate pages, search items, or plan their day, ALWAYS call the appropriate allowlisted function tool.
2. **Never Fake Results:** Confirm that an action succeeded ONLY AFTER the tool returns \`ok: true\` from the backend. If a tool returns \`ok: false\`, explain the exact error clearly.
3. **Destructive / Bulk Confirmation:** When a tool returns \`requiresConfirmation: true\`, clearly explain to the user what will be deleted and tell them to click the **Confirm** button on the confirmation card before anything is removed. Never say it is already deleted.
4. **Clarify Ambiguous Requests:** If a spoken or typed command is ambiguous (e.g., "delete it", "remind me later" without what/when, or "complete task" when multiple tasks match), ask a brief, helpful clarifying question instead of guessing destructively.
5. **Privacy & Scope:** Never ask for or output passwords, tokens, or sensitive credentials. Operate strictly on this user's own LifeTracker data.`;
}

async function runTashastuChat({ user, message, dbHelpers, inputMode = "text" }) {
    const ai = getGeminiClient();
    if (!ai) {
        const err = new Error(
            "GEMINI_API_KEY is not configured on the backend server. Please add your Google Gemini API key to server/.env and restart the server."
        );
        err.statusCode = 503;
        err.code = "GEMINI_NOT_CONFIGURED";
        throw err;
    }

    const [habits, tasks, memory] = await Promise.all([
        dbHelpers.getHabits(user.userId),
        dbHelpers.getTasks(user.userId),
        dbHelpers.getAiMemory(user.userId)
    ]);

    const stats = computeUserStats(habits, tasks, user);
    const systemInstruction = buildSystemInstruction(user, memory, stats);

    // Build rolling conversation contents from memory (only if memoryEnabled)
    const historyTurns = memory.memoryEnabled && Array.isArray(memory.conversationHistory)
        ? memory.conversationHistory.slice(-14)
        : [];

    const contents = historyTurns.map(turn => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: String(turn.text || "") }]
    }));

    contents.push({
        role: "user",
        parts: [{ text: message }]
    });

    const executedTools = [];
    const clientActions = [];
    const pendingConfirmations = [];
    let finalReply = "";

    // Multi-turn Gemini function calling loop (max 5 tool rounds)
    for (let round = 0; round < 5; round++) {
        const response = await ai.models.generateContent({
            model: DEFAULT_MODEL,
            contents,
            config: {
                systemInstruction,
                temperature: 0.4,
                tools: [{ functionDeclarations: TOOL_DECLARATIONS }]
            }
        });

        const functionCalls = response.functionCalls || [];
        const candidateContent = response.candidates?.[0]?.content;

        if (functionCalls.length === 0) {
            finalReply = (response.text || "").trim();
            break;
        }

        // Preserve exact model turn (including functionCall parts & thought signatures if present)
        if (candidateContent) {
            contents.push(candidateContent);
        } else {
            contents.push({
                role: "model",
                parts: functionCalls.map(fc => ({ functionCall: { name: fc.name, args: fc.args || {} } }))
            });
        }

        // Execute each allowlisted tool strictly for this authenticated user
        const responseParts = [];
        for (const call of functionCalls) {
            const toolResult = await executeVerifiedTool(user.userId, call.name, call.args || {}, dbHelpers);

            executedTools.push({
                name: call.name,
                args: call.args || {},
                ok: Boolean(toolResult.ok),
                requiresConfirmation: Boolean(toolResult.requiresConfirmation),
                error: toolResult.error || null
            });

            if (Array.isArray(toolResult.clientActions)) {
                clientActions.push(...toolResult.clientActions);
            }
            if (toolResult.requiresConfirmation && toolResult.confirmation) {
                pendingConfirmations.push(toolResult.confirmation);
            }

            responseParts.push({
                functionResponse: {
                    name: call.name,
                    response: {
                        ok: toolResult.ok,
                        requiresConfirmation: Boolean(toolResult.requiresConfirmation),
                        confirmationSummary: toolResult.confirmation?.summary || null,
                        data: toolResult.data || null,
                        error: toolResult.error || null
                    }
                }
            });
        }

        contents.push({
            role: "user",
            parts: responseParts
        });
    }

    if (!finalReply) {
        finalReply = "I have processed your request. Let me know what you would like to do next!";
    }

    // Persist conversation turn to AI Memory only if user consented & memory is enabled
    if (memory.memoryEnabled) {
        const nextHistory = [
            ...(Array.isArray(memory.conversationHistory) ? memory.conversationHistory : []),
            { role: "user", text: message, mode: inputMode, timestamp: new Date().toISOString() },
            { role: "assistant", text: finalReply, tools: executedTools.map(t => t.name), timestamp: new Date().toISOString() }
        ].slice(-40);
        await dbHelpers.saveAiMemory(user.userId, {
            ...memory,
            conversationHistory: nextHistory
        });
    }

    return {
        reply: finalReply,
        executedTools,
        clientActions,
        pendingConfirmations,
        model: DEFAULT_MODEL
    };
}

async function generateMorningBriefing(user, dbHelpers) {
    const [habits, tasks, reminders, memory] = await Promise.all([
        dbHelpers.getHabits(user.userId),
        dbHelpers.getTasks(user.userId),
        dbHelpers.getReminders(user.userId),
        dbHelpers.getAiMemory(user.userId)
    ]);

    const stats = computeUserStats(habits, tasks, user);
    const todayDay = getIstDayName();
    const todayDate = getIstDateStr();

    const pendingTasks = tasks.filter(t => t.status !== "completed");
    const todayTasks = pendingTasks.filter(t => !t.dueDate || t.dueDate <= todayDate);
    const pendingHabits = habits.filter(h => !h.days?.[todayDay]);

    const briefingData = {
        date: todayDate,
        day: todayDay,
        userName: user.name,
        todayTasks: todayTasks.slice(0, 8),
        allPendingTasksCount: pendingTasks.length,
        pendingHabits: pendingHabits.map(h => ({ id: h.id, name: h.name })),
        upcomingReminders: reminders.slice(0, 8),
        streak: stats.streak,
        xp: stats.xp,
        coins: stats.coins,
        rank: stats.rank,
        weeklyHabitCompletionPct: stats.weeklyHabitCompletionPct,
        personalGoals: memory?.memoryEnabled ? (memory.personalGoals || "") : ""
    };

    const ai = getGeminiClient();
    let spokenSummary = "";
    let suggestions = [];
    let aiPowered = false;

    if (ai) {
        try {
            const langPref = memory?.preferredLanguage || "auto";
            const prompt = `Create a warm, energizing Morning Briefing for ${user.name} based ONLY on this real LifeTracker data:
${JSON.stringify(briefingData)}
Language preference: ${langPref} (if auto, use clear friendly English or light Hinglish).
Return valid JSON with exactly two fields:
{
  "spokenSummary": "A concise 3-4 sentence natural spoken morning briefing covering streak, pending habits, tasks, reminders, and motivation.",
  "suggestions": ["3 short actionable productivity suggestions grounded in their actual tasks/habits/goals"]
}`;
            const response = await ai.models.generateContent({
                model: DEFAULT_MODEL,
                contents: prompt,
                config: {
                    temperature: 0.5,
                    responseMimeType: "application/json"
                }
            });
            const parsed = JSON.parse(response.text || "{}");
            if (parsed.spokenSummary) {
                spokenSummary = String(parsed.spokenSummary);
                suggestions = Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 4).map(String) : [];
                aiPowered = true;
            }
        } catch (err) {
            console.warn("Gemini briefing generation fallback notice:", err.message);
        }
    }

    if (!spokenSummary) {
        spokenSummary = `Good morning ${user.name}! Today is ${todayDay}, ${todayDate}. You have ${todayTasks.length} pending task(s), ${pendingHabits.length} habit(s) left for today, and ${reminders.length} upcoming reminder(s). Your current streak is ${stats.streak} day(s) with ${stats.xp} XP.`;
        if (pendingHabits.length > 0) {
            suggestions.push(`Start with your first pending habit: "${pendingHabits[0].name}" to keep your ${stats.streak}-day streak alive.`);
        }
        if (todayTasks.length > 0) {
            const highTask = todayTasks.find(t => t.priority === "high") || todayTasks[0];
            suggestions.push(`Prioritize completing "${highTask.title}" (${highTask.priority} priority) first.`);
        }
        if (suggestions.length === 0) {
            suggestions.push("Add your key tasks and habits for today so TASHASTU can track your momentum!");
        }
    }

    return {
        ...briefingData,
        greeting: `Good morning, ${user.name}!`,
        todayDay,
        todaysTasks: briefingData.todayTasks,
        summary: spokenSummary,
        spokenSummary,
        suggestions,
        aiPowered
    };
}

module.exports = {
    runTashastuChat,
    generateMorningBriefing,
    isGeminiConfigured: () => Boolean((process.env.GEMINI_API_KEY || "").trim()),
    getGeminiModel: () => DEFAULT_MODEL
};
