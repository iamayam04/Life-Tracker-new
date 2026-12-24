/* =========================================================
   TATHASTHU AI — Patient Voice Recognition, High-Clarity TTS,
   Continuous Conversation & Auto-Ducking Music Integration
   "You Speak. It Acts." | Wake Word: "Hey TATHASTHU"
   ========================================================= */
(function () {
    "use strict";

    let currentUser = null;
    try {
        currentUser = JSON.parse(localStorage.getItem("currentUser"));
    } catch {
        currentUser = null;
    }

    // Mount strictly on authenticated pages
    if (!currentUser || !currentUser.userId || !window.lifeTrackerApi) {
        return;
    }

    const IS_SUBPAGE = window.location.pathname.includes("/pages/");
    const ROUTE_PREFIX = IS_SUBPAGE ? "../" : "";
    const MASCOT_SRC = `${ROUTE_PREFIX}assets/image/tathasthu-mascot.png`;
    const POS_KEY = `tathasthuNotchTop_${currentUser.userId}`;
    const PREF_KEY = `tathasthuPrefs_${currentUser.userId}`;

    const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    const SpeechSynthesisApi = window.speechSynthesis || null;

    const VALID_STATES = ["idle", "welcome", "listening", "thinking", "working", "speaking", "success", "error"];
    const STATUS_LABELS = {
        idle: "Ready",
        welcome: "Ready",
        listening: "Listening...",
        thinking: "Thinking...",
        working: "Working on it...",
        speaking: "Speaking...",
        success: "Ready",
        error: "Ready"
    };

    const VALID_DURATIONS = [15, 30, 60];
    const SILENCE_FINALIZE_MS = 4000; // 4 seconds natural pause tolerance (3–5s)

    const prefs = (() => {
        try {
            return JSON.parse(localStorage.getItem(PREF_KEY)) || {};
        } catch {
            return {};
        }
    })();

    const state = {
        isOpen: false,
        settingsOpen: false,
        aiState: "idle",
        muted: Boolean(prefs.muted),
        autoSpeak: prefs.autoSpeak !== false,
        replyAfterAction: prefs.replyAfterAction !== false,
        wakeWordEnabled: Boolean(prefs.wakeWordEnabled),
        continuousMode: Boolean(prefs.continuousMode),
        notificationsEnabled: prefs.notificationsEnabled !== false,
        language: prefs.language || "auto",
        listenDurationSec: VALID_DURATIONS.includes(Number(prefs.listenDurationSec)) ? Number(prefs.listenDurationSec) : 60,
        voiceRate: typeof prefs.voiceRate === "number" ? Math.min(1.4, Math.max(0.75, prefs.voiceRate)) : 1.0,
        voicePitch: typeof prefs.voicePitch === "number" ? Math.min(1.25, Math.max(0.8, prefs.voicePitch)) : 1.02,
        voiceVolume: typeof prefs.voiceVolume === "number" ? Math.min(1, Math.max(0.1, prefs.voiceVolume)) : 1.0,
        isListening: false,
        isSpeaking: false,
        isProcessing: false,
        recognition: null,
        wakeRecognition: null,
        micEnhancementStream: null,
        accumulatedTranscript: "",
        latestInterim: "",
        listenStartedAt: 0,
        listenMaxTimer: null,
        listenCountdownInterval: null,
        silenceTimer: null,
        manualStopAction: null, // "send" | "edit" | "cancel" | null
        ttsToken: 0,
        ttsPauseTimer: null,
        continuousResumeTimer: null,
        stateTimer: null,
        hasMessages: false,
        lastAssistantReply: "",
        lastBriefing: null
    };

    function savePrefs() {
        localStorage.setItem(PREF_KEY, JSON.stringify({
            muted: state.muted,
            autoSpeak: state.autoSpeak,
            replyAfterAction: state.replyAfterAction,
            wakeWordEnabled: state.wakeWordEnabled,
            continuousMode: state.continuousMode,
            notificationsEnabled: state.notificationsEnabled,
            language: state.language,
            listenDurationSec: state.listenDurationSec,
            voiceRate: state.voiceRate,
            voicePitch: state.voicePitch,
            voiceVolume: state.voiceVolume
        }));
    }

    function escapeHtml(value) {
        return String(value ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function resolvePageHref(targetPath) {
        const clean = String(targetPath || "dashboard.html").replace(/^\/+/, "");
        return `${ROUTE_PREFIX}${clean}`;
    }

    // ==================== MUSIC AUTO-DUCKING BRIDGE ====================

    function duckMusic(reason) {
        if (window.lifeTrackerMusic && typeof window.lifeTrackerMusic.duckForVoice === "function") {
            window.lifeTrackerMusic.duckForVoice(reason);
        }
    }

    function restoreMusic(reason) {
        if (window.lifeTrackerMusic && typeof window.lifeTrackerMusic.restoreAfterVoice === "function") {
            window.lifeTrackerMusic.restoreAfterVoice(reason);
        }
    }

    // ==================== SPEECH NORMALIZATION & NATURAL TTS ====================

    const MONTH_NAMES = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"
    ];

    function normalizeTextForSpeech(raw) {
        let text = String(raw || "");

        // Remove fenced code blocks and inline markdown formatting
        text = text.replace(/```[\s\S]*?```/g, " ");
        text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, "$1");
        text = text.replace(/https?:\/\/\S+/g, "link");
        text = text.replace(/[*_`#~>|]/g, " ");
        text = text.replace(/^\s*[-•●▪◦]\s+/gm, "");

        // Strip emojis & pictographic symbols so TTS never reads "rocket" / "fire" awkwardly
        try {
            text = text.replace(/\p{Extended_Pictographic}/gu, " ");
        } catch {
            text = text.replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, " ");
        }

        // Convert ISO dates (2026-12-26) -> "26 December 2026"
        text = text.replace(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, (_m, y, mo, d) => {
            const month = MONTH_NAMES[Math.max(0, Math.min(11, Number(mo) - 1))] || mo;
            return `${Number(d)} ${month} ${y}`;
        });

        // Convert 24h HH:MM times without AM/PM -> natural 12h spoken times
        text = text.replace(/\b([01]?\d|2[0-3]):([0-5]\d)\b(?!\s*(?:am|pm))/gi, (_m, hh, mm) => {
            const h24 = Number(hh);
            const m = Number(mm);
            const period = h24 >= 12 ? "PM" : "AM";
            const h12 = (h24 % 12) || 12;
            return m === 0 ? `${h12} ${period}` : `${h12}:${mm} ${period}`;
        });

        // Friendly pronunciation tweaks
        text = text.replace(/\bXP\b/g, "X P");
        text = text.replace(/\be\.g\./gi, "for example");
        text = text.replace(/\s+/g, " ").trim();
        return text;
    }

    function splitIntoSpeechChunks(cleanText) {
        if (!cleanText) return [];
        // Split on English/Hindi sentence terminators while keeping natural clause lengths
        const sentences = cleanText
            .split(/(?<=[.!?।])\s+/)
            .map((s) => s.trim())
            .filter(Boolean);

        const chunks = [];
        for (const s of sentences) {
            if (s.length <= 180) {
                chunks.push(s);
            } else {
                const subParts = s.split(/(?<=[,;:])\s+/).map((p) => p.trim()).filter(Boolean);
                chunks.push(...subParts);
            }
        }
        return chunks;
    }

    function pickBestVoice(langCode) {
        if (!SpeechSynthesisApi) return null;
        const voices = SpeechSynthesisApi.getVoices() || [];
        if (voices.length === 0) return null;

        const target = langCode.toLowerCase();
        const shortLang = target.slice(0, 2);

        function scoreVoice(v) {
            const vl = (v.lang || "").toLowerCase();
            const vn = (v.name || "").toLowerCase();
            let score = 0;
            if (vl === target) score += 45;
            else if (vl.startsWith(shortLang)) score += 25;
            else if (shortLang === "en" && vl.startsWith("en")) score += 18;
            else return -1;

            if (vn.includes("natural") || vn.includes("neural") || vn.includes("online")) score += 30;
            if (vn.includes("google")) score += 24;
            if (vn.includes("microsoft") && (vn.includes("neerja") || vn.includes("prabhat") || vn.includes("swara") || vn.includes("madhur") || vn.includes("aria"))) score += 28;
            if (vn.includes("samantha") || vn.includes("rishi") || vn.includes("lekha")) score += 18;
            if (!v.localService) score += 6;
            return score;
        }

        const ranked = voices
            .map((v) => ({ v, s: scoreVoice(v) }))
            .filter((x) => x.s > 0)
            .sort((a, b) => b.s - a.s);

        return ranked.length > 0 ? ranked[0].v : voices[0];
    }

    function detectSpeechLang(text) {
        if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
        if (state.language === "hi") return "hi-IN";
        if (state.language === "en") return "en-IN";
        return "en-IN"; // Natural Indian English accent handles Hinglish & English clearly
    }

    function getRecognitionLang() {
        if (state.language === "hi") return "hi-IN";
        if (state.language === "en") return "en-IN";
        return "en-IN"; // Best accuracy for Hinglish + Indian English + Hindi keywords in Chrome/Edge
    }

    const firstName = (currentUser.name || "Friend").trim().split(/\s+/)[0];

    // ==================== BUILD CLEAN MINIMAL UI ====================

    const root = document.createElement("div");
    root.className = "tathasthu-root";
    root.id = "tathasthuRoot";

    root.innerHTML = `
        <!-- Peeking Dog Mascot Floating Notch -->
        <div id="tathasthuNotch" class="tathasthu-notch" role="button" tabindex="0" aria-label="Open TATHASTHU AI Assistant" title="TATHASTHU — You Speak. It Acts.">
            <div class="tathasthu-notch-mascot-wrap">
                <img id="tathNotchMascot" class="tathasthu-mascot-img state-idle" src="${MASCOT_SRC}" alt="TATHASTHU Mascot">
            </div>
            <div class="tathasthu-notch-text">
                <span class="tathasthu-notch-name">TATHASTHU</span>
                <span class="tathasthu-notch-status">
                    <span id="tathNotchDot" class="tathasthu-status-dot state-idle"></span>
                    <span id="tathNotchLabel">Ready</span>
                </span>
            </div>
        </div>

        <div id="tathasthuBackdrop" class="tathasthu-backdrop" aria-hidden="true"></div>

        <!-- Clean Minimal Assistant Panel -->
        <aside id="tathasthuPanel" class="tathasthu-panel" role="dialog" aria-label="TATHASTHU AI Assistant" aria-hidden="true">
            <!-- Header: ONLY Mascot, Name, Status, Settings, Close -->
            <header class="tathasthu-header">
                <div class="tathasthu-header-left">
                    <div class="tathasthu-header-avatar">
                        <img id="tathHeaderMascot" class="tathasthu-mascot-img state-idle" src="${MASCOT_SRC}" alt="TATHASTHU">
                    </div>
                    <div class="tathasthu-header-meta">
                        <span class="tathasthu-header-name">TATHASTHU</span>
                        <span class="tathasthu-header-status">
                            <span id="tathHeaderDot" class="tathasthu-status-dot state-idle"></span>
                            <span id="tathStatusText">Ready</span>
                            <span id="tathThinkingDots" class="tathasthu-thinking-dots" aria-hidden="true"><span></span><span></span><span></span></span>
                        </span>
                    </div>
                </div>
                <div class="tathasthu-header-actions">
                    <button type="button" id="tathSettingsBtn" class="tathasthu-icon-btn" title="Settings" aria-label="Open TATHASTHU Settings">⚙️</button>
                    <button type="button" id="tathCloseBtn" class="tathasthu-icon-btn" title="Close" aria-label="Close TATHASTHU">✕</button>
                </div>
            </header>

            <!-- Quick Language & Action Reply Bar -->
            <div class="tathasthu-quick-prefs">
                <select id="tathQuickLangSelect" class="tathasthu-mini-select" aria-label="TATHASTHU language" title="Choose TATHASTHU language">
                    <option value="auto">🌐 Auto</option>
                    <option value="en">🇬🇧 English</option>
                    <option value="hi">🇮🇳 हिंदी</option>
                    <option value="hinglish">🇮🇳 Hinglish</option>
                </select>
                <button type="button" id="tathReplyAfterActionBtn" class="tathasthu-mini-toggle on" title="Toggle reply after completing tasks/actions">💬 Reply: ON</button>
            </div>

            <!-- Continuous Hands-Free Conversation Active Banner -->
            <div id="tathConvBanner" class="tathasthu-conv-banner">
                <span>🎙️ Hands-Free Conversation Active</span>
                <button type="button" id="tathStopConvBtn" class="tathasthu-btn tathasthu-btn-danger" style="padding:4px 10px;font-size:11.5px;">⏹ Stop Conversation</button>
            </div>

            <div id="tathAuthBar" class="tathasthu-auth-bar">
                <span>Please sign in again to activate TATHASTHU.</span>
                <a href="${resolvePageHref("login.html")}" class="tathasthu-btn tathasthu-btn-primary">Sign In</a>
            </div>

            <div class="tathasthu-body">
                <!-- Chat & Welcome Area -->
                <div id="tathMessages" class="tathasthu-messages" aria-live="polite">
                    <div id="tathWelcome" class="tathasthu-welcome">
                        <div class="tathasthu-welcome-mascot">
                            <img id="tathWelcomeMascot" class="tathasthu-mascot-img state-welcome" src="${MASCOT_SRC}" alt="TATHASTHU Mascot">
                        </div>
                        <h3 class="tathasthu-welcome-title">Hey ${escapeHtml(firstName)}! Aaj kya karna hai?</h3>
                        <p class="tathasthu-welcome-tagline">You Speak. It Acts.</p>
                        <div class="tathasthu-quick-grid">
                            <button type="button" class="tathasthu-quick-btn" data-quick="Add a new task for me today">➕ Add Task</button>
                            <button type="button" class="tathasthu-quick-btn" data-quick="Show my pending habits for today">🔥 My Habits</button>
                            <button type="button" class="tathasthu-quick-btn" data-quick="Plan my day based on my tasks, habits, and reminders">🗓 Plan My Day</button>
                            <button type="button" class="tathasthu-quick-btn" data-quick="Show my progress, streak, XP, and coins">📊 My Progress</button>
                        </div>
                    </div>
                </div>

                <!-- Live Voice Listening / Speaking Strip -->
                <div id="tathVoiceBar" class="tathasthu-voice-bar">
                    <div class="tathasthu-voice-bar-top">
                        <div class="tathasthu-voice-bar-left">
                            <img id="tathVoiceMascot" class="tathasthu-mascot-img state-idle" src="${MASCOT_SRC}" alt="" style="width:28px;height:28px;">
                            <span id="tathVoiceBarText" class="tathasthu-voice-bar-text">Listening...</span>
                        </div>
                        <span id="tathVoiceTimer" class="tathasthu-voice-timer">01:00</span>
                    </div>
                    <div class="tathasthu-voice-actions">
                        <button type="button" id="tathSendVoiceNowBtn" class="tathasthu-btn tathasthu-btn-primary" style="padding:5px 10px;font-size:11.5px;display:none;">✓ Send Now</button>
                        <button type="button" id="tathEditVoiceBtn" class="tathasthu-btn" style="padding:5px 10px;font-size:11.5px;display:none;">✎ Stop & Edit</button>
                        <button type="button" id="tathInterruptBtn" class="tathasthu-btn tathasthu-btn-primary" style="padding:5px 10px;font-size:11.5px;display:none;">🎤 Interrupt & Speak</button>
                        <button type="button" id="tathStopVoiceBtn" class="tathasthu-btn tathasthu-btn-danger" style="padding:5px 10px;font-size:11.5px;">⏹ Stop</button>
                    </div>
                </div>

                <!-- Simple Input Bar: Mic + Input + Send -->
                <form id="tathComposerForm" class="tathasthu-composer">
                    <button type="button" id="tathMicBtn" class="tathasthu-mic-btn" title="Speak to TATHASTHU (up to 60s)" aria-label="Voice input">🎤</button>
                    <input type="text" id="tathInput" class="tathasthu-input" placeholder="Boliye ya type kijiye..." autocomplete="off">
                    <button type="submit" id="tathSendBtn" class="tathasthu-send-btn" title="Send" aria-label="Send message">➤</button>
                </form>

                <!-- Single Consolidated Settings Panel -->
                <div id="tathSettingsDrawer" class="tathasthu-settings-drawer" aria-hidden="true">
                    <div class="tathasthu-settings-top">
                        <h4>⚙️ TATHASTHU Settings</h4>
                        <button type="button" id="tathCloseSettingsBtn" class="tathasthu-btn" style="padding:5px 10px;">← Back</button>
                    </div>
                    <div class="tathasthu-settings-scroll">
                        <!-- Morning Briefing & Focus Music Shortcut -->
                        <div class="tathasthu-setting-card">
                            <h5>🌅 Morning Briefing & Music</h5>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                <button type="button" id="tathLoadBriefingBtn" class="tathasthu-btn tathasthu-btn-primary">View Briefing</button>
                                <button type="button" id="tathSpeakBriefingBtn" class="tathasthu-btn" style="display:none;">🔊 Speak</button>
                                <button type="button" id="tathReplayLastBtn" class="tathasthu-btn">🔁 Replay Last</button>
                                <button type="button" id="tathOpenMusicBtn" class="tathasthu-btn">🎵 Focus Music</button>
                            </div>
                            <div id="tathBriefingBox" class="tathasthu-briefing-box"></div>
                        </div>

                        <!-- Voice Listening, Continuous Mode & Wake Word -->
                        <div class="tathasthu-setting-card">
                            <h5>🎤 Listening & Hands-Free Mode</h5>
                            <div class="tathasthu-field">
                                <label for="tathDurationSelect">Max Voice Listening Duration</label>
                                <select id="tathDurationSelect" class="tathasthu-select">
                                    <option value="15">15 seconds (Quick commands)</option>
                                    <option value="30">30 seconds (Standard)</option>
                                    <option value="60">60 seconds (Long natural speech)</option>
                                </select>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Continuous Conversation Mode</strong>
                                    <small>Auto-listen again after TATHASTHU finishes speaking</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathContinuousToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>"Hey TATHASTHU" Wake Word</strong>
                                    <small id="tathWakeHint">Hands-free activation (Chrome/Edge)</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathWakeWordToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                        </div>

                        <!-- High-Clarity TTS Speech Output -->
                        <div class="tathasthu-setting-card">
                            <h5>🔊 Voice Clarity & Speech Output</h5>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Reply After Action</strong>
                                    <small>Turn off for silent mode after completing tasks, habits, or reminders</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathReplyAfterActionToggle" checked>
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Spoken Replies</strong>
                                    <small>Warm natural voice responses</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathAutoSpeakToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Mute Audio</strong>
                                    <small>Silence all spoken playback</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathMuteToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-field" style="margin-top:8px;">
                                <label for="tathRateSlider">Voice Speed</label>
                                <div class="tathasthu-range-row">
                                    <input type="range" id="tathRateSlider" min="75" max="140" value="100">
                                    <span id="tathRateVal" class="tathasthu-range-val">1.00x</span>
                                </div>
                            </div>
                            <div class="tathasthu-field">
                                <label for="tathPitchSlider">Voice Pitch</label>
                                <div class="tathasthu-range-row">
                                    <input type="range" id="tathPitchSlider" min="80" max="125" value="102">
                                    <span id="tathPitchVal" class="tathasthu-range-val">1.02</span>
                                </div>
                            </div>
                            <div class="tathasthu-field">
                                <label for="tathVolSlider">Voice Volume</label>
                                <div class="tathasthu-range-row">
                                    <input type="range" id="tathVolSlider" min="10" max="100" value="100">
                                    <span id="tathVolVal" class="tathasthu-range-val">100%</span>
                                </div>
                            </div>
                            <button type="button" id="tathTestVoiceBtn" class="tathasthu-btn" style="margin-top:4px;">🔊 Test Voice Clarity</button>
                        </div>

                        <!-- Memory, Language & Notifications -->
                        <div class="tathasthu-setting-card">
                            <h5>🧠 Memory, Language & Alerts</h5>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Conversation Memory</strong>
                                    <small id="tathMemoryCount">Remember context & preferences</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathMemoryToggle" checked>
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Reminder Notifications</strong>
                                    <small>Browser alerts for scheduled reminders</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathNotifToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-field" style="margin-top:10px;">
                                <label for="tathLangSelect">Language Preference</label>
                                <select id="tathLangSelect" class="tathasthu-select">
                                    <option value="auto">Auto (Hindi / English / Hinglish)</option>
                                    <option value="hinglish">Hinglish (Indian English + Hindi)</option>
                                    <option value="en">English</option>
                                    <option value="hi">Hindi (हिंदी)</option>
                                </select>
                            </div>
                            <div class="tathasthu-field">
                                <label for="tathGoalsInput">Personal Goals (one per line)</label>
                                <textarea id="tathGoalsInput" class="tathasthu-textarea" rows="2" placeholder="e.g. Daily coding practice"></textarea>
                            </div>
                            <div class="tathasthu-field">
                                <label for="tathRoutineInput">Routine Preference</label>
                                <input type="text" id="tathRoutineInput" class="tathasthu-input" placeholder="e.g. Wake up 6:30 AM, morning focus">
                            </div>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">
                                <button type="button" id="tathSaveSettingsBtn" class="tathasthu-btn tathasthu-btn-primary">Save Settings</button>
                                <button type="button" id="tathClearConvBtn" class="tathasthu-btn tathasthu-btn-danger">Clear Conversation</button>
                            </div>
                            <p id="tathSettingsFeedback" style="font-size:12px;color:var(--tath-blue);margin:8px 0 0;min-height:16px;"></p>
                        </div>
                    </div>
                </div>
            </div>
        </aside>
    `;

    document.body.appendChild(root);

    const els = {
        notch: document.getElementById("tathasthuNotch"),
        notchMascot: document.getElementById("tathNotchMascot"),
        notchDot: document.getElementById("tathNotchDot"),
        notchLabel: document.getElementById("tathNotchLabel"),
        backdrop: document.getElementById("tathasthuBackdrop"),
        panel: document.getElementById("tathasthuPanel"),
        headerMascot: document.getElementById("tathHeaderMascot"),
        headerDot: document.getElementById("tathHeaderDot"),
        statusText: document.getElementById("tathStatusText"),
        thinkingDots: document.getElementById("tathThinkingDots"),
        settingsBtn: document.getElementById("tathSettingsBtn"),
        closeBtn: document.getElementById("tathCloseBtn"),
        quickLangSelect: document.getElementById("tathQuickLangSelect"),
        replyAfterActionBtn: document.getElementById("tathReplyAfterActionBtn"),
        replyAfterActionToggle: document.getElementById("tathReplyAfterActionToggle"),
        convBanner: document.getElementById("tathConvBanner"),
        stopConvBtn: document.getElementById("tathStopConvBtn"),
        authBar: document.getElementById("tathAuthBar"),
        messages: document.getElementById("tathMessages"),
        welcome: document.getElementById("tathWelcome"),
        welcomeMascot: document.getElementById("tathWelcomeMascot"),
        voiceBar: document.getElementById("tathVoiceBar"),
        voiceMascot: document.getElementById("tathVoiceMascot"),
        voiceBarText: document.getElementById("tathVoiceBarText"),
        voiceTimer: document.getElementById("tathVoiceTimer"),
        sendVoiceNowBtn: document.getElementById("tathSendVoiceNowBtn"),
        editVoiceBtn: document.getElementById("tathEditVoiceBtn"),
        interruptBtn: document.getElementById("tathInterruptBtn"),
        stopVoiceBtn: document.getElementById("tathStopVoiceBtn"),
        form: document.getElementById("tathComposerForm"),
        input: document.getElementById("tathInput"),
        micBtn: document.getElementById("tathMicBtn"),
        sendBtn: document.getElementById("tathSendBtn"),
        settingsDrawer: document.getElementById("tathSettingsDrawer"),
        closeSettingsBtn: document.getElementById("tathCloseSettingsBtn"),
        loadBriefingBtn: document.getElementById("tathLoadBriefingBtn"),
        speakBriefingBtn: document.getElementById("tathSpeakBriefingBtn"),
        replayLastBtn: document.getElementById("tathReplayLastBtn"),
        openMusicBtn: document.getElementById("tathOpenMusicBtn"),
        briefingBox: document.getElementById("tathBriefingBox"),
        durationSelect: document.getElementById("tathDurationSelect"),
        continuousToggle: document.getElementById("tathContinuousToggle"),
        autoSpeakToggle: document.getElementById("tathAutoSpeakToggle"),
        muteToggle: document.getElementById("tathMuteToggle"),
        rateSlider: document.getElementById("tathRateSlider"),
        rateVal: document.getElementById("tathRateVal"),
        pitchSlider: document.getElementById("tathPitchSlider"),
        pitchVal: document.getElementById("tathPitchVal"),
        volSlider: document.getElementById("tathVolSlider"),
        volVal: document.getElementById("tathVolVal"),
        testVoiceBtn: document.getElementById("tathTestVoiceBtn"),
        wakeWordToggle: document.getElementById("tathWakeWordToggle"),
        wakeHint: document.getElementById("tathWakeHint"),
        notifToggle: document.getElementById("tathNotifToggle"),
        memoryToggle: document.getElementById("tathMemoryToggle"),
        memoryCount: document.getElementById("tathMemoryCount"),
        langSelect: document.getElementById("tathLangSelect"),
        goalsInput: document.getElementById("tathGoalsInput"),
        routineInput: document.getElementById("tathRoutineInput"),
        saveSettingsBtn: document.getElementById("tathSaveSettingsBtn"),
        clearConvBtn: document.getElementById("tathClearConvBtn"),
        settingsFeedback: document.getElementById("tathSettingsFeedback")
    };

    // ==================== MASCOT STATE MACHINE ====================

    function setMascotState(nextState, autoResetMs = 0) {
        const valid = VALID_STATES.includes(nextState) ? nextState : "idle";
        state.aiState = valid;

        if (state.stateTimer) {
            clearTimeout(state.stateTimer);
            state.stateTimer = null;
        }

        const cls = `state-${valid}`;
        [els.notchMascot, els.headerMascot, els.voiceMascot, els.welcomeMascot].forEach((img) => {
            if (!img) return;
            VALID_STATES.forEach((s) => img.classList.remove(`state-${s}`));
            img.classList.add(cls);
        });
        [els.notchDot, els.headerDot].forEach((dot) => {
            if (!dot) return;
            VALID_STATES.forEach((s) => dot.classList.remove(`state-${s}`));
            dot.classList.add(cls);
        });

        const label = STATUS_LABELS[valid] || "Ready";
        els.statusText.textContent = label;
        els.notchLabel.textContent = label;
        els.thinkingDots.classList.toggle("visible", valid === "thinking" || valid === "working");

        if (autoResetMs > 0) {
            state.stateTimer = setTimeout(() => {
                if (!state.isListening && !state.isSpeaking && !state.isProcessing && state.aiState === valid) {
                    setMascotState("idle");
                }
            }, autoResetMs);
        }
    }

    function updateContinuousBanner() {
        els.convBanner.classList.toggle("visible", state.continuousMode);
    }

    // ==================== DRAGGABLE PEEKING NOTCH ====================

    function clampTop(px) {
        const minTop = 88;
        const maxTop = Math.max(minTop + 20, window.innerHeight - 72);
        return Math.min(maxTop, Math.max(minTop, px));
    }

    (function restorePosition() {
        const saved = Number(localStorage.getItem(POS_KEY));
        els.notch.style.top = `${clampTop(Number.isFinite(saved) && saved > 0 ? saved : Math.round(window.innerHeight * 0.48))}px`;
    })();

    window.addEventListener("resize", () => {
        const cur = parseFloat(els.notch.style.top) || window.innerHeight * 0.48;
        els.notch.style.top = `${clampTop(cur)}px`;
    });

    let dragStartY = 0;
    let notchStartTop = 0;
    let dragging = false;
    let moved = false;

    els.notch.addEventListener("pointerdown", (e) => {
        dragging = true;
        moved = false;
        dragStartY = e.clientY;
        notchStartTop = els.notch.getBoundingClientRect().top;
        els.notch.classList.add("dragging");
        els.notch.setPointerCapture(e.pointerId);
    });

    els.notch.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        const dy = e.clientY - dragStartY;
        if (Math.abs(dy) > 6) moved = true;
        els.notch.style.top = `${clampTop(notchStartTop + dy)}px`;
    });

    els.notch.addEventListener("pointerup", (e) => {
        if (!dragging) return;
        dragging = false;
        els.notch.classList.remove("dragging");
        try { els.notch.releasePointerCapture(e.pointerId); } catch {}
        const finalTop = clampTop(els.notch.getBoundingClientRect().top);
        localStorage.setItem(POS_KEY, String(Math.round(finalTop)));
        if (!moved) openPanel();
    });

    els.notch.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPanel();
        }
    });

    // ==================== PANEL & SETTINGS CONTROLS ====================

    function checkAuthBar() {
        const hasToken = Boolean(window.lifeTrackerApi.getAuthToken && window.lifeTrackerApi.getAuthToken());
        els.authBar.style.display = hasToken ? "none" : "flex";
        return hasToken;
    }

    function openPanel(openSettings = false) {
        state.isOpen = true;
        els.panel.classList.add("open");
        els.panel.setAttribute("aria-hidden", "false");
        els.backdrop.classList.add("open");
        els.notch.classList.add("panel-open");
        checkAuthBar();
        updateContinuousBanner();
        if (!state.hasMessages) setMascotState("welcome", 1200);
        toggleSettings(Boolean(openSettings));
        if (!openSettings) setTimeout(() => els.input && els.input.focus(), 200);
    }

    function closePanel(stopAudio = true) {
        state.isOpen = false;
        els.panel.classList.remove("open");
        els.panel.setAttribute("aria-hidden", "true");
        els.backdrop.classList.remove("open");
        els.notch.classList.remove("panel-open");
        toggleSettings(false);
        if (stopAudio) {
            stopConversationSession();
        }
    }

    function toggleSettings(show) {
        state.settingsOpen = show;
        els.settingsDrawer.classList.toggle("open", show);
        els.settingsDrawer.setAttribute("aria-hidden", show ? "false" : "true");
        els.settingsBtn.classList.toggle("active", show);
        if (show) loadMemorySettings();
    }

    els.settingsBtn.addEventListener("click", () => toggleSettings(!state.settingsOpen));
    els.closeSettingsBtn.addEventListener("click", () => toggleSettings(false));
    els.closeBtn.addEventListener("click", () => closePanel(true));
    els.backdrop.addEventListener("click", () => closePanel(false));

    // ==================== HIGH-CLARITY CHUNKED TTS ====================

    function showSpeakingBar() {
        els.voiceBar.classList.add("visible");
        els.voiceBarText.textContent = "Speaking...";
        els.voiceTimer.style.display = "none";
        els.sendVoiceNowBtn.style.display = "none";
        els.editVoiceBtn.style.display = "none";
        els.interruptBtn.style.display = "inline-flex";
    }

    function hideVoiceBarIfIdle() {
        if (!state.isListening && !state.isSpeaking) {
            els.voiceBar.classList.remove("visible");
        }
    }

    function speakText(text, force = false, allowContinuousFollowUp = false) {
        if (!SpeechSynthesisApi) return;
        if (state.muted && !force) return;
        if (!state.autoSpeak && !force) return;

        const normalized = normalizeTextForSpeech(text);
        const chunks = splitIntoSpeechChunks(normalized);
        if (chunks.length === 0) return;

        // Strictly stop any active microphone before speaking so TATHASTHU NEVER hears itself!
        if (state.isListening) stopListening("cancel");
        stopSpeaking(false);
        pauseWakeWord();
        duckMusic("speaking");

        const myToken = ++state.ttsToken;
        const lang = detectSpeechLang(normalized);
        const bestVoice = pickBestVoice(lang);

        state.isSpeaking = true;
        showSpeakingBar();
        setMascotState("speaking");

        let idx = 0;

        function speakNextChunk() {
            if (myToken !== state.ttsToken) return;
            if (idx >= chunks.length) {
                state.isSpeaking = false;
                hideVoiceBarIfIdle();
                setMascotState("idle");

                if (allowContinuousFollowUp && state.continuousMode && state.isOpen && SpeechRecognitionCtor) {
                    // Brief 550ms echo guard before resuming continuous listening
                    clearTimeout(state.continuousResumeTimer);
                    state.continuousResumeTimer = setTimeout(() => {
                        if (state.continuousMode && state.isOpen && !state.isSpeaking && !state.isProcessing) {
                            startListening();
                        } else {
                            restoreMusic("speaking");
                        }
                    }, 550);
                } else {
                    restoreMusic("speaking");
                    maybeStartWakeWord();
                }
                return;
            }

            const utter = new SpeechSynthesisUtterance(chunks[idx]);
            utter.lang = lang;
            if (bestVoice) utter.voice = bestVoice;
            utter.rate = state.voiceRate;
            utter.pitch = state.voicePitch;
            utter.volume = state.voiceVolume;

            utter.onend = () => {
                if (myToken !== state.ttsToken) return;
                idx++;
                if (idx < chunks.length) {
                    // Natural 220ms micro-pause between sentences/clauses
                    state.ttsPauseTimer = setTimeout(speakNextChunk, 220);
                } else {
                    speakNextChunk();
                }
            };

            utter.onerror = () => {
                if (myToken !== state.ttsToken) return;
                state.isSpeaking = false;
                hideVoiceBarIfIdle();
                setMascotState("idle");
                restoreMusic("speaking");
                maybeStartWakeWord();
            };

            try {
                SpeechSynthesisApi.speak(utter);
            } catch {
                state.isSpeaking = false;
                hideVoiceBarIfIdle();
                restoreMusic("speaking");
            }
        }

        speakNextChunk();
    }

    function stopSpeaking(reset = true) {
        state.ttsToken++;
        clearTimeout(state.ttsPauseTimer);
        clearTimeout(state.continuousResumeTimer);
        if (SpeechSynthesisApi) {
            try { SpeechSynthesisApi.cancel(); } catch {}
        }
        state.isSpeaking = false;
        hideVoiceBarIfIdle();
        if (reset) {
            restoreMusic("speaking");
            if (state.aiState === "speaking") setMascotState("idle");
            maybeStartWakeWord();
        }
    }

    // ==================== PATIENT VOICE LISTENING (15s / 30s / 60s) ====================

    function clearListenTimers() {
        clearTimeout(state.listenMaxTimer);
        clearTimeout(state.silenceTimer);
        clearInterval(state.listenCountdownInterval);
        state.listenMaxTimer = null;
        state.silenceTimer = null;
        state.listenCountdownInterval = null;
    }

    function releaseMicEnhancement() {
        if (state.micEnhancementStream) {
            state.micEnhancementStream.getTracks().forEach((t) => t.stop());
            state.micEnhancementStream = null;
        }
    }

    async function primeNoiseSuppression() {
        // Request browser echoCancellation & noiseSuppression where supported, then release cleanly
        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                    echoCancellation: true,
                    noiseSuppression: true,
                    autoGainControl: true
                }
            });
            state.micEnhancementStream = stream;
        } catch {
            // Fall back cleanly if browser holds exclusive mic access for SpeechRecognition
        }
    }

    function formatCountdown(sec) {
        const s = Math.max(0, Math.ceil(sec));
        const mm = String(Math.floor(s / 60)).padStart(2, "0");
        const ss = String(s % 60).padStart(2, "0");
        return `${mm}:${ss}`;
    }

    function updateListeningBarUI() {
        const combined = `${state.accumulatedTranscript} ${state.latestInterim}`.trim();
        els.voiceBar.classList.add("visible");
        els.voiceTimer.style.display = "inline-block";
        els.sendVoiceNowBtn.style.display = "inline-flex";
        els.editVoiceBtn.style.display = "inline-flex";
        els.interruptBtn.style.display = "none";
        els.voiceBarText.textContent = combined ? `"${combined}"` : "Listening... (natural pauses allowed)";
        if (combined) els.input.value = combined;
    }

    function resetSilenceFinalizer() {
        clearTimeout(state.silenceTimer);
        state.silenceTimer = setTimeout(() => {
            if (!state.isListening) return;
            const combined = `${state.accumulatedTranscript} ${state.latestInterim}`.trim();
            if (combined) {
                stopListening("send");
            }
        }, SILENCE_FINALIZE_MS);
    }

    function stopListening(action = "cancel") {
        state.manualStopAction = action;
        clearListenTimers();
        clearTimeout(state.continuousResumeTimer);

        const rec = state.recognition;
        state.recognition = null;
        const wasListening = state.isListening;
        state.isListening = false;
        els.micBtn.classList.remove("listening");
        releaseMicEnhancement();

        if (rec) {
            try { rec.onend = null; rec.onerror = null; rec.stop(); } catch {}
        }

        const finalCombined = `${state.accumulatedTranscript} ${state.latestInterim}`.trim() || els.input.value.trim();
        state.accumulatedTranscript = "";
        state.latestInterim = "";
        hideVoiceBarIfIdle();

        if (action === "send" && wasListening && finalCombined) {
            els.input.value = "";
            sendMessage(finalCombined, true);
            return;
        }

        if (action === "edit" && finalCombined) {
            els.input.value = finalCombined;
            els.input.focus();
            setMascotState("idle");
            restoreMusic("listening");
            return;
        }

        if (state.aiState === "listening") setMascotState("idle");
        restoreMusic("listening");
        maybeStartWakeWord();
    }

    function launchSpeechInstance() {
        if (!state.isListening || !SpeechRecognitionCtor) return;

        const rec = new SpeechRecognitionCtor();
        rec.lang = getRecognitionLang();
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;
        state.recognition = rec;

        rec.onresult = (event) => {
            if (!state.isListening) return;
            let newFinal = "";
            let newInterim = "";
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const seg = event.results[i][0].transcript;
                if (event.results[i].isFinal) newFinal += seg;
                else newInterim += seg;
            }
            if (newFinal.trim()) {
                state.accumulatedTranscript = `${state.accumulatedTranscript} ${newFinal.trim()}`.trim();
            }
            state.latestInterim = newInterim.trim();
            updateListeningBarUI();
            resetSilenceFinalizer(); // Allow 4 seconds of silence after each phrase!
        };

        rec.onerror = (event) => {
            const code = event.error || "";
            if (code === "not-allowed" || code === "service-not-allowed") {
                state.continuousMode = false;
                els.continuousToggle.checked = false;
                updateContinuousBanner();
                savePrefs();
                stopListening("cancel");
                setMascotState("error", 3000);
                addMessage("assistant", "Mic permission nahi mili. Browser settings mein mic allow karo ya neeche type karke bolo!", { isError: true });
            } else if (code === "audio-capture") {
                stopListening("cancel");
                setMascotState("error", 2800);
                addMessage("assistant", "Microphone detect nahi hua. Aap neeche type karke baat kar sakte ho.", { isError: true });
            } else if (code === "no-speech") {
                // Patiently keep listening until max duration unless user already spoke
                if (state.accumulatedTranscript.trim()) {
                    resetSilenceFinalizer();
                }
            } else if (code === "network") {
                stopListening("cancel");
                setMascotState("error", 2800);
                addMessage("assistant", "Abhi voice connection mein thodi problem hai. Please dobara try karo ya type karo.", { isError: true });
            }
        };

        rec.onend = () => {
            state.recognition = null;
            if (!state.isListening) return;

            // Graceful auto-restart on unexpected Chrome SpeechRecognition interruption while within max duration!
            const elapsedSec = (Date.now() - state.listenStartedAt) / 1000;
            if (elapsedSec < state.listenDurationSec - 1) {
                setTimeout(() => {
                    if (state.isListening) launchSpeechInstance();
                }, 150);
            } else {
                const hasText = Boolean(`${state.accumulatedTranscript} ${state.latestInterim}`.trim());
                stopListening(hasText ? "send" : "cancel");
            }
        };

        try {
            rec.start();
        } catch {
            stopListening("cancel");
            setMascotState("error", 2500);
        }
    }

    async function startListening() {
        if (!SpeechRecognitionCtor) {
            setMascotState("error", 2500);
            addMessage("assistant", "Is browser mein voice input supported nahi hai. Chrome/Edge use karein ya neeche type karke baat karein!", { isError: true });
            return;
        }

        // Barge-in: if TATHASTHU is speaking, tapping mic interrupts AI speech immediately!
        if (state.isSpeaking) {
            stopSpeaking(false);
        }

        if (state.isListening) {
            const hasText = Boolean(`${state.accumulatedTranscript} ${state.latestInterim}`.trim());
            stopListening(hasText ? "send" : "cancel");
            return;
        }

        pauseWakeWord();
        duckMusic("listening");

        state.isListening = true;
        state.manualStopAction = null;
        state.accumulatedTranscript = "";
        state.latestInterim = "";
        state.listenStartedAt = Date.now();
        els.micBtn.classList.add("listening");
        setMascotState("listening");
        els.voiceTimer.textContent = formatCountdown(state.listenDurationSec);
        updateListeningBarUI();

        await primeNoiseSuppression();
        if (!state.isListening) return;

        // Countdown & Max Listening Duration (15s / 30s / 60s)
        state.listenCountdownInterval = setInterval(() => {
            if (!state.isListening) return;
            const remaining = state.listenDurationSec - (Date.now() - state.listenStartedAt) / 1000;
            els.voiceTimer.textContent = formatCountdown(remaining);
        }, 500);

        state.listenMaxTimer = setTimeout(() => {
            if (!state.isListening) return;
            const hasText = Boolean(`${state.accumulatedTranscript} ${state.latestInterim}`.trim());
            stopListening(hasText ? "send" : "cancel");
        }, state.listenDurationSec * 1000);

        launchSpeechInstance();
    }

    function stopConversationSession() {
        state.continuousMode = false;
        els.continuousToggle.checked = false;
        updateContinuousBanner();
        savePrefs();
        stopListening("cancel");
        stopSpeaking(true);
        restoreMusic();
    }

    els.micBtn.addEventListener("click", startListening);
    els.sendVoiceNowBtn.addEventListener("click", () => stopListening("send"));
    els.editVoiceBtn.addEventListener("click", () => stopListening("edit"));
    els.interruptBtn.addEventListener("click", () => startListening());
    els.stopVoiceBtn.addEventListener("click", () => {
        if (state.isListening) stopListening("cancel");
        if (state.isSpeaking) stopSpeaking(true);
    });
    els.stopConvBtn.addEventListener("click", stopConversationSession);

    // ==================== WAKE WORD ("Hey TATHASTHU") ====================

    function pauseWakeWord() {
        if (state.wakeRecognition) {
            try { state.wakeRecognition.onend = null; state.wakeRecognition.stop(); } catch {}
            state.wakeRecognition = null;
        }
    }

    function maybeStartWakeWord() {
        if (!state.wakeWordEnabled || !SpeechRecognitionCtor || state.isListening || state.isSpeaking || state.isProcessing) return;
        if (state.wakeRecognition) return;
        try {
            const wake = new SpeechRecognitionCtor();
            wake.lang = "en-IN";
            wake.continuous = true;
            wake.interimResults = true;

            wake.onresult = (event) => {
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const phrase = event.results[i][0].transcript.trim();
                    const match = phrase.match(/\b(?:hey|hi|ok|hello)?\s*(?:tathasthu|tathastu|tathasthu\s*ai)\b(.*)$/i);
                    if (match) {
                        pauseWakeWord();
                        openPanel(false);
                        const rest = (match[1] || "").trim();
                        if (rest.length > 3 && event.results[i].isFinal) {
                            sendMessage(rest, true);
                        } else {
                            startListening();
                        }
                        break;
                    }
                }
            };

            wake.onerror = (e) => {
                if (e.error === "not-allowed" || e.error === "service-not-allowed") {
                    state.wakeWordEnabled = false;
                    els.wakeWordToggle.checked = false;
                    savePrefs();
                }
                pauseWakeWord();
            };

            wake.onend = () => {
                state.wakeRecognition = null;
                if (state.wakeWordEnabled && !state.isListening && !state.isSpeaking && !state.isProcessing) {
                    setTimeout(maybeStartWakeWord, 700);
                }
            };

            state.wakeRecognition = wake;
            wake.start();
        } catch {
            state.wakeRecognition = null;
        }
    }

    // ==================== CHAT RENDERING ====================

    function hideWelcome() {
        if (els.welcome) els.welcome.style.display = "none";
        state.hasMessages = true;
    }

    function addMessage(role, text, options = {}) {
        hideWelcome();

        const row = document.createElement("div");
        row.className = `tathasthu-msg-row ${role}${options.isError ? " error" : ""}`;

        if (role === "assistant") {
            const avWrap = document.createElement("div");
            avWrap.className = "tathasthu-msg-avatar";
            const img = document.createElement("img");
            img.src = MASCOT_SRC;
            img.alt = "TATHASTHU";
            img.className = `tathasthu-mascot-img ${options.isError ? "state-error" : options.isSuccess ? "state-success" : "state-idle"}`;
            avWrap.appendChild(img);
            row.appendChild(avWrap);
        }

        const col = document.createElement("div");
        col.className = "tathasthu-msg-col";

        const bubble = document.createElement("div");
        bubble.className = "tathasthu-bubble";
        bubble.textContent = text;
        col.appendChild(bubble);

        if (Array.isArray(options.executedTools) && options.executedTools.length > 0) {
            const tags = document.createElement("div");
            tags.className = "tathasthu-action-tags";
            options.executedTools.filter((t) => t.ok && !t.requiresConfirmation).forEach((t) => {
                const tag = document.createElement("span");
                tag.className = "tathasthu-action-tag";
                tag.textContent = `✓ ${t.name}`;
                tags.appendChild(tag);
            });
            if (tags.children.length > 0) col.appendChild(tags);
        }

        if (Array.isArray(options.pendingConfirmations) && options.pendingConfirmations.length > 0) {
            options.pendingConfirmations.forEach((conf) => {
                col.appendChild(buildApprovalCard(conf));
            });
        }

        if (options.retryPayload) {
            const retryBtn = document.createElement("button");
            retryBtn.type = "button";
            retryBtn.className = "tathasthu-retry-btn";
            retryBtn.textContent = "↻ Retry";
            retryBtn.addEventListener("click", () => {
                row.remove();
                sendMessage(options.retryPayload.message, options.retryPayload.fromVoice, true);
            });
            col.appendChild(retryBtn);
        }

        const meta = document.createElement("div");
        meta.className = "tathasthu-msg-meta";
        const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        meta.innerHTML = `<span>${timeStr}</span>`;
        if (role === "assistant" && SpeechSynthesisApi && !options.isError) {
            const speakBtn = document.createElement("button");
            speakBtn.type = "button";
            speakBtn.className = "tathasthu-inline-action";
            speakBtn.textContent = "🔊 Listen";
            speakBtn.addEventListener("click", () => speakText(text, true, false));
            meta.appendChild(speakBtn);
        }
        col.appendChild(meta);

        row.appendChild(col);
        els.messages.appendChild(row);
        els.messages.scrollTop = els.messages.scrollHeight;
        return row;
    }

    function buildApprovalCard(conf) {
        const isPlan = conf.kind === "plan_approval";
        const card = document.createElement("div");
        card.className = `tathasthu-confirm-card${isPlan ? " plan-card" : ""}`;
        card.innerHTML = `
            <div class="tathasthu-confirm-summary">${escapeHtml(conf.summary || "Confirm this action?")}</div>
            <div class="tathasthu-confirm-btns">
                <button type="button" class="tathasthu-btn ${isPlan ? "tathasthu-btn-primary" : "tathasthu-btn-danger"}" data-act="yes">${isPlan ? "✓ Approve Plan" : "Confirm"}</button>
                <button type="button" class="tathasthu-btn" data-act="no">Cancel</button>
            </div>
        `;

        const yesBtn = card.querySelector('[data-act="yes"]');
        const noBtn = card.querySelector('[data-act="no"]');

        yesBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            noBtn.disabled = true;
            setMascotState("working");
            try {
                const res = await window.lifeTrackerApi.tathasthuConfirmAction(conf.confirmationId);
                card.innerHTML = `<div class="tathasthu-confirm-summary">✅ ${escapeHtml(res.message || "Done!")}</div>`;
                await applyClientActions(res.clientActions || []);
                setMascotState("success", 2400);
                if (res.message) speakText(res.message, false, false);
            } catch {
                card.innerHTML = `<div class="tathasthu-confirm-summary">Abhi connection mein thodi problem hai. Please dobara try karo.</div>`;
                setMascotState("error", 2800);
            }
        });

        noBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            noBtn.disabled = true;
            try { await window.lifeTrackerApi.tathasthuCancelAction(conf.confirmationId); } catch {}
            card.innerHTML = `<div class="tathasthu-confirm-summary">Cancelled — koi change nahi hua.</div>`;
            setMascotState("idle");
        });

        return card;
    }

    function showTyping() {
        removeTyping();
        hideWelcome();
        const row = document.createElement("div");
        row.id = "tathTypingRow";
        row.className = "tathasthu-msg-row assistant";
        row.innerHTML = `
            <div class="tathasthu-msg-avatar">
                <img class="tathasthu-mascot-img state-thinking" src="${MASCOT_SRC}" alt="">
            </div>
            <div class="tathasthu-typing-bubble"><span></span><span></span><span></span></div>
        `;
        els.messages.appendChild(row);
        els.messages.scrollTop = els.messages.scrollHeight;
    }

    function removeTyping() {
        const el = document.getElementById("tathTypingRow");
        if (el) el.remove();
    }

    // ==================== CLIENT ACTIONS SYNC ====================

    async function applyClientActions(actions) {
        if (!Array.isArray(actions) || actions.length === 0) return;
        const sync = window.lifeTrackerSync || {};

        for (const action of actions) {
            try {
                if (action.type === "REFRESH_TASKS" && typeof sync.refreshTasks === "function") {
                    await sync.refreshTasks();
                } else if (action.type === "REFRESH_HABITS" && typeof sync.refreshHabits === "function") {
                    await sync.refreshHabits();
                } else if (action.type === "REFRESH_REMINDERS" && typeof sync.refreshReminders === "function") {
                    await sync.refreshReminders();
                } else if (action.type === "REFRESH_PROFILE" && typeof sync.refreshProfile === "function") {
                    await sync.refreshProfile();
                } else if (action.type === "CHANGE_THEME" && action.theme) {
                    if (typeof sync.applyThemeByName === "function") {
                        sync.applyThemeByName(action.theme);
                    } else {
                        currentUser.theme = action.theme;
                        localStorage.setItem("currentUser", JSON.stringify(currentUser));
                        document.body.className = document.body.className
                            .split(" ")
                            .filter((c) => !c.startsWith("theme-"))
                            .join(" ");
                        document.body.classList.add(`theme-${action.theme}`);
                    }
                } else if (action.type === "NAVIGATE" && action.path) {
                    const href = resolvePageHref(action.path);
                    const [pagePart, hash] = href.split("#");
                    const curFile = window.location.pathname.split("/").pop() || "dashboard.html";
                    const targetFile = pagePart.split("/").pop();
                    if (hash && curFile === targetFile) {
                        const targetEl = document.getElementById(hash);
                        if (targetEl) targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
                    } else {
                        setTimeout(() => { window.location.href = href; }, 550);
                    }
                } else if (action.type === "REFRESH_MEMORY" && state.settingsOpen) {
                    loadMemorySettings();
                }
            } catch {}
        }
    }

    // ==================== SEND MESSAGE ====================

    async function sendMessage(text, fromVoice = false, isRetry = false) {
        const message = String(text || "").trim();
        if (!message) return;

        if (!checkAuthBar()) {
            addMessage("assistant", "Please ek baar dobara Sign In karein taaki TATHASTHU aapke account se securely connect ho sake.", { isError: true });
            setMascotState("error", 3000);
            restoreMusic();
            return;
        }

        if (!isRetry) addMessage("user", message);
        showTyping();
        state.isProcessing = true;
        els.sendBtn.disabled = true;
        setMascotState("thinking");
        if (fromVoice) duckMusic("thinking");

        try {
            const response = await window.lifeTrackerApi.tathasthuChat({
                message,
                currentPage: window.location.pathname,
                inputMode: fromVoice ? "voice" : "text",
                preferredLanguage: state.language
            });

            removeTyping();
            state.isProcessing = false;
            els.sendBtn.disabled = false;

            const hasTools = Array.isArray(response.executedTools) && response.executedTools.length > 0;
            if (hasTools) {
                setMascotState("working");
                await applyClientActions(response.clientActions || []);
            }

            const replyText = response.reply || "Done!";
            const hasPendingConfirm = Array.isArray(response.pendingConfirmations) && response.pendingConfirmations.length > 0;
            const actionTools = (response.executedTools || []).filter((t) =>
                t.ok && !t.requiresConfirmation && [
                    "createTask", "updateTask", "completeTask", "deleteTask", "clearAllCompletedTasks",
                    "createHabit", "updateHabit", "completeHabit", "deleteHabit",
                    "createReminder", "deleteReminder",
                    "createGoal", "updateGoalProgress", "deleteGoal",
                    "changeTheme", "navigateToPage", "updateAssistantMemory"
                ].includes(t.name)
            );
            const silentActionDone = !state.replyAfterAction && actionTools.length > 0 && !hasPendingConfirm;

            if (silentActionDone) {
                // Silent Action Mode: action executed cleanly — show compact status pill only, no chat/voice reply!
                hideWelcome();
                const pill = document.createElement("div");
                pill.className = "tathasthu-silent-pill";
                pill.textContent = `✓ Done (${actionTools.map((t) => t.name).join(", ")})`;
                els.messages.appendChild(pill);
                els.messages.scrollTop = els.messages.scrollHeight;

                setMascotState("success", 2000);
                restoreMusic("listening");
                restoreMusic("thinking");
                if (state.continuousMode && fromVoice && state.isOpen) {
                    setTimeout(() => {
                        if (state.continuousMode && state.isOpen && !state.isSpeaking && !state.isProcessing) {
                            startListening();
                        }
                    }, 550);
                }
                return;
            }

            state.lastAssistantReply = replyText;

            const hasSuccessTools = hasTools && response.executedTools.some((t) => t.ok && !t.requiresConfirmation);
            addMessage("assistant", replyText, {
                executedTools: response.executedTools || [],
                pendingConfirmations: response.pendingConfirmations || [],
                isSuccess: hasSuccessTools
            });

            const shouldSpeak = Boolean(replyText && !state.muted && (state.autoSpeak || fromVoice || state.continuousMode));
            if (shouldSpeak) {
                restoreMusic("listening");
                restoreMusic("thinking");
                speakText(replyText, (fromVoice || state.continuousMode) && !state.muted, fromVoice || state.continuousMode);
            } else {
                setMascotState(hasSuccessTools ? "success" : "idle", hasSuccessTools ? 2200 : 0);
                restoreMusic("listening");
                restoreMusic("thinking");
                if (state.continuousMode && fromVoice && state.isOpen) {
                    setTimeout(() => {
                        if (state.continuousMode && state.isOpen && !state.isSpeaking && !state.isProcessing) {
                            startListening();
                        }
                    }, 550);
                }
            }
        } catch (err) {
            removeTyping();
            state.isProcessing = false;
            els.sendBtn.disabled = false;
            restoreMusic("listening");
            restoreMusic("thinking");

            const friendly = (err && err.status === 401)
                ? "Aapka session expire ho gaya hai. Please dobara Sign In karein."
                : "Abhi connection mein thodi problem hai. Please dobara try karo.";

            addMessage("assistant", friendly, {
                isError: true,
                retryPayload: err && err.status === 401 ? null : { message, fromVoice }
            });
            setMascotState("error", 3200);
        }
    }

    els.form.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = els.input.value.trim();
        if (!text) return;
        els.input.value = "";
        sendMessage(text, false);
    });

    root.querySelectorAll(".tathasthu-quick-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const prompt = btn.dataset.quick;
            if (prompt) sendMessage(prompt, false);
        });
    });

    // ==================== SETTINGS & VOICE CONTROLS ====================

    function syncReplyAfterActionUI() {
        els.replyAfterActionToggle.checked = state.replyAfterAction;
        els.replyAfterActionBtn.textContent = state.replyAfterAction ? "💬 Reply: ON" : "🤫 Reply: OFF";
        els.replyAfterActionBtn.classList.toggle("on", state.replyAfterAction);
        els.replyAfterActionBtn.classList.toggle("off", !state.replyAfterAction);
    }

    function syncLanguageUI(langVal, saveToBackend = false) {
        const valid = ["auto", "en", "hi", "hinglish"].includes(langVal) ? langVal : "auto";
        state.language = valid;
        els.quickLangSelect.value = valid;
        els.langSelect.value = valid;
        savePrefs();
        if (saveToBackend && window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            window.lifeTrackerApi.tathasthuUpdateMemory({ preferredLanguage: valid }).catch(() => {});
        }
    }

    syncReplyAfterActionUI();
    syncLanguageUI(state.language, false);

    els.replyAfterActionBtn.addEventListener("click", () => {
        state.replyAfterAction = !state.replyAfterAction;
        syncReplyAfterActionUI();
        savePrefs();
        if (window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            window.lifeTrackerApi.tathasthuUpdateMemory({ assistantSettings: { replyAfterAction: state.replyAfterAction } }).catch(() => {});
        }
    });

    els.replyAfterActionToggle.addEventListener("change", () => {
        state.replyAfterAction = els.replyAfterActionToggle.checked;
        syncReplyAfterActionUI();
        savePrefs();
        if (window.lifeTrackerApi && window.lifeTrackerApi.getAuthToken()) {
            window.lifeTrackerApi.tathasthuUpdateMemory({ assistantSettings: { replyAfterAction: state.replyAfterAction } }).catch(() => {});
        }
    });

    els.quickLangSelect.addEventListener("change", () => {
        syncLanguageUI(els.quickLangSelect.value, true);
    });

    els.langSelect.addEventListener("change", () => {
        syncLanguageUI(els.langSelect.value, true);
    });

    els.durationSelect.value = String(state.listenDurationSec);
    els.continuousToggle.checked = state.continuousMode;
    els.autoSpeakToggle.checked = state.autoSpeak;
    els.muteToggle.checked = state.muted;
    els.wakeWordToggle.checked = state.wakeWordEnabled;
    els.notifToggle.checked = state.notificationsEnabled;
    els.rateSlider.value = String(Math.round(state.voiceRate * 100));
    els.rateVal.textContent = `${state.voiceRate.toFixed(2)}x`;
    els.pitchSlider.value = String(Math.round(state.voicePitch * 100));
    els.pitchVal.textContent = state.voicePitch.toFixed(2);
    els.volSlider.value = String(Math.round(state.voiceVolume * 100));
    els.volVal.textContent = `${Math.round(state.voiceVolume * 100)}%`;

    if (!SpeechRecognitionCtor) {
        els.wakeWordToggle.disabled = true;
        els.continuousToggle.disabled = true;
        els.wakeHint.textContent = "Not supported in this browser";
    }

    els.durationSelect.addEventListener("change", () => {
        state.listenDurationSec = VALID_DURATIONS.includes(Number(els.durationSelect.value))
            ? Number(els.durationSelect.value)
            : 60;
        savePrefs();
    });

    els.continuousToggle.addEventListener("change", () => {
        state.continuousMode = els.continuousToggle.checked;
        updateContinuousBanner();
        savePrefs();
    });

    els.autoSpeakToggle.addEventListener("change", () => {
        state.autoSpeak = els.autoSpeakToggle.checked;
        savePrefs();
    });

    els.muteToggle.addEventListener("change", () => {
        state.muted = els.muteToggle.checked;
        if (state.muted) stopSpeaking();
        savePrefs();
    });

    els.rateSlider.addEventListener("input", () => {
        state.voiceRate = Number(els.rateSlider.value) / 100;
        els.rateVal.textContent = `${state.voiceRate.toFixed(2)}x`;
        savePrefs();
    });

    els.pitchSlider.addEventListener("input", () => {
        state.voicePitch = Number(els.pitchSlider.value) / 100;
        els.pitchVal.textContent = state.voicePitch.toFixed(2);
        savePrefs();
    });

    els.volSlider.addEventListener("input", () => {
        state.voiceVolume = Number(els.volSlider.value) / 100;
        els.volVal.textContent = `${Math.round(state.voiceVolume * 100)}%`;
        savePrefs();
    });

    els.testVoiceBtn.addEventListener("click", () => {
        speakText(`Namaste ${firstName}! Main TATHASTHU hoon. You Speak, It Acts.`, true, false);
    });

    els.replayLastBtn.addEventListener("click", () => {
        if (state.lastAssistantReply) {
            speakText(state.lastAssistantReply, true, false);
        } else {
            speakText(`Hey ${firstName}! Aaj kya karna hai?`, true, false);
        }
    });

    els.openMusicBtn.addEventListener("click", () => {
        if (window.lifeTrackerMusic) {
            toggleSettings(false);
            window.lifeTrackerMusic.openPanel(true);
        }
    });

    els.wakeWordToggle.addEventListener("change", () => {
        state.wakeWordEnabled = els.wakeWordToggle.checked;
        savePrefs();
        if (state.wakeWordEnabled) maybeStartWakeWord();
        else pauseWakeWord();
    });

    els.notifToggle.addEventListener("change", () => {
        state.notificationsEnabled = els.notifToggle.checked;
        savePrefs();
        if (state.notificationsEnabled && window.Notification && Notification.permission === "default") {
            Notification.requestPermission().catch(() => {});
        }
    });

    async function loadMemorySettings() {
        if (!checkAuthBar()) return;
        try {
            const data = await window.lifeTrackerApi.tathasthuGetMemory();
            const m = data.memory;
            els.memoryToggle.checked = m.memoryEnabled !== false;
            syncLanguageUI(m.preferredLanguage || state.language || "auto", false);
            if (m.assistantSettings && m.assistantSettings.replyAfterAction !== undefined) {
                state.replyAfterAction = Boolean(m.assistantSettings.replyAfterAction);
                syncReplyAfterActionUI();
            }
            els.goalsInput.value = Array.isArray(m.personalGoals) ? m.personalGoals.join("\n") : (m.personalGoals || "");
            const rp = m.routinePreferences;
            els.routineInput.value = (rp && typeof rp === "object")
                ? [rp.wakeTime, rp.focusStyle].filter(Boolean).join(" - ")
                : String(rp || "");
            els.memoryCount.textContent = `${m.conversationCount || 0} saved turns • ${m.memoryEnabled ? "Active" : "Off"}`;
        } catch {}
    }

    els.saveSettingsBtn.addEventListener("click", async () => {
        els.settingsFeedback.textContent = "Saving...";
        try {
            const goals = els.goalsInput.value.split("\n").map((s) => s.trim()).filter(Boolean);
            const payload = {
                memoryEnabled: els.memoryToggle.checked,
                preferredLanguage: els.langSelect.value,
                personalGoals: goals,
                routinePreferences: { wakeTime: "", focusStyle: els.routineInput.value.trim() },
                assistantSettings: {
                    voiceEnabled: !state.muted,
                    autoSpeak: state.autoSpeak,
                    replyAfterAction: state.replyAfterAction,
                    wakeWordEnabled: state.wakeWordEnabled,
                    notificationsEnabled: state.notificationsEnabled
                }
            };
            const res = await window.lifeTrackerApi.tathasthuUpdateMemory(payload);
            state.language = payload.preferredLanguage;
            savePrefs();
            els.memoryCount.textContent = `${res.memory.conversationCount || 0} saved turns • ${res.memory.memoryEnabled ? "Active" : "Off"}`;
            els.settingsFeedback.textContent = "Settings saved!";
            setMascotState("success", 1800);
        } catch {
            els.settingsFeedback.textContent = "Abhi connection mein thodi problem hai. Please dobara try karo.";
        }
    });

    els.clearConvBtn.addEventListener("click", async () => {
        if (!confirm("Clear TATHASTHU conversation history and memory?")) return;
        try {
            await window.lifeTrackerApi.tathasthuClearMemory();
            Array.from(els.messages.children).forEach((child) => {
                if (child.id !== "tathWelcome") child.remove();
            });
            if (els.welcome) els.welcome.style.display = "flex";
            state.hasMessages = false;
            state.lastAssistantReply = "";
            els.settingsFeedback.textContent = "Conversation cleared!";
            await loadMemorySettings();
        } catch {
            els.settingsFeedback.textContent = "Abhi connection mein thodi problem hai. Please dobara try karo.";
        }
    });

    els.loadBriefingBtn.addEventListener("click", async () => {
        els.briefingBox.textContent = "Loading your morning briefing...";
        try {
            const data = await window.lifeTrackerApi.tathasthuBriefing(false);
            const b = data.briefing;
            state.lastBriefing = b;
            els.speakBriefingBtn.style.display = "inline-flex";
            els.briefingBox.innerHTML = `
                <p style="margin:6px 0;"><strong>${escapeHtml(b.greeting)}</strong></p>
                <p style="margin:6px 0;">${escapeHtml(b.summary)}</p>
                <p style="margin:6px 0;font-size:12px;color:var(--tath-muted);">
                    🔥 Streak: ${b.streak}d • ⚡ ${b.xp} XP • 🪙 ${b.coins} Coins • ✅ ${b.todaysTasks.length} Tasks • 📌 ${b.pendingHabits.length} Pending Habits • 🔔 ${b.upcomingReminders.length} Reminders
                </p>
            `;
        } catch {
            els.briefingBox.textContent = "Abhi connection mein thodi problem hai. Please dobara try karo.";
        }
    });

    els.speakBriefingBtn.addEventListener("click", () => {
        if (state.lastBriefing) {
            speakText(`${state.lastBriefing.greeting}. ${state.lastBriefing.summary}`, true, false);
        }
    });

    // ==================== INITIALIZE ====================

    updateContinuousBanner();
    if (state.wakeWordEnabled) maybeStartWakeWord();

    window.tathasthuAssistant = {
        open: openPanel,
        close: closePanel,
        setState: setMascotState,
        sendMessage,
        speak: speakText,
        stopSpeaking,
        startListening,
        stopListening,
        stopConversation: stopConversationSession,
        normalizeTextForSpeech
    };
})();
