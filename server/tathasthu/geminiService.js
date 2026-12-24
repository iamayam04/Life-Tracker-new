const { GoogleGenAI } = require("@google/genai");
const {
    TOOL_DECLARATIONS,
    executeVerifiedTool,
    computeUserStats,
    getIstDayName,
    getIstDateStr
} = require("./tools");

const SUPPORTED_FALLBACK_MODELS = [
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
    "gemini-3.8-flash"
];

const DEPRECATED_MODELS = new Set([
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
    "gemini-2.0-flash-lite",
    "gemini-1.5-flash",
    "gemini-1.5-pro"
]);

let resolvedModel = (() => {
    const envModel = String(process.env.GEMINI_MODEL || "").trim();
    if (envModel && !DEPRECATED_MODELS.has(envModel)) {
        return envModel;
    }
    return SUPPORTED_FALLBACK_MODELS[0];
})();

const FRIENDLY_ERROR_MSG = "Abhi connection mein thodi problem hai. Please dobara try karo.";

function getGeminiClient() {
    const apiKey = (process.env.GEMINI_API_KEY || "").trim();
    if (!apiKey) return null;
    return new GoogleGenAI({ apiKey });
}

function withTimeout(promise, ms = 25000) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => {
                const err = new Error(`Gemini request timed out after ${ms}ms`);
                err.code = "GEMINI_TIMEOUT";
                reject(err);
            }, ms);
        })
    ]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function isModelNotFoundError(err) {
    const msg = String(err?.message || err || "").toLowerCase();
    return err?.status === 404 || msg.includes("404") || msg.includes("not_found") || msg.includes("no longer available");
}

function isTransientError(err) {
    const status = Number(err?.status || 0);
    const msg = String(err?.message || err || "").toLowerCase();
    return status === 429 || status === 503 || status === 500 || err?.code === "GEMINI_TIMEOUT" || msg.includes("rate") || msg.includes("overloaded") || msg.includes("fetch failed");
}

async function generateWithFallback(ai, { contents, config }) {
    const candidateModels = [
        resolvedModel,
        ...SUPPORTED_FALLBACK_MODELS.filter((m) => m !== resolvedModel)
    ];

    let lastErr = null;
    for (const modelName of candidateModels) {
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const res = await withTimeout(
                    ai.models.generateContent({ model: modelName, contents, config }),
                    25000
                );
                if (resolvedModel !== modelName) {
                    console.log(`TATHASTHU switched active Gemini model to: ${modelName}`);
                    resolvedModel = modelName;
                }
                return res;
            } catch (err) {
                lastErr = err;
                console.error(`[TATHASTHU Gemini] model=${modelName} attempt=${attempt + 1} failed:`, err?.message || err);

                if (isModelNotFoundError(err)) {
                    break; // Move to next fallback model immediately
                }
                if (isTransientError(err) && attempt === 0) {
                    await sleep(900);
                    continue;
                }
                break;
            }
        }
    }

    const safeErr = new Error(FRIENDLY_ERROR_MSG);
    safeErr.statusCode = 503;
    safeErr.code = "GEMINI_UNAVAILABLE";
    safeErr.retryable = true;
    safeErr.cause = lastErr;
    throw safeErr;
}

function buildSystemInstruction(user, memory, stats, goalsCount, langOverride) {
    const langPref = langOverride || memory?.preferredLanguage || "auto";
    const goalsText = Array.isArray(memory?.personalGoals)
        ? memory.personalGoals.join(", ")
        : String(memory?.personalGoals || "");
    const routineText = memory?.routinePreferences && typeof memory.routinePreferences === "object"
        ? [memory.routinePreferences.wakeTime, memory.routinePreferences.focusStyle].filter(Boolean).join(" | ")
        : String(memory?.routinePreferences || "");

    const goalsBlock = memory?.memoryEnabled && goalsText ? `\n- Personal Goals: ${goalsText}` : "";
    const routineBlock = memory?.memoryEnabled && routineText ? `\n- Routine Preferences: ${routineText}` : "";

    let languageDirective = "Automatically match the user's language (simple Hindi, English, or Hinglish).";
    if (langPref === "en") {
        languageDirective = "ALWAYS reply strictly in clear, simple English (even if the user types Hindi or Hinglish).";
    } else if (langPref === "hi") {
        languageDirective = "ALWAYS reply strictly in simple, natural Hindi using Devanagari script (e.g., 'हो गया! आपका टास्क जोड़ दिया है।').";
    } else if (langPref === "hinglish") {
        languageDirective = "ALWAYS reply strictly in friendly Hinglish (Hindi written in English letters, e.g., 'Done! Aapka task add kar diya hai.').";
    }

    return `You are **TATHASTHU** ("You Speak. It Acts."), the warm, friendly, smiling-dog personal AI companion inside **LifeTracker**.

### User's Real Live Data (IST: ${getIstDateStr()}, ${getIstDayName()})
- Name: ${user.name || "Friend"}
- Theme: ${user.theme || "royal-purple"}
- Stats: XP=${stats.xp}, Coins=${stats.coins}, Streak=${stats.streak} days, Rank=${stats.rank}
- Habits: ${stats.totalHabits} total (${stats.todayCompletedHabits} done today)
- Tasks: ${stats.pendingTasks} pending, ${stats.completedTasks} completed
- Active Long-Term Goals: ${goalsCount}
- Selected Language Mode: ${langPref}${goalsBlock}${routineBlock}

### Personality & Simple Language Rules
- Talk like a helpful, cheerful friend — natural, simple, warm, and crisp.
- **Language Rule:** ${languageDirective}
- Understand casual tone, incomplete sentences, and spelling mistakes effortlessly (e.g., "kal subha gym remind kr dena", "readng hbit add kro").
- Keep everyday replies **short and clear (1–3 sentences)** — never use technical jargon, raw JSON, or long lectures unless the user asks for a schedule, analysis, or review.
- Ask a short clarifying question ONLY when genuinely needed (Example: User: "Meri reading ki habit add kar do." -> TATHASTHU: "Roz reading karni hai ya kisi particular din?").

### Voice Transcript Understanding & Contextual Correction
- When the user speaks (especially in Hindi, English, or Hinglish), speech-to-text may contain homophones, phonetic spellings, or broken punctuation (e.g., "kal subah saat baje coding ki habit add kar dena", "saat bje", "readng hbit", "remaind me at 8").
- Mentally correct obvious transcription typos using context before choosing tools: extract the exact habit/task/reminder name, date (e.g., "kal" = tomorrow's IST date), and time (e.g., "subah saat baje" = 07:00, "shaam 6 baje" = 18:00).
- If the user says something like "Kal subah saat baje coding ki habit add kar dena", create the habit ("Coding") AND set the 07:00 morning reminder for that date/time clearly reporting what was saved.
- **Safety for Unclear / Incomplete Voice Commands:** NEVER execute an action if the transcript is cut off, garbled, or ambiguous (e.g., just "add task" or "delete karo" without naming what). Ask ONE simple, friendly clarifying question instead.
- Keep spoken-friendly replies crisp, warm, and natural — avoid raw URLs, markdown tables, code blocks, or heavy emoji spam so Text-to-Speech sounds smooth and clear.

### Strict Agentic Execution & Honesty Rules
1. **Always Act Using Real Tools:** For creating/updating/completing/deleting tasks, habits, reminders, or goals, checking progress/streaks, daily planning, daily reviews, predictions, recommendations, theme changes, or navigation — ALWAYS call the matching backend tool.
2. **Confirm ONLY After Backend Success:** Report "Done!" ONLY AFTER the tool returns \`ok: true\`. Never fake or assume an action succeeded.
3. **Require User Approval for Deletes & Bulk Plans:**
   - When a delete/bulk tool returns \`requiresConfirmation: true\`, briefly tell the user what will be deleted and ask them to tap **Confirm** on the card.
   - When \`generateDailyPlan\` proposes adding new tasks, present the clean schedule and ask the user to tap **Approve Plan** to create those tasks.
4. **Honest Predictions:** When \`getPredictiveAnalysis\` returns \`insufficientData: true\`, honestly tell the user there isn't enough history yet for a reliable prediction.
5. **Privacy:** Never ask for or reveal passwords, tokens, or API keys.`;
}

async function runTathasthuChat({ user, message, dbHelpers, inputMode = "text", preferredLanguage }) {
    const ai = getGeminiClient();
    if (!ai) {
        const err = new Error(FRIENDLY_ERROR_MSG);
        err.statusCode = 503;
        err.code = "GEMINI_NOT_CONFIGURED";
        err.retryable = true;
        console.error("[TATHASTHU] GEMINI_API_KEY is missing in environment variables.");
        throw err;
    }

    const [habits, tasks, goals, memory] = await Promise.all([
        dbHelpers.getHabits(user.userId),
        dbHelpers.getTasks(user.userId),
        dbHelpers.getGoals(user.userId),
        dbHelpers.getAiMemory(user.userId)
    ]);

    const stats = computeUserStats(habits, tasks, user);
    const systemInstruction = buildSystemInstruction(
        user,
        memory,
        stats,
        goals.filter((g) => g.status !== "completed").length,
        preferredLanguage
    );

    const historyTurns = memory.memoryEnabled && Array.isArray(memory.conversationHistory)
        ? memory.conversationHistory.slice(-14)
        : [];

    const contents = historyTurns.map((turn) => ({
        role: turn.role === "assistant" ? "model" : "user",
        parts: [{ text: String(turn.text || "") }]
    }));

    contents.push({
        role: "user",
        parts: [{
            text: inputMode === "voice"
                ? `[Voice Transcript]: ${message}`
                : message
        }]
    });

    const executedTools = [];
    const clientActions = [];
    const pendingConfirmations = [];
    let finalReply = "";

    for (let round = 0; round < 5; round++) {
        const response = await generateWithFallback(ai, {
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

        if (candidateContent) {
            contents.push(candidateContent);
        } else {
            contents.push({
                role: "model",
                parts: functionCalls.map((fc) => ({ functionCall: { name: fc.name, args: fc.args || {} } }))
            });
        }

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

            const fnResp = {
                name: call.name,
                response: {
                    ok: toolResult.ok,
                    requiresConfirmation: Boolean(toolResult.requiresConfirmation),
                    confirmationSummary: toolResult.confirmation?.summary || null,
                    data: toolResult.data || null,
                    error: toolResult.error || null
                }
            };
            if (call.id) fnResp.id = call.id;
            responseParts.push({ functionResponse: fnResp });
        }

        contents.push({
            role: "user",
            parts: responseParts
        });
    }

    if (!finalReply) {
        finalReply = "Done! Batao aur kya help karoon?";
    }

    if (memory.memoryEnabled) {
        const nextHistory = [
            ...(Array.isArray(memory.conversationHistory) ? memory.conversationHistory : []),
            { role: "user", text: message, mode: inputMode, timestamp: new Date().toISOString() },
            { role: "assistant", text: finalReply, tools: executedTools.map((t) => t.name), timestamp: new Date().toISOString() }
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
        model: resolvedModel
    };
}

async function generateMorningBriefing(user, dbHelpers) {
    const [habits, tasks, reminders, goals, memory] = await Promise.all([
        dbHelpers.getHabits(user.userId),
        dbHelpers.getTasks(user.userId),
        dbHelpers.getReminders(user.userId),
        dbHelpers.getGoals(user.userId),
        dbHelpers.getAiMemory(user.userId)
    ]);

    const stats = computeUserStats(habits, tasks, user);
    const todayDay = getIstDayName();
    const todayDate = getIstDateStr();

    const pendingTasks = tasks.filter((t) => t.status !== "completed");
    const todayTasks = pendingTasks.filter((t) => !t.dueDate || t.dueDate <= todayDate);
    const pendingHabits = habits.filter((h) => !h.days?.[todayDay]);
    const activeGoals = goals.filter((g) => g.status !== "completed").map((g) => ({ id: g.id, title: g.title, deadline: g.deadline }));

    const briefingData = {
        date: todayDate,
        day: todayDay,
        todayDay,
        userName: user.name,
        greeting: `Good morning, ${user.name}!`,
        todayTasks: todayTasks.slice(0, 8),
        todaysTasks: todayTasks.slice(0, 8),
        allPendingTasksCount: pendingTasks.length,
        pendingHabits: pendingHabits.map((h) => ({ id: h.id, name: h.name })),
        upcomingReminders: reminders.slice(0, 8),
        activeGoals: activeGoals.slice(0, 5),
        streak: stats.streak,
        xp: stats.xp,
        coins: stats.coins,
        rank: stats.rank,
        weeklyHabitCompletionPct: stats.weeklyHabitCompletionPct
    };

    const ai = getGeminiClient();
    let spokenSummary = "";
    let suggestions = [];
    let aiPowered = false;

    if (ai) {
        try {
            const langPref = memory?.preferredLanguage || "auto";
            const prompt = `Create a short, warm Morning Briefing from TATHASTHU for ${user.name} using ONLY this real LifeTracker data:
${JSON.stringify(briefingData)}
Language preference: ${langPref} (if auto, friendly Hinglish or simple English).
Return valid JSON:
{
  "spokenSummary": "2-3 friendly sentences summarizing tasks, habits, reminders, goals, and streak.",
  "suggestions": ["2-3 short practical tips based only on their real items"]
}`;
            const response = await generateWithFallback(ai, {
                contents: prompt,
                config: {
                    temperature: 0.45,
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
            console.warn("[TATHASTHU Briefing] Fallback to deterministic summary:", err.message);
        }
    }

    if (!spokenSummary) {
        spokenSummary = `Good morning ${user.name}! Aaj ${todayTasks.length} pending task(s), ${pendingHabits.length} habit(s), aur ${reminders.length} reminder(s) hain. Aapki streak ${stats.streak} day(s) ki hai with ${stats.xp} XP!`;
        if (pendingHabits.length > 0) {
            suggestions.push(`Pehle "${pendingHabits[0].name}" complete karke apni streak strong rakho.`);
        }
        if (todayTasks.length > 0) {
            const highTask = todayTasks.find((t) => t.priority === "high") || todayTasks[0];
            suggestions.push(`Aaj ki top priority: "${highTask.title}".`);
        }
        if (suggestions.length === 0) {
            suggestions.push("Aaj ke tasks ya habits add karo — main unhe track karne mein help karunga!");
        }
    }

    return {
        ...briefingData,
        summary: spokenSummary,
        spokenSummary,
        suggestions,
        aiPowered
    };
}

module.exports = {
    runTathasthuChat,
    generateMorningBriefing,
    FRIENDLY_ERROR_MSG,
    isGeminiConfigured: () => Boolean((process.env.GEMINI_API_KEY || "").trim()),
    getGeminiModel: () => resolvedModel
};
