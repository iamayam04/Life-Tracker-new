/* =========================================================
   TASHASTU – Intelligent Voice & Chat AI Assistant Frontend
   Mounts across all authenticated LifeTracker pages.
   ========================================================= */
(function () {
    "use strict";

    // Mount ONLY on authenticated pages where a user session exists
    let currentUser = null;
    try {
        currentUser = JSON.parse(localStorage.getItem("currentUser"));
    } catch {
        currentUser = null;
    }

    if (!currentUser || !currentUser.userId || !window.lifeTrackerApi) {
        return;
    }

    const IS_SUBPAGE = window.location.pathname.includes("/pages/");
    const ROUTE_PREFIX = IS_SUBPAGE ? "../" : "";
    const POS_KEY = `tashastuNotchTop_${currentUser.userId}`;
    const UI_PREF_KEY = `tashastuUiPrefs_${currentUser.userId}`;

    const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;
    const SpeechSynthesisApi = window.speechSynthesis || null;

    const VALID_STATES = ["idle", "listening", "thinking", "executing", "speaking", "success", "error"];
    const STATE_LABELS = {
        idle: "Ready • Voice & Chat",
        listening: "Listening to you...",
        thinking: "Thinking with Gemini...",
        executing: "Executing LifeTracker action...",
        speaking: "Speaking response...",
        success: "Action completed",
        error: "Attention required"
    };

    const uiPrefs = (() => {
        try {
            return JSON.parse(localStorage.getItem(UI_PREF_KEY)) || {};
        } catch {
            return {};
        }
    })();

    const state = {
        isOpen: false,
        isExpanded: false,
        activeTab: "chat",
        aiState: "idle",
        muted: Boolean(uiPrefs.muted),
        autoSpeak: uiPrefs.autoSpeak !== false,
        wakeWordEnabled: Boolean(uiPrefs.wakeWordEnabled),
        panelTheme: uiPrefs.panelTheme || (document.body.classList.contains("light-theme") ? "light" : "dark"),
        language: uiPrefs.language || "auto",
        isListening: false,
        isSpeaking: false,
        geminiConfigured: null,
        geminiModel: "",
        memory: null,
        briefing: null,
        recognition: null,
        wakeRecognition: null,
        audioContext: null,
        analyser: null,
        mediaStream: null,
        waveRaf: null,
        wavePhase: 0,
        stateResetTimer: null
    };

    function saveUiPrefs() {
        localStorage.setItem(UI_PREF_KEY, JSON.stringify({
            muted: state.muted,
            autoSpeak: state.autoSpeak,
            wakeWordEnabled: state.wakeWordEnabled,
            panelTheme: state.panelTheme,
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

    function stripMarkdownForSpeech(text) {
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

    // ==================== DOM CONSTRUCTION ====================

    const root = document.createElement("div");
    root.className = "tashastu-root";
    root.id = "tashastuRoot";
    root.setAttribute("data-tash-theme", state.panelTheme);

    root.innerHTML = `
        <div id="tashastuNotch" class="tashastu-notch" role="button" tabindex="0" aria-label="Open TASHASTU AI Assistant" title="Click to open TASHASTU • Drag vertically to reposition">
            <div class="tashastu-notch-grip" aria-hidden="true">
                <span></span><span></span><span></span>
            </div>
            <div id="tashastuNotchOrb" class="tashastu-orb state-idle" aria-hidden="true"></div>
            <div class="tashastu-notch-label">
                <span class="tashastu-notch-title">TASHASTU</span>
                <span id="tashastuNotchSub" class="tashastu-notch-sub">AI Agent</span>
            </div>
        </div>

        <div id="tashastuBackdrop" class="tashastu-backdrop" aria-hidden="true"></div>

        <aside id="tashastuPanel" class="tashastu-panel" role="dialog" aria-label="TASHASTU AI Assistant" aria-hidden="true">
            <header class="tashastu-header">
                <div class="tashastu-brand">
                    <div id="tashastuHeaderOrb" class="tashastu-orb state-idle"></div>
                    <div class="tashastu-brand-meta">
                        <span class="tashastu-brand-title">TASHASTU</span>
                        <span class="tashastu-state-pill">
                            <span id="tashastuStateDot" class="tashastu-state-dot state-idle"></span>
                            <span id="tashastuStateText">Ready • Voice & Chat</span>
                        </span>
                    </div>
                </div>
                <div class="tashastu-controls">
                    <button type="button" id="tashThemeBtn" class="tashastu-icon-btn" title="Switch panel Light/Dark theme" aria-label="Switch panel theme">☀️</button>
                    <button type="button" id="tashMuteBtn" class="tashastu-icon-btn" title="Mute / Unmute voice responses" aria-label="Toggle mute">🔊</button>
                    <button type="button" id="tashExpandBtn" class="tashastu-icon-btn" title="Expand / Compact panel" aria-label="Toggle expand">⤢</button>
                    <button type="button" id="tashMinBtn" class="tashastu-icon-btn" title="Minimize to notch" aria-label="Minimize">—</button>
                    <button type="button" id="tashCloseBtn" class="tashastu-icon-btn" title="Close TASHASTU" aria-label="Close">✕</button>
                </div>
            </header>

            <nav class="tashastu-tabs" role="tablist">
                <button type="button" class="tashastu-tab active" data-tab="chat" role="tab">💬 Chat & Voice</button>
                <button type="button" class="tashastu-tab" data-tab="briefing" role="tab">🌅 Morning Briefing</button>
                <button type="button" class="tashastu-tab" data-tab="memory" role="tab">🧠 Memory & Voice</button>
            </nav>

            <div class="tashastu-voice-stage">
                <div id="tashastuStageOrb" class="tashastu-orb orb-lg state-idle"></div>
                <div class="tashastu-waveform-wrap">
                    <canvas id="tashastuWaveform" class="tashastu-waveform" width="260" height="36"></canvas>
                    <div id="tashastuVoiceCaption" class="tashastu-voice-caption">Tap the mic or type in English, Hindi, or Hinglish</div>
                </div>
                <button type="button" id="tashStopSpeakBtn" class="tashastu-stop-speak-btn" aria-label="Stop speaking">⏹ Stop</button>
            </div>

            <div id="tashAuthBanner" class="tashastu-auth-banner" style="display:none;">
                <span>Sign in again to activate TASHASTU's secure AI session.</span>
                <a id="tashReloginLink" href="${resolvePageHref("login.html")}" class="tashastu-btn tashastu-btn-primary" style="text-decoration:none;">Sign In</a>
            </div>

            <!-- CHAT VIEW -->
            <section id="tashViewChat" class="tashastu-view active">
                <div id="tashMessages" class="tashastu-messages" aria-live="polite"></div>

                <div class="tashastu-quick-actions" aria-label="Quick actions">
                    <button type="button" class="tashastu-chip" data-prompt="Plan my day based on my pending tasks, habits, and reminders.">🗓 Plan my day</button>
                    <button type="button" class="tashastu-chip" data-prompt="Analyse my habits and weekly streak, and tell me where I can improve.">📊 Analyse my habits</button>
                    <button type="button" class="tashastu-chip" data-prompt="Show my pending tasks.">✅ Show pending tasks</button>
                    <button type="button" class="tashastu-chip" data-prompt="Check my progress, XP, coins, and achievements.">🏆 Check my progress</button>
                    <button type="button" class="tashastu-chip" data-open-briefing="1">🌅 Morning briefing</button>
                </div>

                <form id="tashComposerForm" class="tashastu-composer">
                    <button type="button" id="tashMicBtn" class="tashastu-mic-btn" title="Voice input (Hindi / English / Hinglish)" aria-label="Start or stop voice input">🎤</button>
                    <input type="text" id="tashInput" class="tashastu-input" placeholder="Ask TASHASTU anything... (EN / हिंदी / Hinglish)" autocomplete="off" />
                    <button type="submit" id="tashSendBtn" class="tashastu-send-btn" title="Send message" aria-label="Send">➤</button>
                </form>
            </section>

            <!-- MORNING BRIEFING VIEW -->
            <section id="tashViewBriefing" class="tashastu-view">
                <div id="tashBriefingBody" class="tashastu-scroll-body">
                    <div class="tashastu-card">
                        <h4>Morning Briefing</h4>
                        <p style="font-size:13px;color:var(--tash-text-muted);">Loading your personalized daily briefing...</p>
                    </div>
                </div>
            </section>

            <!-- MEMORY & SETTINGS VIEW -->
            <section id="tashViewMemory" class="tashastu-view">
                <div class="tashastu-scroll-body">
                    <div class="tashastu-card">
                        <h4>Voice & Wake-Word Settings</h4>
                        <div class="tashastu-toggle-row">
                            <div class="tashastu-toggle-info">
                                <strong>Auto-Speak Responses</strong>
                                <small>Speak TASHASTU replies aloud automatically</small>
                            </div>
                            <label class="tashastu-switch">
                                <input type="checkbox" id="tashAutoSpeakToggle">
                                <span class="tashastu-slider"></span>
                            </label>
                        </div>
                        <div class="tashastu-toggle-row">
                            <div class="tashastu-toggle-info">
                                <strong>"Hey TASHASTU" Wake-Word</strong>
                                <small id="tashWakeHint">Optional hands-free activation when supported</small>
                            </div>
                            <label class="tashastu-switch">
                                <input type="checkbox" id="tashWakeWordToggle">
                                <span class="tashastu-slider"></span>
                            </label>
                        </div>
                    </div>

                    <div class="tashastu-card">
                        <h4>AI Memory & Personalization</h4>
                        <div class="tashastu-toggle-row">
                            <div class="tashastu-toggle-info">
                                <strong>Enable AI Memory (Consent)</strong>
                                <small>Remember conversation context, goals & routine in IBM Cloudant</small>
                            </div>
                            <label class="tashastu-switch">
                                <input type="checkbox" id="tashMemoryEnabledToggle" checked>
                                <span class="tashastu-slider"></span>
                            </label>
                        </div>

                        <div class="tashastu-form-group" style="margin-top:12px;">
                            <label for="tashLangSelect">Preferred Language</label>
                            <select id="tashLangSelect" class="tashastu-select">
                                <option value="auto">Auto / Hinglish (Hindi + English)</option>
                                <option value="en">English</option>
                                <option value="hi">Hindi (हिंदी)</option>
                            </select>
                        </div>

                        <div class="tashastu-form-group">
                            <label for="tashGoalsInput">Personal Goals (one per line)</label>
                            <textarea id="tashGoalsInput" class="tashastu-textarea" rows="3" placeholder="e.g. Study DSA 2 hours daily&#10;Exercise 5 days a week"></textarea>
                        </div>

                        <div class="tashastu-form-group">
                            <label for="tashWakeTimeInput">Preferred Wake-Up Time</label>
                            <input type="text" id="tashWakeTimeInput" class="tashastu-input" placeholder="e.g. 06:30 AM">
                        </div>

                        <div class="tashastu-form-group">
                            <label for="tashFocusStyleInput">Routine & Focus Style</label>
                            <input type="text" id="tashFocusStyleInput" class="tashastu-input" placeholder="e.g. Pomodoro 25/5, Morning Deep Work">
                        </div>

                        <p id="tashMemoryStats" style="font-size:12px;color:var(--tash-text-muted);margin:6px 0 12px;"></p>

                        <div style="display:flex;gap:8px;flex-wrap:wrap;">
                            <button type="button" id="tashSaveMemoryBtn" class="tashastu-btn tashastu-btn-primary">Save Preferences</button>
                            <button type="button" id="tashClearMemoryBtn" class="tashastu-btn tashastu-btn-danger">Clear AI Memory</button>
                        </div>
                        <p id="tashMemoryFeedback" style="font-size:12px;margin-top:8px;min-height:16px;color:var(--tash-blue);"></p>
                    </div>
                </div>
            </section>
        </aside>
    `;

    document.body.appendChild(root);

    // Element references
    const els = {
        notch: document.getElementById("tashastuNotch"),
        notchOrb: document.getElementById("tashastuNotchOrb"),
        notchSub: document.getElementById("tashastuNotchSub"),
        backdrop: document.getElementById("tashastuBackdrop"),
        panel: document.getElementById("tashastuPanel"),
        headerOrb: document.getElementById("tashastuHeaderOrb"),
        stageOrb: document.getElementById("tashastuStageOrb"),
        stateDot: document.getElementById("tashastuStateDot"),
        stateText: document.getElementById("tashastuStateText"),
        waveform: document.getElementById("tashastuWaveform"),
        voiceCaption: document.getElementById("tashastuVoiceCaption"),
        stopSpeakBtn: document.getElementById("tashStopSpeakBtn"),
        themeBtn: document.getElementById("tashThemeBtn"),
        muteBtn: document.getElementById("tashMuteBtn"),
        expandBtn: document.getElementById("tashExpandBtn"),
        minBtn: document.getElementById("tashMinBtn"),
        closeBtn: document.getElementById("tashCloseBtn"),
        authBanner: document.getElementById("tashAuthBanner"),
        messages: document.getElementById("tashMessages"),
        form: document.getElementById("tashComposerForm"),
        input: document.getElementById("tashInput"),
        micBtn: document.getElementById("tashMicBtn"),
        sendBtn: document.getElementById("tashSendBtn"),
        briefingBody: document.getElementById("tashBriefingBody"),
        autoSpeakToggle: document.getElementById("tashAutoSpeakToggle"),
        wakeWordToggle: document.getElementById("tashWakeWordToggle"),
        wakeHint: document.getElementById("tashWakeHint"),
        memoryEnabledToggle: document.getElementById("tashMemoryEnabledToggle"),
        langSelect: document.getElementById("tashLangSelect"),
        goalsInput: document.getElementById("tashGoalsInput"),
        wakeTimeInput: document.getElementById("tashWakeTimeInput"),
        focusStyleInput: document.getElementById("tashFocusStyleInput"),
        memoryStats: document.getElementById("tashMemoryStats"),
        saveMemoryBtn: document.getElementById("tashSaveMemoryBtn"),
        clearMemoryBtn: document.getElementById("tashClearMemoryBtn"),
        memoryFeedback: document.getElementById("tashMemoryFeedback")
    };

    // ==================== STATE MACHINE & WAVEFORM ====================

    function setAiState(nextState, captionText, autoResetMs = 0) {
        const valid = VALID_STATES.includes(nextState) ? nextState : "idle";
        state.aiState = valid;

        if (state.stateResetTimer) {
            clearTimeout(state.stateResetTimer);
            state.stateResetTimer = null;
        }

        const stateClass = `state-${valid}`;
        [els.notchOrb, els.headerOrb, els.stageOrb, els.stateDot].forEach((el) => {
            if (!el) return;
            VALID_STATES.forEach((s) => el.classList.remove(`state-${s}`));
            el.classList.add(stateClass);
        });

        els.stateText.textContent = STATE_LABELS[valid] || "Ready";
        els.notchSub.textContent = valid === "idle" ? (state.wakeWordEnabled ? "Wake On" : "AI Agent") : valid.toUpperCase();

        if (captionText) {
            els.voiceCaption.textContent = captionText;
        }

        if (autoResetMs > 0) {
            state.stateResetTimer = setTimeout(() => {
                if (!state.isListening && !state.isSpeaking && state.aiState === valid) {
                    setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
                }
            }, autoResetMs);
        }
    }

    function startWaveformLoop() {
        if (state.waveRaf) return;
        const canvas = els.waveform;
        const ctx = canvas.getContext("2d");

        function draw() {
            const w = canvas.width;
            const h = canvas.height;
            ctx.clearRect(0, 0, w, h);

            const bars = 28;
            const gap = 3;
            const barWidth = (w - gap * (bars - 1)) / bars;
            state.wavePhase += state.aiState === "listening" ? 0.22 : state.aiState === "speaking" ? 0.18 : state.aiState === "thinking" || state.aiState === "executing" ? 0.14 : 0.05;

            let freqData = null;
            if (state.analyser && state.aiState === "listening") {
                freqData = new Uint8Array(state.analyser.frequencyBinCount);
                state.analyser.getByteFrequencyData(freqData);
            }

            for (let i = 0; i < bars; i++) {
                let norm = 0.14;
                if (freqData) {
                    const idx = Math.min(freqData.length - 1, Math.floor((i / bars) * (freqData.length * 0.6)));
                    norm = Math.max(0.14, freqData[idx] / 255);
                } else if (state.aiState === "listening") {
                    norm = 0.25 + 0.65 * Math.abs(Math.sin(state.wavePhase + i * 0.48));
                } else if (state.aiState === "speaking") {
                    norm = 0.22 + 0.62 * Math.abs(Math.sin(state.wavePhase * 1.15 + i * 0.35) * Math.cos(state.wavePhase * 0.5 + i * 0.15));
                } else if (state.aiState === "thinking" || state.aiState === "executing") {
                    const wave = Math.sin(state.wavePhase - i * 0.32);
                    norm = 0.2 + 0.45 * ((wave + 1) / 2);
                } else if (state.aiState === "success") {
                    norm = 0.3 + 0.2 * Math.abs(Math.sin(state.wavePhase + i * 0.2));
                } else if (state.aiState === "error") {
                    norm = 0.25 + 0.25 * (i % 2 === 0 ? 1 : 0.3);
                } else {
                    norm = 0.12 + 0.12 * ((Math.sin(state.wavePhase + i * 0.28) + 1) / 2);
                }

                const barH = Math.max(4, Math.round(norm * (h - 4)));
                const x = i * (barWidth + gap);
                const y = (h - barH) / 2;

                const grad = ctx.createLinearGradient(0, y, 0, y + barH);
                if (state.aiState === "success") {
                    grad.addColorStop(0, "#4ade80");
                    grad.addColorStop(1, "#059669");
                } else if (state.aiState === "error") {
                    grad.addColorStop(0, "#f87171");
                    grad.addColorStop(1, "#dc2626");
                } else {
                    grad.addColorStop(0, "#38bdf8");
                    grad.addColorStop(1, "#8b5cf6");
                }

                ctx.fillStyle = grad;
                ctx.beginPath();
                if (ctx.roundRect) {
                    ctx.roundRect(x, y, barWidth, barH, 3);
                } else {
                    ctx.rect(x, y, barWidth, barH);
                }
                ctx.fill();
            }

            state.waveRaf = requestAnimationFrame(draw);
        }

        state.waveRaf = requestAnimationFrame(draw);
    }

    async function attachMicAnalyser() {
        try {
            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const audioCtx = new AudioCtx();
            const source = audioCtx.createMediaStreamSource(stream);
            const analyser = audioCtx.createAnalyser();
            analyser.fftSize = 64;
            source.connect(analyser);
            state.mediaStream = stream;
            state.audioContext = audioCtx;
            state.analyser = analyser;
        } catch {
            // Safely fall back to synthetic listening waveform if mic stream is exclusively held
        }
    }

    function detachMicAnalyser() {
        if (state.mediaStream) {
            state.mediaStream.getTracks().forEach((t) => t.stop());
            state.mediaStream = null;
        }
        if (state.audioContext) {
            state.audioContext.close().catch(() => {});
            state.audioContext = null;
        }
        state.analyser = null;
    }

    // ==================== DRAGGABLE FLOATING NOTCH ====================

    function clampNotchTop(px) {
        const minTop = 92; // Stay clear of top banner
        const maxTop = Math.max(minTop + 20, window.innerHeight - 76);
        return Math.min(maxTop, Math.max(minTop, px));
    }

    function restoreNotchPosition() {
        const saved = Number(localStorage.getItem(POS_KEY));
        if (Number.isFinite(saved) && saved > 0) {
            els.notch.style.top = `${clampNotchTop(saved)}px`;
        } else {
            els.notch.style.top = `${clampNotchTop(Math.round(window.innerHeight * 0.46))}px`;
        }
    }

    restoreNotchPosition();
    window.addEventListener("resize", () => {
        const currentTop = parseFloat(els.notch.style.top) || window.innerHeight * 0.46;
        els.notch.style.top = `${clampNotchTop(currentTop)}px`;
    });

    let dragStartY = 0;
    let notchStartTop = 0;
    let isDraggingNotch = false;
    let didMoveNotch = false;

    els.notch.addEventListener("pointerdown", (e) => {
        isDraggingNotch = true;
        didMoveNotch = false;
        dragStartY = e.clientY;
        notchStartTop = els.notch.getBoundingClientRect().top;
        els.notch.classList.add("dragging");
        els.notch.setPointerCapture(e.pointerId);
    });

    els.notch.addEventListener("pointermove", (e) => {
        if (!isDraggingNotch) return;
        const deltaY = e.clientY - dragStartY;
        if (Math.abs(deltaY) > 6) {
            didMoveNotch = true;
        }
        const nextTop = clampNotchTop(notchStartTop + deltaY);
        els.notch.style.top = `${nextTop}px`;
    });

    els.notch.addEventListener("pointerup", (e) => {
        if (!isDraggingNotch) return;
        isDraggingNotch = false;
        els.notch.classList.remove("dragging");
        try { els.notch.releasePointerCapture(e.pointerId); } catch {}

        const finalTop = clampNotchTop(els.notch.getBoundingClientRect().top);
        localStorage.setItem(POS_KEY, String(Math.round(finalTop)));

        if (!didMoveNotch) {
            openPanel();
        }
    });

    els.notch.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openPanel();
        }
    });

    // ==================== PANEL OPEN / CLOSE / TABS ====================

    function openPanel(tabName) {
        state.isOpen = true;
        els.panel.classList.add("open");
        els.panel.setAttribute("aria-hidden", "false");
        els.backdrop.classList.add("open");
        els.notch.classList.add("panel-open");
        if (tabName) switchTab(tabName);
        startWaveformLoop();
        refreshAuthBanner();
        setTimeout(() => els.input && els.input.focus(), 220);
    }

    function closePanel(stopAudio = true) {
        state.isOpen = false;
        els.panel.classList.remove("open");
        els.panel.setAttribute("aria-hidden", "true");
        els.backdrop.classList.remove("open");
        els.notch.classList.remove("panel-open");
        if (stopAudio) {
            stopListening();
            stopSpeaking();
        }
    }

    function switchTab(tabName) {
        state.activeTab = tabName;
        root.querySelectorAll(".tashastu-tab").forEach((btn) => {
            btn.classList.toggle("active", btn.dataset.tab === tabName);
        });
        document.getElementById("tashViewChat").classList.toggle("active", tabName === "chat");
        document.getElementById("tashViewBriefing").classList.toggle("active", tabName === "briefing");
        document.getElementById("tashViewMemory").classList.toggle("active", tabName === "memory");

        if (tabName === "briefing") {
            loadMorningBriefing(false);
        } else if (tabName === "memory") {
            loadMemorySettings();
        }
    }

    root.querySelectorAll(".tashastu-tab").forEach((btn) => {
        btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    els.backdrop.addEventListener("click", () => closePanel(false));
    els.minBtn.addEventListener("click", () => closePanel(false));
    els.closeBtn.addEventListener("click", () => closePanel(true));

    els.expandBtn.addEventListener("click", () => {
        if (window.innerWidth <= 768) {
            els.panel.classList.toggle("mobile-fullscreen");
            els.expandBtn.classList.toggle("active", els.panel.classList.contains("mobile-fullscreen"));
        } else {
            state.isExpanded = !state.isExpanded;
            els.panel.classList.toggle("expanded", state.isExpanded);
            els.expandBtn.classList.toggle("active", state.isExpanded);
        }
    });

    function updateMuteButton() {
        els.muteBtn.textContent = state.muted ? "🔇" : "🔊";
        els.muteBtn.classList.toggle("active", state.muted);
    }
    updateMuteButton();

    els.muteBtn.addEventListener("click", () => {
        state.muted = !state.muted;
        if (state.muted) stopSpeaking();
        updateMuteButton();
        saveUiPrefs();
    });

    function updateThemeButton() {
        root.setAttribute("data-tash-theme", state.panelTheme);
        els.themeBtn.textContent = state.panelTheme === "light" ? "🌙" : "☀️";
    }
    updateThemeButton();

    els.themeBtn.addEventListener("click", () => {
        state.panelTheme = state.panelTheme === "light" ? "dark" : "light";
        updateThemeButton();
        saveUiPrefs();
    });

    function refreshAuthBanner() {
        const hasToken = Boolean(window.lifeTrackerApi.getAuthToken && window.lifeTrackerApi.getAuthToken());
        els.authBanner.style.display = hasToken ? "none" : "flex";
        return hasToken;
    }

    // ==================== TEXT-TO-SPEECH (TTS) ====================

    function detectSpeechLang(text) {
        if (/[\u0900-\u097F]/.test(text)) return "hi-IN";
        if (state.language === "hi") return "hi-IN";
        return "en-IN";
    }

    function speakText(text, forceSpeak = false) {
        if (!SpeechSynthesisApi) return;
        if ((state.muted || !state.autoSpeak) && !forceSpeak) return;

        const clean = stripMarkdownForSpeech(text);
        if (!clean) return;

        stopSpeaking(false);
        pauseWakeWordListener();

        const utterance = new SpeechSynthesisUtterance(clean);
        const lang = detectSpeechLang(clean);
        utterance.lang = lang;
        utterance.rate = 1.02;
        utterance.pitch = 1.0;

        const voices = SpeechSynthesisApi.getVoices();
        const preferredVoice = voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase())
            || voices.find((v) => v.lang.toLowerCase().startsWith(lang.slice(0, 2)))
            || voices[0];
        if (preferredVoice) utterance.voice = preferredVoice;

        utterance.onstart = () => {
            state.isSpeaking = true;
            els.stopSpeakBtn.classList.add("visible");
            setAiState("speaking", "Speaking response...");
        };

        utterance.onend = () => {
            state.isSpeaking = false;
            els.stopSpeakBtn.classList.remove("visible");
            setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
            maybeStartWakeWordListener();
        };

        utterance.onerror = () => {
            state.isSpeaking = false;
            els.stopSpeakBtn.classList.remove("visible");
            setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
            maybeStartWakeWordListener();
        };

        try {
            SpeechSynthesisApi.speak(utterance);
        } catch (err) {
            console.warn("TTS playback error:", err);
        }
    }

    function stopSpeaking(resetToIdle = true) {
        if (SpeechSynthesisApi) {
            try { SpeechSynthesisApi.cancel(); } catch {}
        }
        state.isSpeaking = false;
        els.stopSpeakBtn.classList.remove("visible");
        if (resetToIdle && state.aiState === "speaking") {
            setAiState("idle", "Speech stopped");
            maybeStartWakeWordListener();
        }
    }

    els.stopSpeakBtn.addEventListener("click", () => stopSpeaking(true));

    // ==================== SPEECH-TO-TEXT (STT) ====================

    function stopListening() {
        if (state.recognition) {
            try { state.recognition.stop(); } catch {}
            state.recognition = null;
        }
        state.isListening = false;
        els.micBtn.classList.remove("listening");
        detachMicAnalyser();
        if (state.aiState === "listening") {
            setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
        }
        maybeStartWakeWordListener();
    }

    function startListening() {
        if (!SpeechRecognitionCtor) {
            setAiState("error", "Voice input is not supported in this browser. Use text input below.", 4500);
            appendMessage("assistant", "Voice recognition is not supported by this browser. You can type your commands directly in English, Hindi, or Hinglish.", { isError: true });
            return;
        }

        if (state.isListening) {
            stopListening();
            return;
        }

        stopSpeaking(false);
        pauseWakeWordListener();

        const recognition = new SpeechRecognitionCtor();
        recognition.lang = state.language === "hi" ? "hi-IN" : "en-IN";
        recognition.interimResults = true;
        recognition.continuous = false;
        recognition.maxAlternatives = 1;

        let finalTranscript = "";
        state.recognition = recognition;
        state.isListening = true;
        els.micBtn.classList.add("listening");
        setAiState("listening", "Listening... Speak clearly in Hindi, English, or Hinglish");
        attachMicAnalyser();

        recognition.onresult = (event) => {
            let interim = "";
            for (let i = event.resultIndex; i < event.results.length; i++) {
                const text = event.results[i][0].transcript;
                if (event.results[i].isFinal) {
                    finalTranscript += text;
                } else {
                    interim += text;
                }
            }
            const preview = (finalTranscript || interim).trim();
            if (preview) {
                els.input.value = preview;
                els.voiceCaption.textContent = `Heard: "${preview}"`;
            }
        };

        recognition.onerror = (event) => {
            const code = event.error || "unknown";
            stopListening();
            if (code === "not-allowed" || code === "service-not-allowed") {
                setAiState("error", "Microphone permission denied. Allow mic access in browser settings or type below.", 6000);
                appendMessage("assistant", "Microphone access was denied. Please enable microphone permission in your browser settings, or continue typing your message below.", { isError: true });
            } else if (code === "no-speech") {
                setAiState("idle", "No speech detected. Tap the mic to try again.");
            } else if (code === "audio-capture") {
                setAiState("error", "No microphone detected on this device. Please type your message.", 5000);
            } else {
                setAiState("error", `Voice error (${code}). You can type your message below.`, 4500);
            }
        };

        recognition.onend = () => {
            const spoken = finalTranscript.trim() || els.input.value.trim();
            const wasListening = state.isListening;
            state.recognition = null;
            state.isListening = false;
            els.micBtn.classList.remove("listening");
            detachMicAnalyser();

            if (wasListening && spoken) {
                els.input.value = "";
                sendMessage(spoken, true);
            } else if (state.aiState === "listening") {
                setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
                maybeStartWakeWordListener();
            }
        };

        try {
            recognition.start();
        } catch (err) {
            stopListening();
            setAiState("error", "Could not start microphone. Please try again or type below.", 4000);
        }
    }

    els.micBtn.addEventListener("click", startListening);

    // ==================== OPTIONAL WAKE-WORD ("HEY TASHASTU") ====================

    function pauseWakeWordListener() {
        if (state.wakeRecognition) {
            try { state.wakeRecognition.onend = null; state.wakeRecognition.stop(); } catch {}
            state.wakeRecognition = null;
        }
    }

    function maybeStartWakeWordListener() {
        if (!state.wakeWordEnabled || !SpeechRecognitionCtor || state.isListening || state.isSpeaking) {
            return;
        }
        if (state.wakeRecognition) return;

        try {
            const wakeRec = new SpeechRecognitionCtor();
            wakeRec.lang = "en-IN";
            wakeRec.continuous = true;
            wakeRec.interimResults = true;

            wakeRec.onresult = (event) => {
                for (let i = event.resultIndex; i < event.results.length; i++) {
                    const phrase = event.results[i][0].transcript.trim();
                    const match = phrase.match(/\b(?:hey|hi|ok|hello)?\s*(?:tashastu|tashasthu|tathastu|tashastoo)\b(.*)$/i);
                    if (match) {
                        pauseWakeWordListener();
                        openPanel("chat");
                        const trailing = (match[1] || "").trim();
                        if (trailing.length > 2 && event.results[i].isFinal) {
                            sendMessage(trailing, true);
                        } else {
                            startListening();
                        }
                        break;
                    }
                }
            };

            wakeRec.onerror = (e) => {
                if (e.error === "not-allowed" || e.error === "service-not-allowed") {
                    state.wakeWordEnabled = false;
                    if (els.wakeWordToggle) els.wakeWordToggle.checked = false;
                    saveUiPrefs();
                }
                pauseWakeWordListener();
            };

            wakeRec.onend = () => {
                state.wakeRecognition = null;
                if (state.wakeWordEnabled && !state.isListening && !state.isSpeaking) {
                    setTimeout(maybeStartWakeWordListener, 600);
                }
            };

            state.wakeRecognition = wakeRec;
            wakeRec.start();
        } catch {
            state.wakeRecognition = null;
        }
    }

    // ==================== CHAT MESSAGES & CONFIRMATION CARDS ====================

    function appendMessage(role, text, options = {}) {
        const wrapper = document.createElement("div");
        wrapper.className = `tashastu-msg ${role}${options.isError ? " error" : ""}`;

        const bubble = document.createElement("div");
        bubble.className = "tashastu-bubble";
        bubble.textContent = text;
        wrapper.appendChild(bubble);

        if (Array.isArray(options.executedTools) && options.executedTools.length > 0) {
            const pills = document.createElement("div");
            pills.className = "tashastu-action-pills";
            options.executedTools.forEach((tool) => {
                const pill = document.createElement("span");
                pill.className = `tashastu-action-pill${tool.requiresConfirmation ? " pending" : tool.ok ? "" : " failed"}`;
                const icon = tool.requiresConfirmation ? "⚠️" : tool.ok ? "✓" : "✕";
                pill.textContent = `${icon} ${tool.name || tool.tool}`;
                pills.appendChild(pill);
            });
            wrapper.appendChild(pills);
        }

        if (Array.isArray(options.pendingConfirmations) && options.pendingConfirmations.length > 0) {
            options.pendingConfirmations.forEach((conf) => {
                wrapper.appendChild(buildConfirmationCard(conf));
            });
        }

        const meta = document.createElement("div");
        meta.className = "tashastu-msg-meta";
        const timeStr = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
        meta.innerHTML = `<span>${role === "user" ? "You" : "TASHASTU"} • ${timeStr}</span>`;

        if (role === "assistant" && SpeechSynthesisApi && !options.hideReplay) {
            const replayBtn = document.createElement("button");
            replayBtn.type = "button";
            replayBtn.className = "tashastu-replay-btn";
            replayBtn.textContent = "🔊 Speak";
            replayBtn.addEventListener("click", () => speakText(text, true));
            meta.appendChild(replayBtn);
        }

        wrapper.appendChild(meta);
        els.messages.appendChild(wrapper);
        els.messages.scrollTop = els.messages.scrollHeight;
        return wrapper;
    }

    function buildConfirmationCard(conf) {
        const card = document.createElement("div");
        card.className = "tashastu-confirm-card";
        card.innerHTML = `
            <div class="tashastu-confirm-title">⚠️ Confirmation Required</div>
            <div class="tashastu-confirm-summary">${escapeHtml(conf.summary || "Confirm this destructive action?")}</div>
            <div class="tashastu-confirm-actions">
                <button type="button" class="tashastu-btn tashastu-btn-danger" data-confirm="yes">Confirm Action</button>
                <button type="button" class="tashastu-btn" data-confirm="no">Cancel</button>
            </div>
        `;

        const yesBtn = card.querySelector('[data-confirm="yes"]');
        const noBtn = card.querySelector('[data-confirm="no"]');

        yesBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            noBtn.disabled = true;
            setAiState("executing", "Executing confirmed action...");
            try {
                const res = await window.lifeTrackerApi.tashastuConfirmAction(conf.confirmationId);
                card.innerHTML = `<div class="tashastu-confirm-summary">✅ ${escapeHtml(res.message || "Action confirmed and completed.")}</div>`;
                await applyClientActions(res.clientActions || []);
                setAiState("success", res.message || "Confirmed action completed", 3000);
                if (res.message) speakText(res.message);
            } catch (err) {
                card.innerHTML = `<div class="tashastu-confirm-summary">❌ ${escapeHtml(err.message || "Failed to execute action.")}</div>`;
                setAiState("error", err.message || "Confirmation failed", 4000);
            }
        });

        noBtn.addEventListener("click", async () => {
            yesBtn.disabled = true;
            noBtn.disabled = true;
            try {
                await window.lifeTrackerApi.tashastuCancelAction(conf.confirmationId);
            } catch {}
            card.innerHTML = `<div class="tashastu-confirm-summary">Cancelled — no records were modified.</div>`;
            setAiState("idle", "Action cancelled");
        });

        return card;
    }

    function showTypingIndicator() {
        removeTypingIndicator();
        const el = document.createElement("div");
        el.id = "tashTypingIndicator";
        el.className = "tashastu-typing";
        el.innerHTML = "<span></span><span></span><span></span>";
        els.messages.appendChild(el);
        els.messages.scrollTop = els.messages.scrollHeight;
    }

    function removeTypingIndicator() {
        const existing = document.getElementById("tashTypingIndicator");
        if (existing) existing.remove();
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
                    const targetHref = resolvePageHref(action.path);
                    const [targetPage, hash] = targetHref.split("#");
                    const currentFile = window.location.pathname.split("/").pop() || "dashboard.html";
                    const targetFile = targetPage.split("/").pop();

                    if (hash && currentFile === targetFile) {
                        const targetEl = document.getElementById(hash);
                        if (targetEl) targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
                    } else {
                        setTimeout(() => {
                            window.location.href = targetHref;
                        }, 650);
                    }
                } else if (action.type === "REFRESH_MEMORY" && state.activeTab === "memory") {
                    loadMemorySettings();
                }

                window.dispatchEvent(new CustomEvent("tashastu:action", { detail: action }));
            } catch (err) {
                console.warn("TASHASTU clientAction warning:", err);
            }
        }
    }

    // ==================== SEND MESSAGE TO BACKEND ====================

    async function sendMessage(text, fromVoice = false) {
        const message = String(text || "").trim();
        if (!message) return;

        if (!refreshAuthBanner()) {
            appendMessage("assistant", "Your secure AI session token is missing. Please sign in again via the Sign In button above so TASHASTU can safely access your LifeTracker account.", { isError: true });
            setAiState("error", "Sign in required for secure AI session", 4000);
            return;
        }

        appendMessage("user", message);
        showTypingIndicator();
        els.sendBtn.disabled = true;
        setAiState("thinking", "Thinking with Gemini AI...");

        try {
            const response = await window.lifeTrackerApi.tashastuChat({
                message,
                currentPage: window.location.pathname,
                inputMode: fromVoice ? "voice" : "text"
            });

            removeTypingIndicator();
            els.sendBtn.disabled = false;

            const hasExecuted = Array.isArray(response.executedTools) && response.executedTools.length > 0;
            if (hasExecuted) {
                setAiState("executing", "Syncing updated LifeTracker data...");
                await applyClientActions(response.clientActions || []);
            }

            appendMessage("assistant", response.reply || "Done.", {
                executedTools: response.executedTools || [],
                pendingConfirmations: response.pendingConfirmations || []
            });

            if (hasExecuted && (!response.pendingConfirmations || response.pendingConfirmations.length === 0)) {
                setAiState("success", "Completed and saved to LifeTracker", 2500);
            } else {
                setAiState("idle", "Tap the mic or type in English, Hindi, or Hinglish");
            }

            if (response.reply && (!state.muted && (state.autoSpeak || fromVoice))) {
                speakText(response.reply, fromVoice && !state.muted);
            }
        } catch (err) {
            removeTypingIndicator();
            els.sendBtn.disabled = false;

            let userMessage = err.message || "Failed to reach TASHASTU backend.";
            if (err.code === "GEMINI_NOT_CONFIGURED") {
                userMessage = "Gemini API key is not configured yet. Add GEMINI_API_KEY in server/.env and restart the LifeTracker server to activate live Gemini AI conversations.";
            } else if (err.status === 401) {
                refreshAuthBanner();
                userMessage = "Your session expired. Please sign in again to continue using TASHASTU.";
            } else if (err.status === 429) {
                userMessage = err.message || "Rate limit reached. Please wait a few seconds before sending another message.";
            }

            appendMessage("assistant", userMessage, { isError: true });
            setAiState("error", userMessage, 5000);
        }
    }

    els.form.addEventListener("submit", (e) => {
        e.preventDefault();
        const text = els.input.value.trim();
        if (!text) return;
        els.input.value = "";
        sendMessage(text, false);
    });

    // Quick action chips
    root.querySelectorAll(".tashastu-chip").forEach((chip) => {
        chip.addEventListener("click", () => {
            if (chip.dataset.openBriefing) {
                switchTab("briefing");
                return;
            }
            const prompt = chip.dataset.prompt;
            if (prompt) sendMessage(prompt, false);
        });
    });

    // ==================== MORNING BRIEFING ====================

    async function loadMorningBriefing(forceRefresh = false) {
        if (!refreshAuthBanner()) {
            els.briefingBody.innerHTML = `<div class="tashastu-card"><h4>Morning Briefing</h4><p style="font-size:13px;">Please sign in again to view your personalized briefing.</p></div>`;
            return;
        }

        els.briefingBody.innerHTML = `<div class="tashastu-card"><h4>Preparing Morning Briefing...</h4><p style="font-size:13px;color:var(--tash-text-muted);">Reading your real tasks, habits, reminders, and streak from IBM Cloudant.</p></div>`;

        try {
            const data = await window.lifeTrackerApi.tashastuBriefing(forceRefresh);
            state.briefing = data;
            const b = data.briefing;

            const tasksHtml = b.todaysTasks.length
                ? `<ul class="tashastu-list">${b.todaysTasks.map((t) => `<li><strong>${escapeHtml(t.title)}</strong> <small style="opacity:.7">(${escapeHtml(t.priority)}${t.dueDate ? ` • ${escapeHtml(t.dueDate)}` : ""})</small></li>`).join("")}</ul>`
                : `<p style="font-size:13px;color:var(--tash-text-muted);">No pending tasks right now.</p>`;

            const habitsHtml = b.pendingHabits.length
                ? `<ul class="tashastu-list">${b.pendingHabits.map((h) => `<li>${escapeHtml(h.name)}</li>`).join("")}</ul>`
                : `<p style="font-size:13px;color:var(--tash-text-muted);">All habits completed for ${escapeHtml(b.todayDay)}!</p>`;

            const remindersHtml = b.upcomingReminders.length
                ? `<ul class="tashastu-list">${b.upcomingReminders.map((r) => `<li>${escapeHtml(r.text)} <small style="opacity:.7">(${escapeHtml(r.time)})</small></li>`).join("")}</ul>`
                : `<p style="font-size:13px;color:var(--tash-text-muted);">No upcoming reminders set.</p>`;

            const suggestionsHtml = (b.suggestions || []).length
                ? `<ul class="tashastu-list">${b.suggestions.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}</ul>`
                : "";

            els.briefingBody.innerHTML = `
                <div class="tashastu-card">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                        <h4 style="margin:0;">🌅 ${escapeHtml(b.greeting)}</h4>
                        <div style="display:flex;gap:6px;">
                            <button type="button" id="tashSpeakBriefingBtn" class="tashastu-btn tashastu-btn-primary">🔊 Speak</button>
                            <button type="button" id="tashRefreshBriefingBtn" class="tashastu-btn">↻</button>
                        </div>
                    </div>
                    <p style="font-size:13px;line-height:1.5;margin:0 0 12px;">${escapeHtml(b.summary)}</p>
                    <div class="tashastu-stat-strip">
                        <div class="tashastu-stat-box"><strong>${b.streak}</strong><span>Day Streak</span></div>
                        <div class="tashastu-stat-box"><strong>${b.xp}</strong><span>Total XP</span></div>
                        <div class="tashastu-stat-box"><strong>${b.coins}</strong><span>Coins</span></div>
                    </div>
                </div>

                <div class="tashastu-card">
                    <h4>Today's Pending Tasks (${b.todaysTasks.length})</h4>
                    ${tasksHtml}
                </div>

                <div class="tashastu-card">
                    <h4>Pending Habits (${b.pendingHabits.length})</h4>
                    ${habitsHtml}
                </div>

                <div class="tashastu-card">
                    <h4>Upcoming Reminders (${b.upcomingReminders.length})</h4>
                    ${remindersHtml}
                </div>

                ${suggestionsHtml ? `<div class="tashastu-card"><h4>Productivity Suggestions</h4>${suggestionsHtml}</div>` : ""}
            `;

            document.getElementById("tashSpeakBriefingBtn").addEventListener("click", () => {
                const spoken = `${b.greeting}. ${b.summary}. You have ${b.todaysTasks.length} pending tasks, ${b.pendingHabits.length} pending habits, and ${b.upcomingReminders.length} reminders. ${(b.suggestions || []).join(". ")}`;
                speakText(spoken, true);
            });
            document.getElementById("tashRefreshBriefingBtn").addEventListener("click", () => loadMorningBriefing(true));
        } catch (err) {
            els.briefingBody.innerHTML = `<div class="tashastu-card"><h4>Morning Briefing</h4><p style="font-size:13px;color:#fca5a5;">${escapeHtml(err.message || "Could not load morning briefing.")}</p></div>`;
        }
    }

    // ==================== AI MEMORY & PREFERENCES ====================

    els.autoSpeakToggle.checked = state.autoSpeak;
    els.wakeWordToggle.checked = state.wakeWordEnabled;
    if (!SpeechRecognitionCtor) {
        els.wakeWordToggle.disabled = true;
        els.wakeHint.textContent = "Speech recognition not supported in this browser";
    }

    els.autoSpeakToggle.addEventListener("change", () => {
        state.autoSpeak = els.autoSpeakToggle.checked;
        saveUiPrefs();
    });

    els.wakeWordToggle.addEventListener("change", () => {
        state.wakeWordEnabled = els.wakeWordToggle.checked;
        saveUiPrefs();
        if (state.wakeWordEnabled) {
            maybeStartWakeWordListener();
        } else {
            pauseWakeWordListener();
        }
        setAiState(state.aiState);
    });

    async function loadMemorySettings() {
        if (!refreshAuthBanner()) return;
        try {
            const data = await window.lifeTrackerApi.tashastuGetMemory();
            const m = data.memory;
            state.memory = m;
            els.memoryEnabledToggle.checked = m.memoryEnabled !== false;
            els.langSelect.value = m.preferredLanguage || "auto";
            state.language = els.langSelect.value;
            els.goalsInput.value = (m.personalGoals || []).join("\n");
            els.wakeTimeInput.value = m.routinePreferences?.wakeTime || "";
            els.focusStyleInput.value = m.routinePreferences?.focusStyle || "";
            els.memoryStats.textContent = `Stored conversation turns: ${m.conversationCount || 0} • Memory ${m.memoryEnabled ? "Active" : "Disabled"}`;
        } catch (err) {
            els.memoryFeedback.textContent = err.message || "Could not load AI memory.";
        }
    }

    els.saveMemoryBtn.addEventListener("click", async () => {
        els.memoryFeedback.textContent = "Saving...";
        try {
            const goals = els.goalsInput.value
                .split("\n")
                .map((g) => g.trim())
                .filter(Boolean);
            const payload = {
                memoryEnabled: els.memoryEnabledToggle.checked,
                preferredLanguage: els.langSelect.value,
                personalGoals: goals,
                routinePreferences: {
                    wakeTime: els.wakeTimeInput.value.trim(),
                    focusStyle: els.focusStyleInput.value.trim()
                },
                assistantSettings: {
                    voiceEnabled: state.autoSpeak,
                    wakeWordEnabled: state.wakeWordEnabled
                }
            };
            const data = await window.lifeTrackerApi.tashastuUpdateMemory(payload);
            state.language = payload.preferredLanguage;
            saveUiPrefs();
            els.memoryStats.textContent = `Stored conversation turns: ${data.memory.conversationCount || 0} • Memory ${data.memory.memoryEnabled ? "Active" : "Disabled"}`;
            els.memoryFeedback.textContent = "Preferences saved to IBM Cloudant.";
        } catch (err) {
            els.memoryFeedback.textContent = err.message || "Failed to save preferences.";
        }
    });

    els.clearMemoryBtn.addEventListener("click", async () => {
        if (!confirm("Clear all saved TASHASTU conversation history, goals, and AI memory?")) {
            return;
        }
        els.memoryFeedback.textContent = "Clearing...";
        try {
            await window.lifeTrackerApi.tashastuClearMemory();
            await loadMemorySettings();
            els.memoryFeedback.textContent = "AI memory cleared.";
        } catch (err) {
            els.memoryFeedback.textContent = err.message || "Failed to clear memory.";
        }
    });

    // ==================== INITIALIZATION ====================

    async function initTashastu() {
        const firstName = (currentUser.name || "Friend").split(" ")[0];
        appendMessage(
            "assistant",
            `Namaste ${firstName}! I am TASHASTU, your intelligent LifeTracker AI assistant. Ask me in English, Hindi, or Hinglish to manage tasks, habits, reminders, themes, routines, or check your progress.`,
            { hideReplay: false }
        );

        if (refreshAuthBanner()) {
            try {
                const status = await window.lifeTrackerApi.tashastuStatus();
                state.geminiConfigured = Boolean(status.geminiConfigured);
                state.geminiModel = status.model || "";
                if (!state.geminiConfigured) {
                    appendMessage(
                        "assistant",
                        "Notice: GEMINI_API_KEY is not configured in server/.env yet. Add your Google Gemini API key and restart the server to unlock live AI responses. Your Morning Briefing and AI Memory controls are already live!",
                        { isError: true, hideReplay: true }
                    );
                }
                await loadMemorySettings();
            } catch (err) {
                if (err.status === 401) {
                    refreshAuthBanner();
                }
            }
        }

        if (state.wakeWordEnabled) {
            maybeStartWakeWordListener();
        }
    }

    // Expose safe public helper for debugging / integration
    window.tashastuAssistant = {
        open: openPanel,
        close: closePanel,
        setState: setAiState,
        sendMessage,
        speak: speakText,
        stopSpeaking,
        loadBriefing: loadMorningBriefing
    };

    initTashastu();
})();
