// Mallory's live face. Her real stream frame is the picture; mouth shapes come from other real frames of the same clip.
// On top of that the whole picture is gently moved on the graphics card so she is never still: her head drifts and nods,
// she breathes, her eyelids close for real blinks, her brows lift on stressed words and her smile deepens when she is happy.
// Nothing is invented: every pixel on screen is a pixel of the real frames, only moved.
//
// createAvatar(canvas, { packUrl }) -> { ready, speak(env, clock, mood), stopSpeaking(), mouthAt(env, t), pose(overrides) }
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

// Face geometry of the base frame, in stage pixels (measured by the face tracker on the real frame).
const FACE = {
  axis: -0.21,                                   // her head is tilted: angle of the line through both eyes
  eyes: [[974, 317, 27, 8.5], [1092, 292, 25, 8.5]],   // centre x, y, half-width, half-height of each eye opening
  brows: [[962, 281], [1096, 250]],
  corners: [[1015, 431], [1110, 410]],           // mouth corners
  head: [1045, 340, 155, 205], pivot: [1075, 520],
  chest: [950, 720, 230, 260],
};

const VERT = 'attribute vec2 a; varying vec2 v; void main(){ v = vec2(a.x * .5 + .5, .5 - a.y * .5); gl_Position = vec4(a, 0., 1.); }';
const FRAG = `precision highp float;
uniform sampler2D T; uniform vec2 R; uniform vec4 H; uniform float B, BL, SM, BR;
varying vec2 v;
const vec2 AX = vec2(${Math.cos(FACE.axis).toFixed(4)}, ${Math.sin(FACE.axis).toFixed(4)});
const vec2 UP = vec2(AX.y, -AX.x);
float ell(vec2 p, vec4 e) { return length((p - e.xy) / e.zw); }
// keeps the microphone and its arm still: they stand in front of her and must not follow her head or chest
float mic(vec2 p) { return 1. - smoothstep(1130., 1230., p.x) * smoothstep(420., 500., p.y); }
// eyelid: the skin just above the eye is stretched down over the opening, so the lash line travels to the lower lid
vec2 lid(vec2 q, vec4 e) {
  vec2 d = q - e.xy; float x = dot(d, AX), y = dot(d, UP);
  float o = e.w * sqrt(max(0., 1. - (x * x) / (e.z * e.z)));
  float top = o + 15., edge = mix(o, -o * .85, BL);
  if (y < edge || y > top || o <= 0.) return q;
  float src = o + (y - edge) * 15. / (top - edge);
  return q + UP * (src - y);
}
vec2 push(vec2 q, vec2 c, vec2 s, vec2 by) { vec2 d = q - c; vec2 l = vec2(dot(d, AX), dot(d, UP)) / s; return q - by * exp(-dot(l, l)); }
void main() {
  vec2 p = v * R;
  float m = mic(p);
  // breathing: the chest rises and falls
  p.y += (1. - smoothstep(.5, 1., ell(p, vec4(${FACE.chest}.)))) * m * B * 2.2;
  // head: drift, nod, tilt and a breath of zoom, fading out into neck and hair
  float w = (1. - smoothstep(.8, 1.5, ell(p, vec4(${FACE.head}.)))) * m;
  vec2 r = p - vec2(${FACE.pivot}.);
  vec2 q = p - w * (H.xy + H.z * vec2(-r.y, r.x) + H.w * (p - vec2(${FACE.head[0]}., ${FACE.head[1]}.)));
  // smile: mouth corners up and out; brows: lifted on stressed words
  q = push(q, vec2(${FACE.corners[0]}.), vec2(26.), (UP * 3.6 - AX * 2.6) * SM);
  q = push(q, vec2(${FACE.corners[1]}.), vec2(26.), (UP * 3.6 + AX * 2.6) * SM);
  q = push(q, vec2(${FACE.brows[0]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = push(q, vec2(${FACE.brows[1]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = lid(q, vec4(${FACE.eyes[0].map((n) => n.toFixed(1))}));
  q = lid(q, vec4(${FACE.eyes[1].map((n) => n.toFixed(1))}));
  gl_FragColor = texture2D(T, q / R);
}`;

// smooth wandering value in -1..1: a few slow sine waves that never line up
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;

export function createAvatar(canvas, { packUrl }) {
  const W = canvas.width, Hh = canvas.height;
  const comp = document.createElement('canvas'); comp.width = W; comp.height = Hh;
  const ctx = comp.getContext('2d');
  const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.35 : 1;
  let gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false }), U = null, flat = null;
  if (gl) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(pr); gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
    U = Object.fromEntries(['R', 'H', 'B', 'BL', 'SM', 'BR'].map((n) => [n, gl.getUniformLocation(pr, n)]));
    gl.uniform2f(U.R, W, Hh); gl.viewport(0, 0, W, Hh);
  } else flat = canvas.getContext('2d');             // no graphics card access: still talks, but does not move

  let man, stage, mouthAtlas, ladder = [];
  let line = null, open = 0, vel = 0, mood = 'smile', last = 0, t = 0, forced = {};
  let blink = 0, blinkT = 1.8, blinkPhase = -1, blinkAgain = false;
  let energy = 0, prevLoud = 0, brow = 0, smile = 0.35, nod = 0, nodVel = 0, lean = 0;

  const ready = (async () => {
    man = await fetch(packUrl + 'manifest.json').then((r) => r.json());
    [stage, mouthAtlas] = await Promise.all([img(packUrl + man.stage.image), img(packUrl + man.mouth.atlas)]);
    // mouth shapes from closed to open, by how far her lips are apart in each real frame; the first one is her resting smile
    ladder = man.mouth.ex.map((e, i) => ({ i, open: e.open })).filter((e) => e.i === 0 || e.open > 0.015).sort((a, b) => a.open - b.open);
    requestAnimationFrame(frame);
  })();

  function drawMouth(idx, alpha) {
    if (idx === 0 || alpha <= 0.004) return;                    // shape 0 is already in the picture
    const m = man.mouth, [cw, ch] = m.cell, [rx, ry] = m.rect, k = man.stage.scale, [ox, oy] = man.stage.offset;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(mouthAtlas, (idx % m.cols) * cw, Math.floor(idx / m.cols) * ch, cw, ch, ox + rx * k, oy + ry * k, cw * k, ch * k);
    ctx.globalAlpha = 1;
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016); last = now; t += dt;
    // voice loudness right now
    const loud = line ? mouthAt(line.env, line.clock()) : 0;
    // mouth: a springy follower, so lips neither snap nor lag
    const target = Math.min(1, loud * (mood === 'soft' ? 0.62 : 0.74));
    const w = target > open ? 38 : 24;
    vel += (w * w * (target - open) - 2 * w * vel) * dt; open = Math.max(0, Math.min(1, open + vel * dt));

    // how animated she is: rises while she talks, settles when she listens
    energy += ((line ? 1 : 0) - energy) * Math.min(1, dt * 2.5);
    // stressed syllables (a sudden rise in loudness) lift her brows and start a small nod
    const rise = loud - prevLoud; prevLoud = loud;
    if (rise > 0.16 && loud > 0.55) { brow = Math.min(1, brow + 0.55); nodVel += 26; }
    brow = Math.max(0, brow - dt * 2.4);
    nodVel += (-90 * nod - 11 * nodVel) * dt; nod += nodVel * dt;
    // smile: always a little there, deeper while she talks happily, and it lingers after a line
    const wantSmile = (line ? (mood === 'soft' ? 0.45 : 0.75) : 0.4) + 0.18 * wander(t, 0.23, 0.11, 0.37);
    smile += (wantSmile - smile) * Math.min(1, dt * 1.6);
    // now and then she leans her head to the other side for a few seconds
    lean += (Math.sin(t * 0.13 + 2) > 0.55 ? 1 : 0) * dt * 0.8 - lean * dt * 0.5;

    // blink: every few seconds, sometimes twice in a row; 70 ms down, 50 ms shut, 130 ms up
    blinkT -= dt;
    if (blinkT <= 0 && blinkPhase < 0) { blinkPhase = 0; blinkAgain = Math.random() < 0.18; blinkT = 2 + Math.random() * 4; }
    if (blinkPhase >= 0) {
      blinkPhase += dt;
      blink = blinkPhase < 0.07 ? blinkPhase / 0.07 : blinkPhase < 0.12 ? 1 : Math.max(0, 1 - (blinkPhase - 0.12) / 0.13);
      if (blinkPhase > 0.25) { blinkPhase = blinkAgain ? 0 : -1; blinkAgain = false; blink = 0; }
    }

    ctx.drawImage(stage, 0, 0, W, Hh, 0, 0, W, Hh);
    const p = open * (ladder.length - 1), a = Math.min(ladder.length - 2, Math.floor(p)), f = p - a;
    if (ladder.length > 1) { drawMouth(ladder[a].i, 1); drawMouth(ladder[a + 1].i, f); }

    if (!gl) { flat.drawImage(comp, 0, 0); requestAnimationFrame(frame); return; }
    const live = (0.55 + 0.45 * energy) * calm, breath = Math.sin(t * 1.45);
    const pose = {
      x: (wander(t, 0.31, 0.47, 0.83) * 4.2 + lean * 3) * live,
      y: (wander(t + 9, 0.27, 0.53, 0.71) * 2.4 + nod * 1.1 - breath * 0.7) * live,
      rot: (wander(t + 4, 0.19, 0.41, 0.67) * 0.011 + lean * 0.012) * live,
      zoom: (wander(t + 2, 0.15, 0.29, 0.5) * 0.004 + 0.003 * energy) * calm,
      breath: breath * calm, blink: blink * blink * (3 - 2 * blink), smile: Math.max(0, Math.min(1, smile)), brow: brow * calm, ...forced,
    };
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, comp);
    gl.uniform4f(U.H, pose.x, pose.y, pose.rot, pose.zoom);
    gl.uniform1f(U.B, pose.breath); gl.uniform1f(U.BL, pose.blink); gl.uniform1f(U.SM, pose.smile); gl.uniform1f(U.BR, pose.brow);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    requestAnimationFrame(frame);
  }

  return {
    ready, mouthAt, moving: !!gl,
    speak(env, clock, m = 'smile') { line = { env, clock }; mood = m; if (blinkPhase < 0 && blinkT > 0.4) blinkT = 0.12; },
    stopSpeaking() { line = null; },
    /** hold parts of her pose at fixed values (for checking); pose() with nothing releases them */
    pose(o = {}) { forced = o; },
  };
}
