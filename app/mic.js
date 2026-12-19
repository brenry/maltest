// Mallory's ears. Hands-free and full duplex: after one permission prompt the page listens all the time, restarts itself
// whenever the browser's speech recognition stops, and lets the visitor talk over her (barge-in).
//
// Two things run side by side:
//   1. the browser's speech recognition, which turns speech into text;
//   2. a voice detector on an echo-cancelled microphone stream, which knows the moment the VISITOR starts speaking even
//      while Mallory's own voice is coming out of the speakers.
//
// Her own voice in the microphone: echo cancellation is asked for, but phones and loud speakers leak anyway. So the detector
// also LEARNS how loud her voice arrives at the microphone. Every recorded line comes with its loudness curve (50 values a
// second), so the page knows how loud she is at each moment; the detector keeps, for each of her 16 loudness steps, the
// microphone level it usually sees then, and only counts sound clearly above that as the visitor. The first two seconds she
// ever speaks are used to learn this and cannot be interrupted by sound alone.
//
// createMic({ onHeard(text), onInterim(text), onState(kind, text), onBargeIn(), talking() -> { on, text, startedAt, endedAt, env, at } })
//   env = the line's loudness curve (hex digits, 50 per second), at = seconds into the line (both optional)
//   -> { supported, start(), toggleMute(), muted(), debug }

const norm = (s) => s.toLowerCase().replace(/[’`']/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** True when what was heard is mostly a stretch of the line Mallory is saying: her own voice picked up from the speakers.
 *  Runs of words are compared, not loose words, so "are you real" is not mistaken for her "I'm not the real Mallory". */
export function isEcho(heard, line) {
  const h = norm(heard).split(' ').filter(Boolean); if (!h.length || !line) return false;
  const l = norm(line).split(' ');
  if (h.length === 1) return h[0].length > 3 && l.includes(h[0]);
  const pairs = new Set(); for (let i = 0; i + 1 < l.length; i++) pairs.add(l[i] + ' ' + l[i + 1]);
  let hit = 0; for (let i = 0; i + 1 < h.length; i++) if (pairs.has(h[i] + ' ' + h[i + 1])) hit++;
  return hit / (h.length - 1) >= 0.5;
}

export function createMic({ onHeard, onInterim, onState, onBargeIn, talking }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const supported = !!SR;
  let rec = null, running = false, wanted = false, muted = false, fatal = '';
  let backoff = 250, startedAt = 0, askedAt = 0, restartTimer = 0, netErrors = 0, restarts = 0;
  let stream = null, ac = null, analyser = null, bins = null, vadTimer = 0;
  let floor = 0.02, held = 0, voiceAt = -1e9, bargedAt = -1e9, level = 0;
  const echo = new Float32Array(16); let echoSeen = 0, echoNeed = 0;   // learned microphone level for each loudness step of her voice

  const now = () => performance.now();
  const show = () => {
    if (fatal) return;
    if (muted) return onState('muted', 'Microphone is off. Press Mic to turn it back on.');
    const t = talking();
    onState('listening', t.on ? 'Listening… just talk over her.' : 'Listening…');
  };
  const fail = (kind, text) => { fatal = kind; wanted = false; stopRec(); onState(kind, text); };

  // ---- voice detector on the echo-cancelled stream ------------------------------------------------------------------
  async function openStream() {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    ac = new (window.AudioContext || window.webkitAudioContext)();
    analyser = ac.createAnalyser(); analyser.fftSize = 1024; analyser.smoothingTimeConstant = 0.2;
    ac.createMediaStreamSource(stream).connect(analyser);
    bins = new Uint8Array(analyser.frequencyBinCount);
    const hz = ac.sampleRate / analyser.fftSize, lo = Math.max(1, Math.round(300 / hz)), hi = Math.min(bins.length - 1, Math.round(3400 / hz));
    clearInterval(vadTimer);
    vadTimer = setInterval(() => {                      // a timer, not animation frames: it must keep running in a hidden tab
      if (!analyser || muted) return;
      analyser.getByteFrequencyData(bins);
      let s = 0; for (let i = lo; i <= hi; i++) s += bins[i]; level = s / ((hi - lo + 1) * 255);   // speech-band energy 0..1
      const t = talking();
      // the first moments of a line belong to her: the tail of the visitor's own sentence must not cut off her answer
      const fresh = t.on && now() - t.startedAt < 700; if (fresh) held = 0;
      let need = Math.max(0.06, floor * (t.on ? 3.2 : 2.4) + 0.03);   // stricter while she talks: echo leftovers are not the visitor
      let learning = false;
      if (t.on && t.env) {
        const i = Math.floor((t.at || 0) * 50); let q = 0;               // the loudest she was in the last 160 ms (speaker delay, the room)
        for (let k = Math.max(0, i - 7); k <= i + 1 && k < t.env.length; k++) q = Math.max(q, parseInt(t.env[k], 16) || 0);
        let known = 0; for (let b = 0; b <= q; b++) known = Math.max(known, echo[b]);
        learning = echoSeen < 40; echoSeen++;
        echoNeed = known + 0.05; if (!learning) need = Math.max(need, echoNeed);
        // learn: fast at first, then gently when it is quiet enough to be only her, and very slowly upward (the volume was turned up)
        echo[q] += (level - echo[q]) * (learning ? 0.5 : level <= need ? 0.1 : 0.01);
      }
      if (level > need && !fresh && !learning) held += 50; else { held = 0; if (!t.on || !t.env) floor += (level - floor) * (level < floor ? 0.3 : 0.02); else if (level < floor) floor += (level - floor) * 0.3; }
      if (held >= 200) {
        voiceAt = now();
        if (t.on && now() - bargedAt > 800) { bargedAt = now(); onBargeIn(); show(); }
      }
    }, 50);
  }
  function closeStream() {
    clearInterval(vadTimer); if (stream) stream.getTracks().forEach((t) => t.stop()); if (ac) ac.close().catch(() => {});
    stream = ac = analyser = null;
  }

  // ---- speech recognition that never stays stopped -------------------------------------------------------------------
  function accept(text, final) {
    const t = talking(), sinceLine = now() - t.endedAt;
    const duringHer = t.on || sinceLine < 700;
    if (duringHer || sinceLine < 3500) { if (isEcho(text, t.text)) return false; }                  // her own words coming back
    if (duringHer && analyser && now() - voiceAt > 3000) return false;                               // nobody near the mic spoke
    if (t.on && (!analyser || final) && now() - bargedAt > 800) { bargedAt = now(); onBargeIn(); }   // no detector: text is the cue
    return true;
  }
  function startRec() {
    clearTimeout(restartTimer);
    if (!wanted || muted || fatal || rec) return;        // one recogniser at a time, even before it reports that it started
    askedAt = now(); rec = new SR(); rec.lang = 'en-US'; rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 1;
    const mine = rec;
    rec.onstart = () => { running = true; startedAt = now(); show(); };
    rec.onresult = (e) => {
      netErrors = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i], text = r[0].transcript.trim(); if (!text) continue;
        if (!accept(text, r.isFinal)) continue;
        if (r.isFinal) { onState('heard', 'Heard: ' + text); onHeard(text); } else { onState('heard', 'Heard: ' + text + '…'); onInterim && onInterim(text); }
      }
    };
    rec.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed')
        return fail('blocked', 'The microphone is blocked for this page. Click the lock or microphone icon in the address bar, allow the microphone, then reload. Typing still works.');
      if (e.error === 'audio-capture') {
        // some phones cannot share the microphone between the detector and recognition: give it up and go on without
        if (stream) { closeStream(); return; }
        return fail('nomic', 'No microphone was found. Plug one in and reload, or just type.');
      }
      if (e.error === 'network' && ++netErrors >= 3) onState('trouble', 'Speech recognition cannot reach its service right now. Still trying; typing works.');
      // no-speech, aborted, network and the rest: onend follows and restarts
    };
    rec.onend = () => {
      if (rec !== mine) return;
      running = false; rec = null;
      if (!wanted || muted || fatal) return;
      backoff = now() - askedAt < 1500 ? Math.min(4000, backoff * 2) : 250;      // died at once: wait longer, so it cannot spin
      restarts++; restartTimer = setTimeout(startRec, backoff);
    };
    try { rec.start(); } catch (err) { running = false; rec = null; restartTimer = setTimeout(startRec, 1000); }
  }
  function stopRec() { clearTimeout(restartTimer); if (rec) { const r = rec; rec = null; running = false; try { r.abort(); } catch (e) { /* already stopped */ } } }

  // the tab came back, or something stopped it without telling us
  const revive = () => {
    if (ac && ac.state === 'suspended') ac.resume().catch(() => {});
    if (!wanted || muted || fatal || running) return;
    if (rec && now() - askedAt > 6000) stopRec();         // asked to start long ago and never did: throw it away
    if (!rec) { backoff = 250; startRec(); }
  };
  for (const ev of ['visibilitychange', 'focus', 'pageshow', 'online']) (ev === 'visibilitychange' ? document : window).addEventListener(ev, revive);
  setInterval(revive, 5000);

  return {
    supported,
    /** Call from a click. Asks for the microphone once, then listens for good. */
    async start() {
      if (!supported)
        return fail('unsupported', 'This browser cannot listen: it has no speech recognition. Use Chrome, Edge or Safari to talk to her (Firefox cannot). Typing works everywhere.');
      onState('asking', 'Allow the microphone to talk to her hands-free…');
      try { await openStream(); } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError'))
          return fail('blocked', 'The microphone is blocked for this page. Click the lock or microphone icon in the address bar, allow the microphone, then reload. Typing still works.');
        if (err && (err.name === 'NotFoundError' || err.name === 'OverconstrainedError'))
          return fail('nomic', 'No microphone was found. Plug one in and reload, or just type.');
        stream = null;                                   // detector unavailable: recognition alone still works
      }
      wanted = true; startRec();
    },
    toggleMute() {
      if (fatal || !supported) return muted;
      muted = !muted;
      if (stream) stream.getTracks().forEach((t) => { t.enabled = !muted; });
      if (muted) { stopRec(); show(); } else { wanted = true; backoff = 250; startRec(); show(); }
      return muted;
    },
    muted: () => muted,
    refresh: show,
    debug: () => ({ running, wanted, muted, fatal, restarts, backoff, level: +level.toFixed(3), floor: +floor.toFixed(3), detector: !!analyser, echo: +Math.max(...echo).toFixed(3), echoNeed: +echoNeed.toFixed(3), echoSeen }),
  };
}
