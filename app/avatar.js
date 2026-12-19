// Mallory's live face. Her real stream frame is the picture; mouth shapes come from other real frames of the same clip.
// On top of that the whole picture is gently moved on the graphics card so she is never still: her head drifts and nods,
// she breathes, her eyelids close for real blinks, her brows lift on stressed words and her smile deepens when she is happy.
// The picture also has depth (pack/depth.webp, measured from the same frame by a depth model): a small camera move shifts
// the microphone more than her and her more than the room, she turns her head and eyes toward the visitor's pointer with
// human timing and looks back into the camera when she talks.
// Nothing is invented: every pixel on screen is a pixel of the real frames, only moved (room lights also dim and brighten a little).
//
// createAvatar(canvas, { packUrl }) -> { ready, speak(env, clock, mood), stopSpeaking(), mouthAt(env, t), pose(overrides), lookAt(x, y, seconds), moving }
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
  iris: [[972, 317], [1090, 291]],
  brows: [[962, 281], [1096, 250]],
  corners: [[1015, 431], [1110, 410]],           // mouth corners
  cheeks: [[972, 392], [1130, 360]],
  head: [1045, 340, 155, 205], pivot: [1075, 520],
  chest: [950, 720, 230, 260], shoulders: [985, 760, 470, 330],
  hair: [848, 505, 80, 100],                     // the lock of hair that hangs in front of her shoulder
};
const STAGE_H = 1080;                            // the depth pack covers the whole 1920x1080 frame, the canvas shows its top 960 rows

const VERT = 'attribute vec2 a; varying vec2 v; void main(){ v = vec2(a.x * .5 + .5, .5 - a.y * .5); gl_Position = vec4(a, 0., 1.); }';
const FRAG = `precision highp float;
uniform sampler2D T, D; uniform vec2 R, C, Y, G, FL; uniform vec4 H; uniform float B, BL, SM, BR, HS, DK;
varying vec2 v;
const vec2 AX = vec2(${Math.cos(FACE.axis).toFixed(4)}, ${Math.sin(FACE.axis).toFixed(4)});
const vec2 UP = vec2(AX.y, -AX.x);
float ell(vec2 p, vec4 e) { return length((p - e.xy) / e.zw); }
// the depth pack: four grey maps in a 2x2 grid, each covering the whole stage
float cell(vec2 p, vec2 o) { return texture2D(D, (clamp(p / vec2(R.x, ${STAGE_H}.), .002, .998) + o) * .5).r; }
// 0 = her face (stays put), below = the room behind her, above = nearer; the arm of the microphone is held back so it never swings wide
float scene(vec2 p) { return min(mix(.5, cell(p, vec2(0., 0.)), DK) * 2. - 1., .62); }
float relief(vec2 p) { return cell(p, vec2(1., 0.)) * DK; }            // 0 at the outline of her head, 1 at her nose
float body(vec2 p) { return mix(1., cell(p, vec2(0., 1.)), DK); }
// the microphone and its arm stand in front of her and must not follow her head or chest
float mic(vec2 p) { return mix(smoothstep(1130., 1230., p.x) * smoothstep(420., 500., p.y), cell(p, vec2(1., 1.)), DK); }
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
  vec2 o = v * R;
  // camera parallax: near things shift more than far things. Solved backwards in three steps so edges stretch instead of tearing;
  // it fades out at the picture border so nothing is pulled in from outside the frame.
  vec2 border = min(o, R - o);
  vec2 cam = C * smoothstep(0., 70., min(border.x, border.y));
  vec2 p = o;
  p = o - cam * scene(p);
  p = o - cam * scene(p);
  p = o - cam * scene(p);
  float m = 1. - mic(p), bd = body(p), rl = relief(p) * m;
  // breathing: the chest rises and falls, the shoulders a little with it
  p.y += ((1. - smoothstep(.5, 1., ell(p, vec4(${FACE.chest}.)))) * 2.2 + (1. - smoothstep(.45, 1., ell(p, vec4(${FACE.shoulders}.)))) * .9 * DK) * m * bd * B;
  // head: drift, nod, tilt and a breath of zoom, fading out into neck and hair
  float w = (1. - smoothstep(.8, 1.5, ell(p, vec4(${FACE.head}.)))) * m;
  vec2 r = p - vec2(${FACE.pivot}.);
  vec2 q = p - w * (H.xy + H.z * vec2(-r.y, r.x) + H.w * (p - vec2(${FACE.head[0]}., ${FACE.head[1]}.)));
  // head turn: the nose travels further than the cheeks, the cheeks further than the outline of her hair
  q -= Y * rl;
  // the hanging lock of hair swings a little at its tip
  q.x -= HS * (1. - smoothstep(.35, 1., ell(p, vec4(${FACE.hair}.)))) * smoothstep(${FACE.hair[1] - 90}., ${FACE.hair[1] + 60}., p.y) * m * bd;
  // smile: mouth corners up and out, cheeks rise with it; brows: lifted on stressed words
  q = push(q, vec2(${FACE.corners[0]}.), vec2(26.), (UP * 3.6 - AX * 2.6) * SM);
  q = push(q, vec2(${FACE.corners[1]}.), vec2(26.), (UP * 3.6 + AX * 2.6) * SM);
  q = push(q, vec2(${FACE.cheeks[0]}.), vec2(40., 30.), UP * 1.8 * SM);
  q = push(q, vec2(${FACE.cheeks[1]}.), vec2(40., 30.), UP * 1.8 * SM);
  q = push(q, vec2(${FACE.brows[0]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = push(q, vec2(${FACE.brows[1]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = lid(q, vec4(${FACE.eyes[0].map((n) => n.toFixed(1))}));
  q = lid(q, vec4(${FACE.eyes[1].map((n) => n.toFixed(1))}));
  // gaze: the iris slides a little inside the eye opening
  q = push(q, vec2(${FACE.iris[0]}.), vec2(11., 6.5), (AX * G.x - UP * G.y) * (1. - BL));
  q = push(q, vec2(${FACE.iris[1]}.), vec2(11., 6.5), (AX * G.x - UP * G.y) * (1. - BL));
  vec3 c = texture2D(T, q / R).rgb;
  // room lights: the LED strip on the wall and the computer's blue light are never perfectly steady
  float room = (1. - bd) * m * DK;
  float led = exp(-pow((q.x - 318.) / 190., 2.)) * (1. - smoothstep(520., 660., q.y));
  float pc = 1. - smoothstep(.4, 1., ell(q, vec4(1500., 860., 170., 190.)));
  c *= 1. + (FL.x * led + FL.y * pc) * room;
  gl_FragColor = vec4(c, 1.);
}`;

// smooth wandering value in -1..1: a few slow sine waves that never line up
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);

export function createAvatar(canvas, { packUrl }) {
  const W = canvas.width, Hh = canvas.height;
  const comp = document.createElement('canvas'); comp.width = W; comp.height = Hh;
  const ctx = comp.getContext('2d');
  const still = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const calm = still ? 0.35 : 1;
  let gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false }), U = null, flat = null, texStage = null, texDepth = null;
  if (gl) {
    try {
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
      gl.useProgram(pr);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const a = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
      const tex = (unit) => { const x = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x);
        for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
        return x; };
      texDepth = tex(1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, 1, 1, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, new Uint8Array([128]));
      texStage = tex(0);
      U = Object.fromEntries(['T', 'D', 'R', 'H', 'B', 'BL', 'SM', 'BR', 'C', 'Y', 'G', 'FL', 'HS', 'DK'].map((n) => [n, gl.getUniformLocation(pr, n)]));
      gl.uniform1i(U.T, 0); gl.uniform1i(U.D, 1); gl.uniform1f(U.DK, 0);
      gl.uniform2f(U.R, W, Hh); gl.viewport(0, 0, W, Hh);
    } catch (err) { console.warn('Mallory: moving picture unavailable, showing the flat one.', err); gl = null; }
  }
  if (!gl) flat = canvas.getContext('2d');           // no graphics card access: still talks, but does not move
  // a canvas that was already claimed for WebGL cannot draw flat pictures: swap in a fresh copy of it
  if (!gl && !flat) { const c2 = canvas.cloneNode(); canvas.replaceWith(c2); canvas = c2; flat = c2.getContext('2d'); }

  let man, stage, mouthAtlas, ladder = [];
  let shown = null, line = null, open = 0, vel = 0, mood = 'smile', last = 0, t = 0, forced = {}, drawn = '';
  let blink = 0, blinkT = 1.8, blinkPhase = -1, blinkAgain = false;
  let energy = 0, prevLoud = 0, brow = 0, smile = 0.35, nod = 0, nodVel = 0, lean = 0, hairLag = 0, spoke = -10;

  // ---- where the visitor is: pointer position (or the tilt of a phone), -1..1 across the picture -------------------------------
  const ptr = { x: 0, y: 0, at: -100, on: false, movedAt: -100 };       // on = a pointer is over the page right now
  const tilt = { x: 0, y: 0, bx: null, by: null, on: false };
  const camE = { x: 0, y: 0 };                                          // eased camera offset
  if (gl) {
    const where = (e) => {
      const b = canvas.getBoundingClientRect(); if (!b.width) return;
      const x = clamp((e.clientX - (b.left + b.width / 2)) / (b.width / 2), -1.4, 1.4), y = clamp((e.clientY - (b.top + b.height * 0.36)) / (b.height / 2), -1.4, 1.4);
      if (Math.hypot(x - ptr.x, y - ptr.y) > 0.01) ptr.movedAt = t;
      ptr.x = x; ptr.y = y; ptr.at = t; ptr.on = true;
    };
    addEventListener('pointermove', where, { passive: true }); addEventListener('pointerdown', where, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { ptr.on = false; }); addEventListener('blur', () => { ptr.on = false; });
    // phones: tilting the phone moves the camera. The resting way of holding it is learned slowly, so only changes count.
    const onTilt = (e) => {
      if (e.gamma == null || e.beta == null) return;
      if (tilt.bx == null) { tilt.bx = e.gamma; tilt.by = e.beta; }
      tilt.bx += (e.gamma - tilt.bx) * 0.004; tilt.by += (e.beta - tilt.by) * 0.004;
      tilt.x = clamp((e.gamma - tilt.bx) / 14, -1, 1); tilt.y = clamp((e.beta - tilt.by) / 14, -1, 1); tilt.on = true;
    };
    const DO = window.DeviceOrientationEvent;
    if (DO && !still) {
      if (typeof DO.requestPermission === 'function') {            // iOS asks once, and only from a tap
        addEventListener('pointerdown', () => { DO.requestPermission().then((s) => { if (s === 'granted') addEventListener('deviceorientation', onTilt, { passive: true }); }).catch(() => {}); }, { once: true });
      } else addEventListener('deviceorientation', onTilt, { passive: true });
    }
  }

  // ---- attention: where she looks. Eyes jump first, the head follows a moment later, swings a little too far and settles. ------
  const att = { x: 0, y: 0, until: 0, seenX: 0, seenY: 0, due: -1, dueX: 0, dueY: 0, next: rnd(5, 9), rest: 0 };
  const eye = { x: 0, y: 0, vx: 0, vy: 0 }, head = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, at: 0 };
  function look(x, y, hold) {
    const far = Math.hypot(x - att.x, y - att.y);
    att.x = clamp(x, -1, 1); att.y = clamp(y, -1, 1); att.until = t + hold;
    head.at = t + rnd(0.07, 0.16);                                // the head starts after the eyes
    if (far > 0.55 && blinkPhase < 0 && Math.random() < 0.45) blinkT = 0;   // people often blink on a big change of gaze
  }
  function attend(dt) {
    const talking = !!line;
    if (talking) {                                                 // she talks to the visitor: eyes on the camera
      if (att.x || att.y) { if (att.rest <= 0) att.rest = t + rnd(0.1, 0.25); if (t >= att.rest) { look(0, 0, 0); att.rest = 0; } }
      att.due = -1; att.next = t + rnd(3, 6);
    } else {
      const fresh = ptr.on && t - ptr.movedAt < 0.25, moved = Math.hypot(ptr.x - att.seenX, ptr.y - att.seenY);
      // the pointer went somewhere new: notice it after a human reaction time, then look where it is by then
      if (fresh && moved > 0.22 && att.due < 0 && t - spoke > 0.5) att.due = t + rnd(0.2, 0.42);
      if (att.due >= 0 && t >= att.due) {
        att.due = -1;
        if (ptr.on) { att.seenX = ptr.x; att.seenY = ptr.y; look(ptr.x * 0.9, ptr.y * 0.8, rnd(2.2, 4.5)); att.next = t + rnd(6, 11); }
      }
      // nothing new for a while: back to the camera
      if ((att.x || att.y) && t > att.until && att.due < 0) { look(0, 0, 0); att.seenX = att.seenY = 9; }
      // left alone she glances aside now and then, briefly, like someone reading chat
      if (t > att.next && !att.x && !att.y && att.due < 0) { look(rnd(0.35, 0.8) * (Math.random() < 0.6 ? -1 : 1), rnd(-0.1, 0.45), rnd(0.7, 1.9)); att.next = t + rnd(6, 13); }
    }
    if (t >= head.at) { head.tx = att.x; head.ty = att.y; }
    const spring = (s, k, tx, ty, w, z) => {
      s.vx += (w * w * (tx - s.x) - 2 * z * w * s.vx) * dt; s.x += s.vx * dt;
      s.vy += (w * w * (ty - s.y) - 2 * z * w * s.vy) * dt; s.y += s.vy * dt;
    };
    spring(eye, 0, att.x, att.y, 30, 0.85);                        // a quick jump of the eyes
    spring(head, 0, head.tx, head.ty, 7.2, 0.5);                   // the head is heavier: slower, overshoots a little
  }

  const ready = (async () => {
    man = await fetch(packUrl + 'manifest.json').then((r) => r.json());
    const depth = gl ? img(packUrl + 'depth.webp').catch(() => null) : null;
    [stage, mouthAtlas] = await Promise.all([img(packUrl + man.stage.image), img(packUrl + man.mouth.atlas)]);
    const dimg = await depth;
    if (dimg && gl) {                                              // without the depth picture she still moves, only flat
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texDepth);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, dimg); gl.uniform1f(U.DK, 1);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texStage);
    }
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

    // the picture with the right mouth; redrawn and sent to the graphics card only when the mouth changes
    const p = open * (ladder.length - 1), a = Math.max(0, Math.min(ladder.length - 2, Math.floor(p))), f = Math.round((p - a) * 48) / 48;
    const key = ladder.length > 1 ? ladder[a].i + ':' + ladder[a + 1].i + ':' + f : '0';
    const fresh = key !== drawn;
    if (fresh) {
      drawn = key;
      ctx.drawImage(stage, 0, 0, W, Hh, 0, 0, W, Hh);
      if (ladder.length > 1) { drawMouth(ladder[a].i, 1); drawMouth(ladder[a + 1].i, f); }
    }
    if (!gl) { if (fresh) flat.drawImage(comp, 0, 0); requestAnimationFrame(frame); return; }

    // camera: follows the pointer (or the tilt of the phone) softly, and sways a little by itself so the room always has depth
    attend(dt);
    const near = tilt.on ? tilt : (ptr.on && t - ptr.at < 8 ? ptr : null);
    const ease = 1 - Math.exp(-dt / (near ? 0.28 : 0.9));
    camE.x += ((near && !still ? clamp(near.x, -1, 1) : 0) - camE.x) * ease; camE.y += ((near && !still ? clamp(near.y, -1, 1) : 0) - camE.y) * ease;

    const live = (0.55 + 0.45 * energy) * calm, breath = Math.sin(t * 1.45) + 0.18 * Math.sin(t * 2.9 + 0.6);
    // while she talks her head is never quite still: tiny quick movements that follow the loudness of her voice
    const jit = energy * (0.35 + 0.65 * loud) * calm;
    const turn = still ? 0 : 1;
    const x = (wander(t, 0.31, 0.47, 0.83) * 4.2 + lean * 3) * live + wander(t, 5.3, 7.9, 3.1) * 0.45 * jit;
    hairLag += (x + head.x * 3 - hairLag) * Math.min(1, dt * 2.2);
    const pose = {
      x, y: (wander(t + 9, 0.27, 0.53, 0.71) * 2.4 + nod * 1.1 - breath * 0.7) * live + wander(t + 3, 6.1, 4.3, 8.7) * 0.4 * jit,
      rot: (wander(t + 4, 0.19, 0.41, 0.67) * 0.011 + lean * 0.012) * live + wander(t + 7, 4.7, 6.7, 2.9) * 0.0015 * jit,
      zoom: (wander(t + 2, 0.15, 0.29, 0.5) * 0.004 + 0.003 * energy) * calm,
      breath: breath * calm, blink: blink * blink * (3 - 2 * blink), smile: Math.max(0, Math.min(1, smile)), brow: brow * calm,
      camX: -camE.x * 2.8 + wander(t + 5, 0.21, 0.34, 0.13) * 1.2 * calm, camY: -camE.y * 1.6 + wander(t + 11, 0.17, 0.29, 0.4) * 0.6 * calm,
      yaw: head.x * turn, pitch: head.y * turn,                    // head turn toward what she looks at, -1..1
      gazeX: clamp(eye.x - head.x * 0.55, -1, 1) * turn, gazeY: clamp(eye.y - head.y * 0.55, -1, 1) * turn,   // eyes do the rest of the way
      hair: (x + head.x * 3 - hairLag) * -0.55 * calm + wander(t + 6, 0.9, 1.37, 0.53) * 0.6 * calm,
      led: still ? 0 : 0.022 * wander(t, 2.3, 3.7, 0.9) + 0.012 * wander(t, 11, 17, 7.3),
      pc: still ? 0 : 0.07 * wander(t + 2, 0.5, 0.83, 0.31) + 0.025 * wander(t, 9, 13.3, 5.1),
      ...forced,
    };
    // Owner order: no bending or stretching of the photo. Until the real 3D head replaces this picture she holds still;
    // only her eyelids and her real mouth frames move. pose({ morph: true, ... }) lifts it for checking.
    if (!forced.morph) Object.assign(pose, { x: 0, y: 0, rot: 0, zoom: 0, breath: 0, smile: 0, brow: 0, camX: 0, camY: 0, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0, hair: 0 });
    shown = pose;
    if (fresh) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, comp);
    gl.uniform4f(U.H, pose.x + pose.yaw * 2.2, pose.y + pose.pitch * 1.3, pose.rot + pose.yaw * 0.006, pose.zoom);
    gl.uniform1f(U.B, pose.breath); gl.uniform1f(U.BL, pose.blink); gl.uniform1f(U.SM, pose.smile); gl.uniform1f(U.BR, pose.brow);
    gl.uniform2f(U.C, pose.camX, pose.camY); gl.uniform2f(U.Y, pose.yaw * 7.5, pose.pitch * 3.6);
    gl.uniform2f(U.G, pose.gazeX * 2.5, pose.gazeY * 1.2); gl.uniform1f(U.HS, pose.hair); gl.uniform2f(U.FL, pose.led, pose.pc);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    requestAnimationFrame(frame);
  }

  return {
    ready, mouthAt, moving: !!gl,
    speak(env, clock, m = 'smile') { line = { env, clock }; mood = m; if (blinkPhase < 0 && blinkT > 0.4) blinkT = 0.12; },
    stopSpeaking() { line = null; spoke = t; },
    /** hold parts of her pose at fixed values (for checking); pose() with nothing releases them.
     *  x y rot zoom breath blink smile brow | camX camY (camera, pixels) | yaw pitch gazeX gazeY (-1..1) | hair led pc */
    pose(o = {}) { forced = o; },
    /** the pose drawn in the last frame (for checking) */
    get shown() { return shown && { ...shown, mouth: open }; },
    /** make her look at a point of the picture (-1..1 from its centre) for some seconds, e.g. toward the chat box while the visitor types */
    lookAt(x, y, seconds = 2.5) { look(x, y, seconds); att.next = t + seconds + rnd(4, 8); },
  };
}
