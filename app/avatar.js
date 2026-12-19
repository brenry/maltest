// Mallory's live face. Draws her real stream frame and, on top of it, mouth and eyelid patches taken from other real frames
// of the same clip, cross-faded so she talks, blinks and settles back into her smile.
//
// createAvatar(canvas, { packUrl }) -> { ready, speak(env, clock, mood), stopSpeaking(), mouthAt(env, t) }
//   env   loudness of the spoken line, one hex digit (0-f) per 20 ms
//   clock function returning the playback time of that line in seconds

const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; });

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound, since lips move before the voice. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  const x = v(a) * (1 - f) + v(a + 1) * f;
  return Math.pow(x, 0.75);
}

export function createAvatar(canvas, { packUrl }) {
  const ctx = canvas.getContext('2d');
  let man, stage, mouthAtlas, eyeAtlas, ladder = [];
  let line = null, open = 0, vel = 0, blink = 0, blinkT = 2.5, blinkPhase = -1, last = 0, mood = 'smile';

  const ready = (async () => {
    man = await fetch(packUrl + 'manifest.json').then((r) => r.json());
    [stage, mouthAtlas, eyeAtlas] = await Promise.all([img(packUrl + man.stage.image), img(packUrl + man.mouth.atlas), img(packUrl + man.eyes.atlas)]);
    // mouth shapes from closed to open, by how far her lips are apart in each real frame; the first one is her resting smile
    ladder = man.mouth.ex.map((e, i) => ({ i, open: e.open })).filter((e) => e.i === 0 || e.open > 0.015).sort((a, b) => a.open - b.open);
    requestAnimationFrame(frame);
  })();

  const k = () => man.stage.scale, ox = () => man.stage.offset[0], oy = () => man.stage.offset[1];

  function drawMouth(idx, alpha) {
    if (idx === 0 || alpha <= 0.004) return;                    // shape 0 is already in the picture
    const m = man.mouth, [cw, ch] = m.cell, [rx, ry] = m.rect;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(mouthAtlas, (idx % m.cols) * cw, Math.floor(idx / m.cols) * ch, cw, ch, ox() + rx * k(), oy() + ry * k(), cw * k(), ch * k());
    ctx.globalAlpha = 1;
  }
  function drawEyes(alpha) {
    if (alpha <= 0.004) return;
    const e = man.eyes, [cw, ch] = e.cell;
    ctx.globalAlpha = Math.min(1, alpha);
    e.rects.forEach((r, n) => ctx.drawImage(eyeAtlas, n * cw, 0, r[2], r[3], ox() + r[0] * k(), oy() + r[1] * k(), r[2] * k(), r[3] * k()));
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now;
    // mouth: a springy follower, so lips neither snap nor lag
    let target = 0;
    if (line) target = Math.min(1, mouthAt(line.env, line.clock()) * (mood === 'soft' ? 0.62 : 0.74));
    const w = target > open ? 38 : 24;
    vel += (w * w * (target - open) - 2 * w * vel) * dt; open = Math.max(0, Math.min(1, open + vel * dt));
    // blink: every few seconds, 60 ms down, 60 ms shut, 110 ms up
    blinkT -= dt;
    if (blinkT <= 0 && blinkPhase < 0) { blinkPhase = 0; blinkT = 2.2 + Math.random() * 3.8; }
    if (blinkPhase >= 0) {
      blinkPhase += dt;
      blink = blinkPhase < 0.06 ? blinkPhase / 0.06 : blinkPhase < 0.12 ? 1 : Math.max(0, 1 - (blinkPhase - 0.12) / 0.11);
      if (blinkPhase > 0.23) { blinkPhase = -1; blink = 0; }
    }
    ctx.drawImage(stage, 0, 0, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height);
    const p = open * (ladder.length - 1), a = Math.min(ladder.length - 2, Math.floor(p)), f = p - a;
    if (ladder.length > 1) { drawMouth(ladder[a].i, 1); drawMouth(ladder[a + 1].i, f); }
    drawEyes(blink);
    requestAnimationFrame(frame);
  }

  return {
    ready, mouthAt,
    speak(env, clock, m = 'smile') { line = { env, clock }; mood = m; },
    stopSpeaking() { line = null; },
  };
}
