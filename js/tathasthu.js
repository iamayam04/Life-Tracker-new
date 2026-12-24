/* =========================================================
   TATHASTHU AI — Intelligent Voice & Chat Companion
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
        wakeWordEnabled: Boolean(prefs.wakeWordEnabled),
        notificationsEnabled: prefs.notificationsEnabled !== false,
        language: prefs.language || "auto",
        isListening: false,
        isSpeaking: false,
        recognition: null,
        wakeRecognition: null,
        stateTimer: null,
        hasMessages: false,
        lastBriefing: null
    };

    function savePrefs() {
        localStorage.setItem(PREF_KEY, JSON.stringify({
            muted: state.muted,
            autoSpeak: state.autoSpeak,
            wakeWordEnabled: state.wakeWordEnabled,
            notificationsEnabled: state.notificationsEnabled,
            language: state.language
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

    function stripMarkdown(text) {
        return String(text || "")
            .replace(/```[\s\S]*?```/g, " ")
            .replace(/[*_`#~>]/g, "")
            .replace(/\[(.*?)\]\(.*?\)/g, "$1")
            .replace(/\s+/g, " ")
            .trim();
    }

    function resolvePageHref(targetPath) {
        const clean = String(targetPath || "dashboard.html").replace(/^\/+/, "");
        return `${ROUTE_PREFIX}${clean}`;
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

                <!-- Compact Voice Status Strip (Only visible while Listening / Speaking) -->
                <div id="tathVoiceBar" class="tathasthu-voice-bar">
                    <div class="tathasthu-voice-bar-left">
                        <img id="tathVoiceMascot" class="tathasthu-mascot-img state-idle" src="${MASCOT_SRC}" alt="" style="width:28px;height:28px;">
                        <span id="tathVoiceBarText" class="tathasthu-voice-bar-text">Listening...</span>
                    </div>
                    <button type="button" id="tathStopVoiceBtn" class="tathasthu-btn tathasthu-btn-danger" style="padding:5px 10px;font-size:11.5px;">⏹ Stop</button>
                </div>

                <!-- Simple Input Bar: Mic + Input + Send -->
                <form id="tathComposerForm" class="tathasthu-composer">
                    <button type="button" id="tathMicBtn" class="tathasthu-mic-btn" title="Speak to TATHASTHU" aria-label="Voice input">🎤</button>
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
                        <!-- Morning Briefing -->
                        <div class="tathasthu-setting-card">
                            <h5>🌅 Morning Briefing</h5>
                            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                                <button type="button" id="tathLoadBriefingBtn" class="tathasthu-btn tathasthu-btn-primary">View Today's Briefing</button>
                                <button type="button" id="tathSpeakBriefingBtn" class="tathasthu-btn" style="display:none;">🔊 Speak</button>
                            </div>
                            <div id="tathBriefingBox" class="tathasthu-briefing-box"></div>
                        </div>

                        <!-- Voice & Wake Word Preferences -->
                        <div class="tathasthu-setting-card">
                            <h5>🎤 Voice & Wake Word</h5>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Spoken Replies</strong>
                                    <small>Speak TATHASTHU answers aloud</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathAutoSpeakToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>Mute Audio</strong>
                                    <small>Silence all voice playback</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathMuteToggle">
                                    <span class="tathasthu-slider"></span>
                                </label>
                            </div>
                            <div class="tathasthu-toggle-row">
                                <div>
                                    <strong>"Hey TATHASTHU" Wake Word</strong>
                                    <small id="tathWakeHint">Hands-free activation (when supported)</small>
                                </div>
                                <label class="tathasthu-switch">
                                    <input type="checkbox" id="tathWakeWordToggle">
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
                        </div>

                        <!-- Conversation Memory & Language -->
                        <div class="tathasthu-setting-card">
                            <h5>🧠 Memory & Language</h5>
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
                            <div class="tathasthu-field" style="margin-top:10px;">
                                <label for="tathLangSelect">Language Preference</label>
                                <select id="tathLangSelect" class="tathasthu-select">
                                    <option value="auto">Auto (Hindi / English / Hinglish)</option>
                                    <option value="hinglish">Hinglish</option>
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
        authBar: document.getElementById("tathAuthBar"),
        messages: document.getElementById("tathMessages"),
        welcome: document.getElementById("tathWelcome"),
        welcomeMascot: document.getElementById("tathWelcomeMascot"),
        voiceBar: document.getElementById("tathVoiceBar"),
        voiceMascot: document.getElementById("tathVoiceMascot"),
        voiceBarText: document.getElementById("tathVoiceBarText"),
        stopVoiceBtn: document.getElementById("tathStopVoiceBtn"),
        form: document.getElementById("tathComposerForm"),
        input: document.getElementById("tathInput"),
        micBtn: document.getElementById("tathMicBtn"),
        sendBtn: document.getElementById("tathSendBtn"),
        settingsDrawer: document.getElementById("tathSettingsDrawer"),
        closeSettingsBtn: document.getElementById("tathCloseSettingsBtn"),
        loadBriefingBtn: document.getElementById("tathLoadBriefingBtn"),
        speakBriefingBtn: document.getElementById("tathSpeakBriefingBtn"),
        briefingBox: document.getElementById("tathBriefingBox"),
        autoSpeakToggle: document.getElementById("tathAutoSpeakToggle"),
        muteToggle: document.getElementById("tathMuteToggle"),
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
                if (!state.isListening && !state.isSpeaking && state.aiState === valid) {
                    setMascotState("idle");
                }
            }, autoResetMs);
        }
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
        if (!state.hasMessages) {
            setMascotState("welcome", 1200);
        }
        toggleSettings(Boolean(openSettings));
        if (!openSettings) {
            setTimeout(() => els.input && els.input.focus(), 200);
        }
    }

    function closePanel(stopAudio = true) {
        state.isOpen = false;
        els.panel.classList.remove("open");
        els.panel.setAttribute("aria-hidden", "true");
        els.backdrop.classList.remove("open");
        els.notch.classList.remove("panel-open");
        toggleSettings(false);
        if (stopAudio) {
            stopListening();
            stopSpeaking();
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

    // ==================== SPOKEN RESPONSES (TTS) ====================

    function detectLang(text) {
        if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
        if (state.language === "hi") return "hi-IN";
        return "en-IN";
    }

    function speakText(text, force = false) {
        if (!SpeechSynthesisApi) return;
        if (state.muted && !force) return;
        if (!state.autoSpeak && !force) return;

        const clean = stripMarkdown(text);
        if (!clean) return;

        stopSpeaking(false);
        pauseWakeWord();

        const utter = new SpeechSynthesisUtterance(clean);
        const lang = detectLang(clean);
        utter.lang = lang;
        utter.rate = 1.02;

        const voices = SpeechSynthesisApi.getVoices();
        const match = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase())
            || voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)))
            || voices[0];
        if (match) utter.voice = match;

        utter.onstart = () => {
            state.isSpeaking = true;
            els.voiceBar.classList.add("visible");
            els.voiceBarText.textContent = "Speaking...";
            setMascotState("speaking");
        };
        utter.onend = () => {
            state.isSpeaking = false;
            if (!state.isListening) els.voiceBar.classList.remove("visible");
            setMascotState("idle");
            maybeStartWakeWord();
        };
        utter.onerror = () => {
            state.isSpeaking = false;
            if (!state.isListening) els.voiceBar.classList.remove("visible");
            setMascotState("idle");
            maybeStartWakeWord();
        };

        try {
            SpeechSynthesisApi.speak(utter);
        } catch {}
    }

    function stopSpeaking(reset = true) {
        if (SpeechSynthesisApi) {
            try { SpeechSynthesisApi.cancel(); } catch {}
        }
        state.isSpeaking = false;
        if (!state.isListening) els.voiceBar.classList.remove("visible");
        if (reset && state.aiState === "speaking") {
            setMascotState("idle");
            maybeStartWakeWord();
        }
    }

    // ==================== VOICE RECOGNITION (STT) ====================

    function stopListening() {
        if (state.recognition) {
            try { state.recognition.stop(); } catch {}
            state.recognition = null;
        }
        state.isListening = false;
        els.micBtn.classList.remove("listening");
        if (!state.isSpeaking) els.voiceBar.classList.remove("visible");
        if (state.aiState === "listening") setMascotState("idle");
        maybeStartWakeWord();
    }

    function startListening() {
        if (!SpeechRecognitionCtor) {
            setMascotState("error", 2500);
            addMessage("assistant", "Is browser mein voice input supported nahi hai. Aap neeche type karke baat kar sakte ho!", { isError: true });
            return;
        }
        if (state.isListening) {
            stopListening();
            return;
        }

        stopSpeaking(false);
        pauseWakeWord();

        const rec = new SpeechRecognitionCtor();
        rec.lang = state.language === "hi" ? "hi-IN" : "en-IN";
        rec.interimResults = true;
        rec.continuous = false;

        let finalText = "";
        state.recognition = rec;
        state.isListening = true;
        els.micBtn.classList.add("listening");
        els.voiceBar.classList.add("visible");
        els.voiceBarText.textContent = "Listening...";
        setMascotState("listening");

        rec.onresult = (event) => {
            let interim = "";
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const t = event.results[i][0].transcript;
                if (event.results[i].isFinal) finalText += t;
                else interim += t;
            }
            const preview = (finalText || interim).trim();
            if (preview) {
                els.input.value = preview;
                els.voiceBarText.textContent = `"${preview}"`;
            }
        };

        rec.onerror = (event) => {
            const code = event.error || "";
            stopListening();
            if (code === "not-allowed" || code === "service-not-allowed") {
                setMascotState("error", 3000);
                addMessage("assistant", "Mic permission nahi mili. Browser settings mein mic allow karo ya neeche type karke bolo!", { isError: true });
            } else if (code !== "no-speech") {
                setMascotState("error", 2500);
                addMessage("assistant", "Aawaz clear nahi aayi. Dobara mic tap karo ya type kar do.", { isError: true });
            }
        };

        rec.onend = () => {
            const spoken = finalText.trim() || els.input.value.trim();
            const wasListening = state.isListening;
            state.recognition = null;
            state.isListening = false;
            els.micBtn.classList.remove("listening");
            if (!state.isSpeaking) els.voiceBar.classList.remove("visible");

            if (wasListening && spoken) {
                els.input.value = "";
                sendMessage(spoken, true);
            } else if (state.aiState === "listening") {
                setMascotState("idle");
                maybeStartWakeWord();
            }
        };

        try {
            rec.start();
        } catch {
            stopListening();
            setMascotState("error", 2500);
        }
    }

    els.micBtn.addEventListener("click", startListening);
    els.stopVoiceBtn.addEventListener("click", () => {
        stopListening();
        stopSpeaking(true);
    });

    // ==================== WAKE WORD ("Hey TATHASTHU") ====================

    function pauseWakeWord() {
        if (state.wakeRecognition) {
            try { state.wakeRecognition.onend = null; state.wakeRecognition.stop(); } catch {}
            state.wakeRecognition = null;
        }
    }

    function maybeStartWakeWord() {
        if (!state.wakeWordEnabled || !SpeechRecognitionCtor || state.isListening || state.isSpeaking) return;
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
                        if (rest.length > 2 && event.results[i].isFinal) {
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
                if (state.wakeWordEnabled && !state.isListening && !state.isSpeaking) {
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
            speakBtn.addEventListener("click", () => speakText(text, true));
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
                if (res.message) speakText(res.message);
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
            return;
        }

        if (!isRetry) addMessage("user", message);
        showTyping();
        els.sendBtn.disabled = true;
        setMascotState("thinking");

        try {
            const response = await window.lifeTrackerApi.tathasthuChat({
                message,
                currentPage: window.location.pathname,
                inputMode: fromVoice ? "voice" : "text"
            });

            removeTyping();
            els.sendBtn.disabled = false;

            const hasTools = Array.isArray(response.executedTools) && response.executedTools.length > 0;
            if (hasTools) {
                setMascotState("working");
                await applyClientActions(response.clientActions || []);
            }

            const hasSuccessTools = hasTools && response.executedTools.some((t) => t.ok && !t.requiresConfirmation);
            addMessage("assistant", response.reply || "Done!", {
                executedTools: response.executedTools || [],
                pendingConfirmations: response.pendingConfirmations || [],
                isSuccess: hasSuccessTools
            });

            if (hasSuccessTools) {
                setMascotState("success", 2200);
            } else {
                setMascotState("idle");
            }

            if (response.reply && !state.muted && (state.autoSpeak || fromVoice)) {
                speakText(response.reply, fromVoice && !state.muted);
            }
        } catch (err) {
            removeTyping();
            els.sendBtn.disabled = false;

            // NEVER display raw JSON, HTTP codes, or stack traces to users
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

    // 4 Quick Action Buttons on Welcome Screen
    root.querySelectorAll(".tathasthu-quick-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
            const prompt = btn.dataset.quick;
            if (prompt) sendMessage(prompt, false);
        });
    });

    // ==================== SETTINGS & MORNING BRIEFING ====================

    els.autoSpeakToggle.checked = state.autoSpeak;
    els.muteToggle.checked = state.muted;
    els.wakeWordToggle.checked = state.wakeWordEnabled;
    els.notifToggle.checked = state.notificationsEnabled;
    if (!SpeechRecognitionCtor) {
        els.wakeWordToggle.disabled = true;
        els.wakeHint.textContent = "Not supported in this browser";
    }

    els.autoSpeakToggle.addEventListener("change", () => {
        state.autoSpeak = els.autoSpeakToggle.checked;
        savePrefs();
    });

    els.muteToggle.addEventListener("change", () => {
        state.muted = els.muteToggle.checked;
        if (state.muted) stopSpeaking();
        savePrefs();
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
            els.langSelect.value = m.preferredLanguage || "auto";
            state.language = els.langSelect.value;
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
            // Reset chat messages back to Welcome screen
            Array.from(els.messages.children).forEach((child) => {
                if (child.id !== "tathWelcome") child.remove();
            });
            if (els.welcome) els.welcome.style.display = "flex";
            state.hasMessages = false;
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
            speakText(`${state.lastBriefing.greeting}. ${state.lastBriefing.summary}`, true);
        }
    });

    // ==================== INITIALIZE ====================

    if (state.wakeWordEnabled) {
        maybeStartWakeWord();
    }

    window.tathasthuAssistant = {
        open: openPanel,
        close: closePanel,
        setState: setMascotState,
        sendMessage,
        speak: speakText,
        stopSpeaking
    };
})();
