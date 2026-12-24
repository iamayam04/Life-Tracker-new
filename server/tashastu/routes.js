const express = require("express");
const { createAuthMiddleware, createRateLimiter } = require("./auth");
const { confirmPendingAction, cancelPendingAction, ALLOWED_TOOLS } = require("./tools");
const { runTashastuChat, generateMorningBriefing, isGeminiConfigured, getGeminiModel } = require("./geminiService");

function createTashastuRouter(dbHelpers) {
    const router = express.Router();
    const requireAuth = createAuthMiddleware(dbHelpers);
    const chatLimiter = createRateLimiter({ windowMs: 60000, maxRequests: 25 });

    // Protect all TASHASTU routes with signed token authentication
    router.use(requireAuth);

    router.get("/status", (req, res) => {
        res.json({
            ok: true,
            assistant: "TASHASTU",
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

            if (!rawMessage) {
                res.status(400).json({ message: "Message cannot be empty." });
                return;
            }
            if (rawMessage.length > 2000) {
                res.status(400).json({ message: "Message is too long (maximum 2000 characters)." });
                return;
            }

            const result = await runTashastuChat({
                user: req.authenticatedUser,
                message: rawMessage,
                dbHelpers,
                inputMode
            });

            res.json({
                ok: true,
                ...result
            });
        } catch (err) {
            console.error("TASHASTU chat error:", err);
            const status = err.statusCode || (String(err.message || "").includes("API_KEY") ? 503 : 500);
            res.status(status).json({
                ok: false,
                code: err.code || "AI_ERROR",
                message: err.message || "TASHASTU encountered an error processing your request."
            });
        }
    });

    router.post("/confirm-action", chatLimiter, async (req, res) => {
        try {
            const confirmationId = String(req.body?.confirmationId || "").trim();
            if (!confirmationId) {
                res.status(400).json({ ok: false, message: "confirmationId is required." });
                return;
            }

            const result = await confirmPendingAction(req.auth.userId, confirmationId, dbHelpers);
            if (!result.ok) {
                res.status(result.status || 400).json({ ok: false, message: result.error });
                return;
            }

            res.json({
                ok: true,
                message: `Confirmed and completed: ${result.summary}`,
                toolName: result.toolName,
                data: result.data,
                clientActions: result.clientActions || []
            });
        } catch (err) {
            console.error("TASHASTU confirm-action error:", err);
            res.status(500).json({ ok: false, message: "Failed to execute confirmed action." });
        }
    });

    router.post("/cancel-action", (req, res) => {
        const confirmationId = String(req.body?.confirmationId || "").trim();
        if (!confirmationId) {
            res.status(400).json({ ok: false, message: "confirmationId is required." });
            return;
        }
        const result = cancelPendingAction(req.auth.userId, confirmationId);
        res.json({
            ok: true,
            message: result.ok ? `Cancelled: ${result.summary}. No changes were made.` : "Action already cancelled."
        });
    });

    router.get("/briefing", chatLimiter, async (req, res) => {
        try {
            const briefing = await generateMorningBriefing(req.authenticatedUser, dbHelpers);
            res.json({ ok: true, briefing });
        } catch (err) {
            console.error("TASHASTU briefing error:", err);
            res.status(500).json({ ok: false, message: "Failed to load morning briefing." });
        }
    });

    router.get("/memory", async (req, res) => {
        try {
            const memory = await dbHelpers.getAiMemory(req.auth.userId);
            const normalizedGoals = Array.isArray(memory.personalGoals)
                ? memory.personalGoals
                : String(memory.personalGoals || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const normalizedRoutine = (memory.routinePreferences && typeof memory.routinePreferences === "object")
                ? memory.routinePreferences
                : { wakeTime: "", focusStyle: String(memory.routinePreferences || "").trim() };
            res.json({
                ok: true,
                memory: {
                    ...memory,
                    personalGoals: normalizedGoals,
                    routinePreferences: normalizedRoutine,
                    conversationCount: Array.isArray(memory.conversationHistory) ? memory.conversationHistory.length : 0
                }
            });
        } catch (err) {
            console.error("TASHASTU get memory error:", err);
            res.status(500).json({ ok: false, message: "Failed to load AI memory." });
        }
    });

    router.put("/memory", async (req, res) => {
        try {
            const current = await dbHelpers.getAiMemory(req.auth.userId);
            const body = req.body || {};
            const validLangs = new Set(["auto", "en", "hi", "hinglish"]);

            let nextGoals = current.personalGoals;
            if (body.personalGoals !== undefined) {
                if (Array.isArray(body.personalGoals)) {
                    nextGoals = body.personalGoals.map(g => String(g || "").trim().slice(0, 140)).filter(Boolean).slice(0, 20);
                } else {
                    nextGoals = String(body.personalGoals).split(/\r?\n/).map(g => g.trim().slice(0, 140)).filter(Boolean).slice(0, 20);
                }
            }

            let nextRoutine = current.routinePreferences;
            if (body.routinePreferences !== undefined) {
                if (body.routinePreferences && typeof body.routinePreferences === "object") {
                    nextRoutine = {
                        wakeTime: String(body.routinePreferences.wakeTime || "").trim().slice(0, 40),
                        focusStyle: String(body.routinePreferences.focusStyle || "").trim().slice(0, 200)
                    };
                } else {
                    nextRoutine = {
                        wakeTime: "",
                        focusStyle: String(body.routinePreferences || "").trim().slice(0, 200)
                    };
                }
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
                        morningBriefingEnabled: body.assistantSettings.morningBriefingEnabled !== undefined ? Boolean(body.assistantSettings.morningBriefingEnabled) : current.assistantSettings?.morningBriefingEnabled
                    } : {})
                }
            };

            if (!updated.memoryEnabled) {
                updated.conversationHistory = [];
            }

            await dbHelpers.saveAiMemory(req.auth.userId, updated);
            res.json({
                ok: true,
                memory: {
                    ...updated,
                    conversationCount: Array.isArray(updated.conversationHistory) ? updated.conversationHistory.length : 0
                }
            });
        } catch (err) {
            console.error("TASHASTU update memory error:", err);
            res.status(500).json({ ok: false, message: "Failed to save AI memory settings." });
        }
    });

    router.delete("/memory", async (req, res) => {
        try {
            const cleared = await dbHelpers.clearAiMemory(req.auth.userId);
            res.json({ ok: true, memory: cleared, message: "TASHASTU AI memory cleared successfully." });
        } catch (err) {
            console.error("TASHASTU clear memory error:", err);
            res.status(500).json({ ok: false, message: "Failed to clear AI memory." });
        }
    });

    return router;
}

module.exports = { createTashastuRouter };
