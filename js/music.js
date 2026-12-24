/* =========================================================
   LifeTracker Original Background Music Engine (Web Audio API)
   10 Categories • 21 Original Soundscapes • Smooth Fade & Auto-Ducking
   ========================================================= */
(function () {
    "use strict";

    let currentUser = null;
    try {
        currentUser = JSON.parse(localStorage.getItem("currentUser"));
    } catch {
        currentUser = null;
    }
    if (!currentUser || !currentUser.userId) return;

    const PREF_KEY = `lifeTrackerMusicPrefs_${currentUser.userId}`;

    // 10 Original Categories (21 Procedural Audio Compositions — 100% original, zero external broken links)
    const CATEGORIES = [
        {
            id: "ambient",
            name: "Relaxing Ambient",
            icon: "🌌",
            tracks: [
                { id: "amb-1", title: "Starlight Drift", subtitle: "Warm evolving space pads", engine: "pad", freqs: [130.81, 196.0, 246.94, 293.66], tempo: 4200 },
                { id: "amb-2", title: "Cloud Horizon", subtitle: "Soft harmonic drones", engine: "pad", freqs: [146.83, 220.0, 261.63, 329.63], tempo: 4800 }
            ]
        },
        {
            id: "lofi",
            name: "Lo-Fi Focus",
            icon: "🎧",
            tracks: [
                { id: "lofi-1", title: "Midnight Study Beats", subtitle: "Chill chords & soft pulse", engine: "lofi", chords: [[261.63, 329.63, 392.0, 493.88], [220.0, 261.63, 329.63, 392.0], [174.61, 220.0, 261.63, 329.63], [196.0, 246.94, 293.66, 392.0]], bpm: 72 },
                { id: "lofi-2", title: "Rainy Desk Lo-Fi", subtitle: "Warm keys with rain texture", engine: "lofi", chords: [[293.66, 349.23, 440.0, 523.25], [246.94, 293.66, 369.99, 440.0], [196.0, 246.94, 293.66, 369.99], [220.0, 277.18, 329.63, 440.0]], bpm: 68 }
            ]
        },
        {
            id: "piano",
            name: "Soft Piano",
            icon: "🎹",
            tracks: [
                { id: "pno-1", title: "Quiet Morning Keys", subtitle: "Gentle pentatonic piano", engine: "arp", scale: [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 659.25], wave: "triangle", stepMs: 780 },
                { id: "pno-2", title: "Moonlit Arpeggio", subtitle: "Calm nocturnal notes", engine: "arp", scale: [220.0, 261.63, 293.66, 329.63, 392.0, 440.0, 523.25], wave: "sine", stepMs: 900 }
            ]
        },
        {
            id: "nature",
            name: "Nature Ambience",
            icon: "🌿",
            tracks: [
                { id: "nat-1", title: "Gentle Monsoon Rain", subtitle: "Filtered soft rainfall", engine: "noise", color: "rain" },
                { id: "nat-2", title: "Calm Ocean Waves", subtitle: "Slow rolling sea surf", engine: "ocean" },
                { id: "nat-3", title: "Peaceful Forest & Birds", subtitle: "Breeze & soft birdsong", engine: "forest" }
            ]
        },
        {
            id: "indian",
            name: "Indian Classical / Flutes",
            icon: "🪘",
            tracks: [
                { id: "ind-1", title: "Bansuri in Raag Yaman", subtitle: "Tanpura drone & bamboo flute", engine: "indian", drone: 130.81, scale: [261.63, 293.66, 329.63, 369.99, 392.0, 440.0, 493.88, 523.25] },
                { id: "ind-2", title: "Evening Sitar & Tanpura", subtitle: "Raag Bhupali meditative pluck", engine: "indian", drone: 146.83, scale: [293.66, 329.63, 369.99, 440.0, 493.88, 587.33] }
            ]
        },
        {
            id: "binaural",
            name: "Deep Focus Binaural / Alpha Waves",
            icon: "🧠",
            tracks: [
                { id: "bin-1", title: "10Hz Alpha Focus", subtitle: "Stereo binaural calm focus", engine: "binaural", baseFreq: 210, beatHz: 10 },
                { id: "bin-2", title: "6Hz Theta Flow", subtitle: "Deep creative immersion", engine: "binaural", baseFreq: 180, beatHz: 6 }
            ]
        },
        {
            id: "noise",
            name: "Brown Noise & White Noise",
            icon: "🌊",
            tracks: [
                { id: "noi-1", title: "Deep Brown Noise", subtitle: "Warm distraction blocker", engine: "noise", color: "brown" },
                { id: "noi-2", title: "Soft White Noise", subtitle: "Balanced focus mask", engine: "noise", color: "white" }
            ]
        },
        {
            id: "guitar",
            name: "Acoustic & Warm Guitar",
            icon: "🎸",
            tracks: [
                { id: "gtr-1", title: "Sunset Fingerpicking", subtitle: "Warm nylon chord plucks", engine: "arp", scale: [196.0, 246.94, 293.66, 329.63, 392.0, 493.88], wave: "sawtooth", filterHz: 950, stepMs: 650 },
                { id: "gtr-2", title: "Fireside Acoustic", subtitle: "Slow mellow strums", engine: "arp", scale: [164.81, 220.0, 246.94, 329.63, 369.99, 440.0], wave: "triangle", filterHz: 1100, stepMs: 820 }
            ]
        },
        {
            id: "jazz",
            name: "Soft Jazz & Cafe Vibes",
            icon: "☕",
            tracks: [
                { id: "jaz-1", title: "Warm Cafe Rhodes", subtitle: "Mellow Maj7 & Min9 chords", engine: "lofi", chords: [[261.63, 329.63, 392.0, 493.88], [293.66, 349.23, 440.0, 523.25], [196.0, 246.94, 349.23, 440.0], [261.63, 329.63, 392.0, 440.0]], bpm: 62 },
                { id: "jaz-2", title: "Late Night Smooth 7ths", subtitle: "Velvet lounge chords", engine: "lofi", chords: [[220.0, 261.63, 329.63, 392.0], [174.61, 220.0, 261.63, 329.63], [196.0, 246.94, 293.66, 349.23], [220.0, 261.63, 329.63, 493.88]], bpm: 58 }
            ]
        },
        {
            id: "meditation",
            name: "Meditation & Singing Bowls",
            icon: "🔔",
            tracks: [
                { id: "med-1", title: "Tibetan Singing Bowls", subtitle: "Resonant harmonic chimes", engine: "bowls", freqs: [216, 324, 432, 528] },
                { id: "med-2", title: "Deep Om Resonance", subtitle: "136.1Hz grounding drone", engine: "pad", freqs: [136.1, 204.15, 272.2, 408.3], tempo: 5500 }
            ]
        }
    ];

    const saved = (() => {
        try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
    })();

    const state = {
        categoryId: CATEGORIES.some((c) => c.id === saved.categoryId) ? saved.categoryId : "lofi",
        trackIndex: Number.isInteger(saved.trackIndex) ? saved.trackIndex : 0,
        volume: typeof saved.volume === "number" ? Math.min(1, Math.max(0, saved.volume)) : 0.45,
        muted: Boolean(saved.muted),
        loop: saved.loop !== false,
        shuffle: Boolean(saved.shuffle),
        isPlaying: false,
        isDucked: false,
        duckReasons: new Set(),
        panelOpen: false,
        audioCtx: null,
        masterGain: null,
        activeNodes: [],
        activeTimers: []
    };

    function savePrefs() {
        localStorage.setItem(PREF_KEY, JSON.stringify({
            categoryId: state.categoryId,
            trackIndex: state.trackIndex,
            volume: state.volume,
            muted: state.muted,
            loop: state.loop,
            shuffle: state.shuffle
        }));
    }

    function getCategory() {
        return CATEGORIES.find((c) => c.id === state.categoryId) || CATEGORIES[0];
    }

    function getTrack() {
        const cat = getCategory();
        if (state.trackIndex < 0 || state.trackIndex >= cat.tracks.length) state.trackIndex = 0;
        return cat.tracks[state.trackIndex];
    }

    // ==================== AUDIO SYNTHESIS ENGINE ====================

    function ensureAudioCtx() {
        if (!state.audioCtx) {
            const Ctx = window.AudioContext || window.webkitAudioContext;
            if (!Ctx) return null;
            state.audioCtx = new Ctx();
            state.masterGain = state.audioCtx.createGain();
            state.masterGain.gain.value = 0;
            state.masterGain.connect(state.audioCtx.destination);
        }
        if (state.audioCtx.state === "suspended") {
            state.audioCtx.resume().catch(() => {});
        }
        return state.audioCtx;
    }

    function stopCurrentEngine() {
        state.activeTimers.forEach((id) => clearInterval(id));
        state.activeTimers = [];
        state.activeNodes.forEach((node) => {
            try { if (typeof node.stop === "function") node.stop(); } catch {}
            try { node.disconnect(); } catch {}
        });
        state.activeNodes = [];
    }

    function createNoiseBuffer(ctx, color) {
        const length = ctx.sampleRate * 3;
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        let lastOut = 0;
        for (let i = 0; i < length; i++) {
            const white = Math.random() * 2 - 1;
            if (color === "brown") {
                lastOut = (lastOut + 0.02 * white) / 1.02;
                data[i] = lastOut * 3.2;
            } else if (color === "rain") {
                lastOut = (lastOut + 0.06 * white) / 1.06;
                data[i] = lastOut * 1.9;
            } else {
                data[i] = white * 0.25;
            }
        }
        return buffer;
    }

    function playNote(ctx, dest, freq, durationSec, { wave = "sine", gain = 0.08, filterHz = 1800, attack = 0.04 } = {}) {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const filt = ctx.createBiquadFilter();
        const env = ctx.createGain();
        osc.type = wave;
        osc.frequency.setValueAtTime(freq, now);
        filt.type = "lowpass";
        filt.frequency.setValueAtTime(filterHz, now);

        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(gain, now + attack);
        env.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

        osc.connect(filt);
        filt.connect(env);
        env.connect(dest);

        osc.start(now);
        osc.stop(now + durationSec + 0.05);
    }

    function startTrackEngine(track) {
        stopCurrentEngine();
        const ctx = ensureAudioCtx();
        if (!ctx) return;

        const out = state.masterGain;

        if (track.engine === "pad") {
            const filt = ctx.createBiquadFilter();
            filt.type = "lowpass";
            filt.frequency.value = 650;
            filt.connect(out);
            state.activeNodes.push(filt);

            track.freqs.forEach((f, idx) => {
                const osc = ctx.createOscillator();
                const g = ctx.createGain();
                osc.type = idx % 2 === 0 ? "sine" : "triangle";
                osc.frequency.value = f;
                osc.detune.value = (idx - 1.5) * 6;
                g.gain.value = 0.06;
                osc.connect(g);
                g.connect(filt);
                osc.start();
                state.activeNodes.push(osc, g);
            });

            let step = 0;
            const tId = setInterval(() => {
                if (!state.isPlaying || state.isDucked) return;
                const f = track.freqs[step % track.freqs.length] * 2;
                playNote(ctx, out, f, 3.6, { wave: "sine", gain: 0.035, attack: 0.8 });
                step++;
            }, track.tempo || 4200);
            state.activeTimers.push(tId);
        } else if (track.engine === "lofi") {
            // Subtle warm vinyl noise bed
            const src = ctx.createBufferSource();
            src.buffer = createNoiseBuffer(ctx, "rain");
            src.loop = true;
            const nf = ctx.createBiquadFilter();
            nf.type = "bandpass";
            nf.frequency.value = 900;
            const ng = ctx.createGain();
            ng.gain.value = 0.04;
            src.connect(nf);
            nf.connect(ng);
            ng.connect(out);
            src.start();
            state.activeNodes.push(src, nf, ng);

            const beatMs = Math.round((60 / (track.bpm || 70)) * 1000);
            let beat = 0;
            const trigger = () => {
                if (!state.isPlaying || state.isDucked) return;
                if (beat % 4 === 0) {
                    const chord = track.chords[Math.floor(beat / 4) % track.chords.length];
                    chord.forEach((f) => playNote(ctx, out, f, (beatMs * 3.8) / 1000, { wave: "triangle", gain: 0.045, filterHz: 1100, attack: 0.08 }));
                }
                if (beat % 2 === 0) {
                    // Soft muffled Lo-Fi kick
                    const now = ctx.currentTime;
                    const osc = ctx.createOscillator();
                    const g = ctx.createGain();
                    osc.frequency.setValueAtTime(110, now);
                    osc.frequency.exponentialRampToValueAtTime(42, now + 0.14);
                    g.gain.setValueAtTime(0.11, now);
                    g.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
                    osc.connect(g);
                    g.connect(out);
                    osc.start(now);
                    osc.stop(now + 0.2);
                }
                beat++;
            };
            trigger();
            state.activeTimers.push(setInterval(trigger, beatMs));
        } else if (track.engine === "arp") {
            let idx = 0;
            const pattern = [0, 2, 4, 5, 4, 2, 3, 1];
            const trigger = () => {
                if (!state.isPlaying || state.isDucked) return;
                const noteFreq = track.scale[pattern[idx % pattern.length] % track.scale.length];
                playNote(ctx, out, noteFreq, 1.9, {
                    wave: track.wave || "triangle",
                    gain: 0.075,
                    filterHz: track.filterHz || 1600,
                    attack: 0.03
                });
                if (idx % 4 === 0) {
                    playNote(ctx, out, track.scale[0] / 2, 2.8, { wave: "sine", gain: 0.05, attack: 0.1 });
                }
                idx++;
            };
            trigger();
            state.activeTimers.push(setInterval(trigger, track.stepMs || 780));
        } else if (track.engine === "noise") {
            const src = ctx.createBufferSource();
            src.buffer = createNoiseBuffer(ctx, track.color || "brown");
            src.loop = true;
            const filt = ctx.createBiquadFilter();
            filt.type = "lowpass";
            filt.frequency.value = track.color === "white" ? 2800 : track.color === "rain" ? 1600 : 480;
            const g = ctx.createGain();
            g.gain.value = track.color === "white" ? 0.16 : 0.28;
            src.connect(filt);
            filt.connect(g);
            g.connect(out);
            src.start();
            state.activeNodes.push(src, filt, g);
        } else if (track.engine === "ocean") {
            const src = ctx.createBufferSource();
            src.buffer = createNoiseBuffer(ctx, "brown");
            src.loop = true;
            const filt = ctx.createBiquadFilter();
            filt.type = "lowpass";
            filt.frequency.value = 520;
            const waveGain = ctx.createGain();
            waveGain.gain.value = 0.22;

            // Slow LFO modulating ocean swell every ~7 seconds
            const lfo = ctx.createOscillator();
            const lfoGain = ctx.createGain();
            lfo.frequency.value = 0.14;
            lfoGain.gain.value = 0.14;
            lfo.connect(lfoGain);
            lfoGain.connect(waveGain.gain);

            src.connect(filt);
            filt.connect(waveGain);
            waveGain.connect(out);
            src.start();
            lfo.start();
            state.activeNodes.push(src, filt, waveGain, lfo, lfoGain);
        } else if (track.engine === "forest") {
            const src = ctx.createBufferSource();
            src.buffer = createNoiseBuffer(ctx, "rain");
            src.loop = true;
            const filt = ctx.createBiquadFilter();
            filt.type = "bandpass";
            filt.frequency.value = 700;
            const g = ctx.createGain();
            g.gain.value = 0.1;
            src.connect(filt);
            filt.connect(g);
            g.connect(out);
            src.start();
            state.activeNodes.push(src, filt, g);

            // Soft occasional birdsong chirps
            const tId = setInterval(() => {
                if (!state.isPlaying || state.isDucked) return;
                if (Math.random() > 0.45) {
                    const base = 1800 + Math.random() * 900;
                    playNote(ctx, out, base, 0.18, { wave: "sine", gain: 0.028, filterHz: 3200, attack: 0.02 });
                    setTimeout(() => {
                        if (state.isPlaying && !state.isDucked) {
                            playNote(ctx, out, base * 1.18, 0.22, { wave: "sine", gain: 0.024, filterHz: 3200, attack: 0.02 });
                        }
                    }, 160);
                }
            }, 2400);
            state.activeTimers.push(tId);
        } else if (track.engine === "indian") {
            // Tanpura Sa-Pa-Sa drone
            [track.drone, track.drone * 1.5, track.drone * 2].forEach((f, idx) => {
                const osc = ctx.createOscillator();
                const filt = ctx.createBiquadFilter();
                const g = ctx.createGain();
                osc.type = "sawtooth";
                osc.frequency.value = f;
                filt.type = "lowpass";
                filt.frequency.value = 520;
                g.gain.value = idx === 0 ? 0.045 : 0.025;
                osc.connect(filt);
                filt.connect(g);
                g.connect(out);
                osc.start();
                state.activeNodes.push(osc, filt, g);
            });

            // Breathy Bansuri / Sitar raga phrases
            let idx = 0;
            const tId = setInterval(() => {
                if (!state.isPlaying || state.isDucked) return;
                const note = track.scale[(idx + Math.floor(Math.random() * 2)) % track.scale.length];
                playNote(ctx, out, note, 2.2, { wave: "sine", gain: 0.065, filterHz: 1400, attack: 0.28 });
                idx++;
            }, 1700);
            state.activeTimers.push(tId);
        } else if (track.engine === "binaural") {
            // True stereo binaural beat (L = baseFreq, R = baseFreq + beatHz)
            const merger = ctx.createChannelMerger(2);
            const oscL = ctx.createOscillator();
            const oscR = ctx.createOscillator();
            const gL = ctx.createGain();
            const gR = ctx.createGain();
            oscL.type = "sine";
            oscR.type = "sine";
            oscL.frequency.value = track.baseFreq;
            oscR.frequency.value = track.baseFreq + track.beatHz;
            gL.gain.value = 0.09;
            gR.gain.value = 0.09;

            oscL.connect(gL);
            oscR.connect(gR);
            gL.connect(merger, 0, 0);
            gR.connect(merger, 0, 1);
            merger.connect(out);
            oscL.start();
            oscR.start();
            state.activeNodes.push(oscL, oscR, gL, gR, merger);
        } else if (track.engine === "bowls") {
            let idx = 0;
            const strike = () => {
                if (!state.isPlaying || state.isDucked) return;
                const f = track.freqs[idx % track.freqs.length];
                playNote(ctx, out, f, 5.2, { wave: "sine", gain: 0.075, attack: 0.15 });
                playNote(ctx, out, f * 2.756, 3.4, { wave: "sine", gain: 0.025, attack: 0.08 });
                idx++;
            };
            strike();
            state.activeTimers.push(setInterval(strike, 4600));
        }

        // Smooth fade-in
        rampVolume(getEffectiveVolume(), 0.6);
    }

    function getEffectiveVolume() {
        if (!state.isPlaying || state.muted || state.isDucked) return 0;
        return state.volume;
    }

    function rampVolume(target, seconds = 0.45) {
        if (!state.audioCtx || !state.masterGain) return;
        const now = state.audioCtx.currentTime;
        const gain = state.masterGain.gain;
        gain.cancelScheduledValues(now);
        gain.setValueAtTime(gain.value, now);
        gain.linearRampToValueAtTime(Math.max(0, target), now + seconds);
    }

    // ==================== PLAYBACK & DUCKING CONTROLS ====================

    function play() {
        state.isPlaying = true;
        startTrackEngine(getTrack());
        renderUI();
    }

    function pause() {
        if (!state.isPlaying) return;
        state.isPlaying = false;
        rampVolume(0, 0.35);
        setTimeout(() => {
            if (!state.isPlaying) stopCurrentEngine();
        }, 380);
        renderUI();
    }

    function togglePlay() {
        if (state.isPlaying) pause();
        else play();
    }

    function selectTrack(categoryId, trackIndex, autoPlay = true) {
        state.categoryId = categoryId;
        state.trackIndex = trackIndex;
        savePrefs();
        if (autoPlay || state.isPlaying) {
            state.isPlaying = true;
            startTrackEngine(getTrack());
        }
        renderUI();
    }

    function nextTrack() {
        const cat = getCategory();
        if (state.shuffle) {
            const randCat = CATEGORIES[Math.floor(Math.random() * CATEGORIES.length)];
            const randIdx = Math.floor(Math.random() * randCat.tracks.length);
            selectTrack(randCat.id, randIdx, state.isPlaying);
            return;
        }
        const nextIdx = state.trackIndex + 1;
        if (nextIdx < cat.tracks.length) {
            selectTrack(cat.id, nextIdx, state.isPlaying);
        } else {
            const catIdx = CATEGORIES.findIndex((c) => c.id === cat.id);
            const nextCat = CATEGORIES[(catIdx + 1) % CATEGORIES.length];
            selectTrack(nextCat.id, 0, state.isPlaying);
        }
    }

    function prevTrack() {
        const cat = getCategory();
        if (state.trackIndex > 0) {
            selectTrack(cat.id, state.trackIndex - 1, state.isPlaying);
        } else {
            const catIdx = CATEGORIES.findIndex((c) => c.id === cat.id);
            const prevCat = CATEGORIES[(catIdx - 1 + CATEGORIES.length) % CATEGORIES.length];
            selectTrack(prevCat.id, prevCat.tracks.length - 1, state.isPlaying);
        }
    }

    function setVolume(val) {
        state.volume = Math.min(1, Math.max(0, Number(val)));
        if (state.volume > 0) state.muted = false;
        savePrefs();
        if (state.isPlaying && !state.isDucked) {
            rampVolume(state.volume, 0.15);
        }
        renderUI();
    }

    function toggleMute() {
        state.muted = !state.muted;
        savePrefs();
        rampVolume(getEffectiveVolume(), 0.2);
        renderUI();
    }

    // Automatic Ducking API called by TATHASTHU during Listening / Thinking / Speaking
    function duckForVoice(reason = "voice") {
        state.duckReasons.add(reason);
        if (!state.isDucked) {
            state.isDucked = true;
            if (state.isPlaying) {
                rampVolume(0, 0.2);
            }
            renderUI();
        }
    }

    function restoreAfterVoice(reason) {
        if (reason) state.duckReasons.delete(reason);
        else state.duckReasons.clear();

        if (state.duckReasons.size === 0 && state.isDucked) {
            state.isDucked = false;
            if (state.isPlaying && !state.muted) {
                rampVolume(state.volume, 0.65);
            }
            renderUI();
        }
    }

    // ==================== COMPACT FLOATING UI ====================

    const root = document.createElement("div");
    root.className = "ltm-root";
    root.id = "lifeTrackerMusicRoot";
    root.innerHTML = `
        <button type="button" id="ltmFab" class="ltm-fab" aria-label="Open Background Focus Music Player" title="Focus & Relaxing Music">
            <span class="ltm-eq-bars" aria-hidden="true"><span></span><span></span><span></span></span>
            <span id="ltmFabLabel" class="ltm-fab-label">Focus Music</span>
        </button>

        <section id="ltmPanel" class="ltm-panel" role="dialog" aria-label="Background Music Player">
            <header class="ltm-header">
                <div class="ltm-header-title">
                    <strong>🎵 Focus & Calm Music</strong>
                    <small>10 categories • Auto-ducks for TATHASTHU</small>
                </div>
                <button type="button" id="ltmCloseBtn" class="ltm-close-btn" aria-label="Close music player">✕</button>
            </header>

            <div id="ltmDuckBadge" class="ltm-duck-badge">🔇 Paused automatically while TATHASTHU is active</div>

            <div class="ltm-now-playing">
                <div id="ltmTrackTitle" class="ltm-track-title">Midnight Study Beats</div>
                <div id="ltmTrackCat" class="ltm-track-cat">🎧 Lo-Fi Focus</div>

                <div class="ltm-controls">
                    <button type="button" id="ltmShuffleBtn" class="ltm-ctrl-btn" title="Shuffle">🔀</button>
                    <button type="button" id="ltmPrevBtn" class="ltm-ctrl-btn" title="Previous Track">⏮</button>
                    <button type="button" id="ltmPlayBtn" class="ltm-play-btn" title="Play / Pause">▶</button>
                    <button type="button" id="ltmNextBtn" class="ltm-ctrl-btn" title="Next Track">⏭</button>
                    <button type="button" id="ltmLoopBtn" class="ltm-ctrl-btn" title="Loop">🔁</button>
                </div>

                <div class="ltm-volume-row">
                    <button type="button" id="ltmMuteBtn" class="ltm-ctrl-btn" style="width:32px;height:32px;" title="Mute / Unmute">🔊</button>
                    <input type="range" id="ltmVolSlider" min="0" max="100" value="45" aria-label="Music volume">
                    <span id="ltmVolVal" class="ltm-vol-val">45%</span>
                </div>
            </div>

            <div class="ltm-browser">
                <select id="ltmCatSelect" class="ltm-cat-select" aria-label="Music category"></select>
                <div id="ltmPlaylist" class="ltm-playlist"></div>
            </div>
        </section>
    `;

    document.body.appendChild(root);

    const els = {
        fab: document.getElementById("ltmFab"),
        fabLabel: document.getElementById("ltmFabLabel"),
        panel: document.getElementById("ltmPanel"),
        closeBtn: document.getElementById("ltmCloseBtn"),
        duckBadge: document.getElementById("ltmDuckBadge"),
        trackTitle: document.getElementById("ltmTrackTitle"),
        trackCat: document.getElementById("ltmTrackCat"),
        shuffleBtn: document.getElementById("ltmShuffleBtn"),
        prevBtn: document.getElementById("ltmPrevBtn"),
        playBtn: document.getElementById("ltmPlayBtn"),
        nextBtn: document.getElementById("ltmNextBtn"),
        loopBtn: document.getElementById("ltmLoopBtn"),
        muteBtn: document.getElementById("ltmMuteBtn"),
        volSlider: document.getElementById("ltmVolSlider"),
        volVal: document.getElementById("ltmVolVal"),
        catSelect: document.getElementById("ltmCatSelect"),
        playlist: document.getElementById("ltmPlaylist")
    };

    // Populate category dropdown
    CATEGORIES.forEach((cat) => {
        const opt = document.createElement("option");
        opt.value = cat.id;
        opt.textContent = `${cat.icon} ${cat.name}`;
        els.catSelect.appendChild(opt);
    });

    function renderUI() {
        const cat = getCategory();
        const track = getTrack();

        els.fab.classList.toggle("playing", state.isPlaying && !state.muted);
        els.fab.classList.toggle("ducked", state.isPlaying && state.isDucked);
        els.fabLabel.textContent = state.isPlaying
            ? (state.isDucked ? "Ducked for AI" : track.title)
            : "Focus Music";

        els.duckBadge.classList.toggle("visible", state.isPlaying && state.isDucked);
        els.trackTitle.textContent = track.title;
        els.trackCat.textContent = `${cat.icon} ${cat.name} • ${track.subtitle}`;
        els.playBtn.textContent = state.isPlaying ? "⏸" : "▶";
        els.shuffleBtn.classList.toggle("active", state.shuffle);
        els.loopBtn.classList.toggle("active", state.loop);
        els.muteBtn.textContent = state.muted || state.volume === 0 ? "🔇" : "🔊";
        els.volSlider.value = String(Math.round(state.volume * 100));
        els.volVal.textContent = `${Math.round(state.volume * 100)}%`;
        els.catSelect.value = cat.id;

        els.playlist.innerHTML = "";
        cat.tracks.forEach((t, idx) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `ltm-track-item${idx === state.trackIndex ? " active" : ""}`;
            btn.innerHTML = `
                <div>
                    <div style="font-weight:700;">${t.title}</div>
                    <small>${t.subtitle}</small>
                </div>
                <span>${idx === state.trackIndex && state.isPlaying ? "🔊" : "▶"}</span>
            `;
            btn.addEventListener("click", () => selectTrack(cat.id, idx, true));
            els.playlist.appendChild(btn);
        });
    }

    function openPanel(show) {
        state.panelOpen = show !== undefined ? Boolean(show) : !state.panelOpen;
        els.panel.classList.toggle("open", state.panelOpen);
    }

    els.fab.addEventListener("click", () => openPanel());
    els.closeBtn.addEventListener("click", () => openPanel(false));
    els.playBtn.addEventListener("click", togglePlay);
    els.nextBtn.addEventListener("click", nextTrack);
    els.prevBtn.addEventListener("click", prevTrack);
    els.muteBtn.addEventListener("click", toggleMute);
    els.loopBtn.addEventListener("click", () => { state.loop = !state.loop; savePrefs(); renderUI(); });
    els.shuffleBtn.addEventListener("click", () => { state.shuffle = !state.shuffle; savePrefs(); renderUI(); });
    els.volSlider.addEventListener("input", () => setVolume(Number(els.volSlider.value) / 100));
    els.catSelect.addEventListener("change", () => selectTrack(els.catSelect.value, 0, state.isPlaying));

    renderUI();

    window.lifeTrackerMusic = {
        categories: CATEGORIES.map((c) => ({ id: c.id, name: c.name, trackCount: c.tracks.length })),
        play,
        pause,
        togglePlay,
        nextTrack,
        prevTrack,
        selectCategory(catId) { selectTrack(catId, 0, true); },
        setVolume,
        toggleMute,
        openPanel,
        duckForVoice,
        restoreAfterVoice,
        getState() {
            return {
                categoryId: state.categoryId,
                trackIndex: state.trackIndex,
                trackTitle: getTrack().title,
                isPlaying: state.isPlaying,
                isDucked: state.isDucked,
                volume: state.volume,
                muted: state.muted,
                loop: state.loop,
                shuffle: state.shuffle
            };
        }
    };
})();
