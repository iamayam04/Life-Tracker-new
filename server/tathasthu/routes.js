const express = require("express");
const { createAuthMiddleware, createRateLimiter } = require("./auth");
const { confirmPendingAction, cancelPendingAction, ALLOWED_TOOLS } = require("./tools");
const {
    runTathasthuChat,
    generateMorningBriefing,
    FRIENDLY_ERROR_MSG,
    isGeminiConfigured,
    getGeminiModel
} = require("./geminiService");

function normalizeMemoryPayload(memory) {
    const goals = Array.isArray(memory.personalGoals)
        ? memory.personalGoals
        : String(memory.personalGoals || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const routine = (memory.routinePreferences && typeof memory.routinePreferences === "object")
        ? memory.routinePreferences
        : { wakeTime: "", focusStyle: String(memory.routinePreferences || "").trim() };
    return {
        ...memory,
        personalGoals: goals,
        routinePreferences: routine,
        conversationCount: Array.isArray(memory.conversationHistory) ? memory.conversationHistory.length : 0
    };
}

function createTathasthuRouter(dbHelpers) {
    const router = express.Router();
    const requireAuth = createAuthMiddleware(dbHelpers);
    const chatLimiter = createRateLimiter({ windowMs: 60000, maxRequests: 25 });

    router.use(requireAuth);

    router.get("/status", (req, res) => {
        res.json({
            ok: true,
            assistant: "TATHASTHU",
            tagline: "You Speak. It Acts.",
            wakeWord: "Hey TATHASTHU",
            geminiConfigured: isGeminiConfigured(),
            model: getGeminiModel(),
            allowedToolsCount: ALLOWED_TOOLS.size,
            userId: req.auth.userId
        });
    });

    router.post("/chat", chatLimiter, async (req, res) => {
        try {
            const rawMessage = String(req.body?.message || "").trim();
            const inputMode = req.body?.inputMode === "voice" ? "voice" : "text";
            const validLangs = new Set(["auto", "en", "hi", "hinglish"]);
            const preferredLanguage = validLangs.has(req.body?.preferredLanguage) ? req.body.preferredLanguage : undefined;

            if (!rawMessage) {
                res.status(400).json({ ok: false, message: "Kuch likhiye ya boliye." });
                return;
            }
            if (rawMessage.length > 2000) {
                res.status(400).json({ ok: false, message: "Message thoda chhota rakhiye (max 2000 characters)." });
                return;
            }

            const result = await runTathasthuChat({
                user: req.authenticatedUser,
                message: rawMessage,
                dbHelpers,
                inputMode,
                preferredLanguage
            });

            res.json({
                ok: true,
                ...result
            });
        } catch (err) {
            console.error("[TATHASTHU /chat error]:", err?.cause || err);
            const status = err.statusCode || 503;
            res.status(status).json({
                ok: false,
                retryable: true,
                code: err.code || "AI_UNAVAILABLE",
                message: FRIENDLY_ERROR_MSG
            });
        }
    });

    router.post("/confirm-action", chatLimiter, async (req, res) => {
        try {
            const confirmationId = String(req.body?.confirmationId || "").trim();
            if (!confirmationId) {
                res.status(400).json({ ok: false, message: "Confirmation ID missing hai." });
                return;
            }

            const result = await confirmPendingAction(req.auth.userId, confirmationId, dbHelpers);
            if (!result.ok) {
                res.status(result.status || 400).json({ ok: false, message: result.error || "Action confirm nahi ho paya." });
                return;
            }

            res.json({
                ok: true,
                message: `Done! ${result.summary}.`,
                toolName: result.toolName,
                data: result.data,
                clientActions: result.clientActions || []
            });
        } catch (err) {
            console.error("[TATHASTHU /confirm-action error]:", err);
            res.status(500).json({ ok: false, retryable: true, message: FRIENDLY_ERROR_MSG });
        }
    });

    router.post("/cancel-action", (req, res) => {
        const confirmationId = String(req.body?.confirmationId || "").trim();
        if (!confirmationId) {
            res.status(400).json({ ok: false, message: "Confirmation ID missing hai." });
            return;
        }
        const result = cancelPendingAction(req.auth.userId, confirmationId);
        res.json({
            ok: true,
            message: result.ok ? "Thik hai, cancel kar diya! Koi change nahi hua." : "Already cancelled."
        });
    });

    router.get("/briefing", chatLimiter, async (req, res) => {
        try {
            const briefing = await generateMorningBriefing(req.authenticatedUser, dbHelpers);
            res.json({ ok: true, briefing });
        } catch (err) {
            console.error("[TATHASTHU /briefing error]:", err);
            res.status(500).json({ ok: false, retryable: true, message: FRIENDLY_ERROR_MSG });
        }
    });

    router.get("/memory", async (req, res) => {
        try {
            const memory = await dbHelpers.getAiMemory(req.auth.userId);
            res.json({ ok: true, memory: normalizeMemoryPayload(memory) });
        } catch (err) {
            console.error("[TATHASTHU GET /memory error]:", err);
            res.status(500).json({ ok: false, retryable: true, message: FRIENDLY_ERROR_MSG });
        }
    });

    router.put("/memory", async (req, res) => {
        try {
            const current = await dbHelpers.getAiMemory(req.auth.userId);
            const body = req.body || {};
            const validLangs = new Set(["auto", "en", "hi", "hinglish"]);

            let nextGoals = current.personalGoals;
            if (body.personalGoals !== undefined) {
                nextGoals = Array.isArray(body.personalGoals)
                    ? body.personalGoals.map((g) => String(g || "").trim().slice(0, 140)).filter(Boolean).slice(0, 20)
                    : String(body.personalGoals).split(/\r?\n/).map((g) => g.trim().slice(0, 140)).filter(Boolean).slice(0, 20);
            }

            let nextRoutine = current.routinePreferences;
            if (body.routinePreferences !== undefined) {
                nextRoutine = (body.routinePreferences && typeof body.routinePreferences === "object")
                    ? {
                        wakeTime: String(body.routinePreferences.wakeTime || "").trim().slice(0, 40),
                        focusStyle: String(body.routinePreferences.focusStyle || "").trim().slice(0, 200)
                    }
                    : { wakeTime: "", focusStyle: String(body.routinePreferences || "").trim().slice(0, 200) };
            }

            const updated = {
                ...current,
                userId: req.auth.userId,
                memoryEnabled: body.memoryEnabled !== undefined ? Boolean(body.memoryEnabled) : current.memoryEnabled,
                consentGiven: body.consentGiven !== undefined ? Boolean(body.consentGiven) : current.consentGiven,
                preferredLanguage: validLangs.has(body.preferredLanguage) ? body.preferredLanguage : current.preferredLanguage,
                personalGoals: nextGoals,
                routinePreferences: nextRoutine,
                assistantSettings: {
                    ...(current.assistantSettings || {}),
                    ...(body.assistantSettings && typeof body.assistantSettings === "object" ? {
                        voiceEnabled: body.assistantSettings.voiceEnabled !== undefined ? Boolean(body.assistantSettings.voiceEnabled) : current.assistantSettings?.voiceEnabled,
                        autoSpeak: body.assistantSettings.autoSpeak !== undefined ? Boolean(body.assistantSettings.autoSpeak) : current.assistantSettings?.autoSpeak,
                        wakeWordEnabled: body.assistantSettings.wakeWordEnabled !== undefined ? Boolean(body.assistantSettings.wakeWordEnabled) : current.assistantSettings?.wakeWordEnabled,
                        morningBriefingEnabled: body.assistantSettings.morningBriefingEnabled !== undefined ? Boolean(body.assistantSettings.morningBriefingEnabled) : current.assistantSettings?.morningBriefingEnabled,
                        notificationsEnabled: body.assistantSettings.notificationsEnabled !== undefined ? Boolean(body.assistantSettings.notificationsEnabled) : current.assistantSettings?.notificationsEnabled,
                        replyAfterAction: body.assistantSettings.replyAfterAction !== undefined ? Boolean(body.assistantSettings.replyAfterAction) : current.assistantSettings?.replyAfterAction
                    } : {})
                }
            };

            if (!updated.memoryEnabled) {
                updated.conversationHistory = [];
            }

            await dbHelpers.saveAiMemory(req.auth.userId, updated);
            res.json({ ok: true, memory: normalizeMemoryPayload(updated) });
        } catch (err) {
            console.error("[TATHASTHU PUT /memory error]:", err);
            res.status(500).json({ ok: false, retryable: true, message: FRIENDLY_ERROR_MSG });
        }
    });

    router.delete("/memory", async (req, res) => {
        try {
            const cleared = await dbHelpers.clearAiMemory(req.auth.userId);
            res.json({ ok: true, memory: normalizeMemoryPayload(cleared), message: "Conversation memory cleared!" });
        } catch (err) {
            console.error("[TATHASTHU DELETE /memory error]:", err);
            res.status(500).json({ ok: false, retryable: true, message: FRIENDLY_ERROR_MSG });
        }
    });

    return router;
}

module.exports = { createTathasthuRouter };
