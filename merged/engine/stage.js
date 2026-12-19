// Stage: draws the living portrait. Two video elements cross-fade through a graph of clips that all
// start and end on the same pose; a mouth layer (blend of up to four library exemplars) is glued to
// the tracked face of whichever frame is on screen. WebGL 2, no dependencies.

const VS = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main(){ vUv = vec2(aPos.x * .5 + .5, .5 - aPos.y * .5); gl_Position = vec4(aPos, 0., 1.); }`;

const FS = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uA, uB, uAtlas, uMask;
uniform float uMix, uAlpha;
uniform vec4 uXfA, uXfB, uRect, uIdx, uWt, uView;   // uView: scale.xy, offset.xy (canvas uv -> video px)
uniform vec4 uPose;                                 // rot (rad), zoom, shift.xy (video px)
uniform vec2 uVideo, uGrid, uPivot, uInset;
void main(){
  vec2 p = vUv * uView.xy + uView.zw;
  // Whole-picture micro motion about a pivot low in the frame (reads as the body settling).
  vec2 r = (p - uPivot) / uPose.y; float cs = cos(uPose.x), sn = sin(uPose.x);
  p = uPivot + vec2(cs * r.x - sn * r.y, sn * r.x + cs * r.y) - uPose.zw;
  vec2 uv = p / uVideo;
  vec3 base = mix(texture(uA, uv).rgb, texture(uB, uv).rgb, uMix);
  if (uAlpha > .002) {
    vec4 x = mix(uXfA, uXfB, uMix);                 // canonical -> frame similarity [a, b, tx, ty]
    vec2 d = p - x.zw;
    vec2 c = vec2(x.x * d.x + x.y * d.y, -x.y * d.x + x.x * d.y) / dot(x.xy, x.xy);
    vec2 q = (c - uRect.xy) / uRect.zw;
    if (q.x > 0. && q.x < 1. && q.y > 0. && q.y < 1.) {
      float m = texture(uMask, q).r * uAlpha;
      vec2 qi = clamp(q, uInset, 1. - uInset);
      vec3 col = vec3(0.);
      for (int i = 0; i < 4; i++) {
        float k = uIdx[i];
        vec2 cell = vec2(mod(k, uGrid.x), floor(k / uGrid.x));
        col += uWt[i] * texture(uAtlas, (cell + qi) / uGrid).rgb;
      }
      base = mix(base, col, m);
    }
  }
  o = vec4(base, 1.);
}`;

const FADE = 0.22; // seconds of cross-fade where one clip hands over to the next

function loadImage(url) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('image failed: ' + url)); im.src = url; });
}

export async function createStage(canvas, packUrl, { onProgress } = {}) {
  const base = packUrl.endsWith('/') ? packUrl : packUrl + '/';
  const manifest = await (await fetch(base + 'manifest.json')).json();
  const names = Object.keys(manifest.clips);

  // Clips are fetched whole and played from memory, so loops and hand-overs never wait on the network.
  let done = 0;
  const blobs = {};
  const [atlasImg, maskImg] = await Promise.all([
    loadImage(base + manifest.mouth.atlas), loadImage(base + manifest.mouth.mask),
    ...names.map(async (n) => {
      const r = await fetch(base + manifest.clips[n].src);
      if (!r.ok) throw new Error('clip failed: ' + n);
      blobs[n] = URL.createObjectURL(await r.blob());
      done++; onProgress && onProgress(done / names.length);
    }),
  ]);

  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!gl) throw new Error('This browser has no WebGL 2.');
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const U = {}; for (const n of ['uA', 'uB', 'uAtlas', 'uMask', 'uMix', 'uAlpha', 'uXfA', 'uXfB', 'uRect', 'uIdx', 'uWt', 'uView', 'uPose', 'uVideo', 'uGrid', 'uPivot', 'uInset']) U[n] = gl.getUniformLocation(prog, n);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aPos'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const tex = (unit, src) => {
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (src) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 255]));
    return t;
  };
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  const vtex = [tex(0), tex(1)]; tex(2, atlasImg); tex(3, maskImg);
  gl.uniform1i(U.uA, 0); gl.uniform1i(U.uB, 1); gl.uniform1i(U.uAtlas, 2); gl.uniform1i(U.uMask, 3);
  const M = manifest.mouth, VW = manifest.video.w, VH = manifest.video.h;
  gl.uniform4f(U.uRect, M.rect[0], M.rect[1], M.rect[2], M.rect[3]);
  gl.uniform2f(U.uGrid, M.cols, M.rows); gl.uniform2f(U.uVideo, VW, VH);
  gl.uniform2f(U.uInset, 0.75 / M.cellW, 0.75 / M.cellH);
  gl.uniform2f(U.uPivot, VW / 2, VH * 0.95);

  // --- two players -------------------------------------------------------------------------
  const mkVideo = () => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.setAttribute('playsinline', ''); v.disablePictureInPicture = true;
    const st = { el: v, clip: null, frame: 0, fresh: false, ready: false };
    const hasRVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    if (hasRVFC) {
      const cb = (_now, meta) => { st.frame = Math.round(meta.mediaTime * (st.clip ? manifest.clips[st.clip].fps : 24)); st.fresh = true; st.ready = true; v.requestVideoFrameCallback(cb); };
      v.requestVideoFrameCallback(cb);
    }
    st.poll = !hasRVFC;
    return st;
  };
  const P = [mkVideo(), mkVideo()];
  let cur = 0;                 // index of the player on screen
  let fade = null;             // {t} while handing over
  let armed = null;            // name of the clip loaded in the other player
  const queue = [];            // reactions waiting for the next hand-over
  let urgent = false;
  let wantIdle = false;        // set by toIdle(); acted on as soon as no hand-over is in progress
  let idlePicker = () => names.find((n) => n.startsWith('idle')) || names[0];
  let onClip = null;

  function load(st, name) {
    if (st.clip !== name) { st.clip = name; st.el.src = blobs[name]; st.el.load(); }
    st.ready = false; st.frame = 0;
    try { st.el.currentTime = 0; } catch { /* not seekable yet */ }
  }
  function xfOf(st) {
    const c = st.clip && manifest.clips[st.clip];
    if (!c) return [1, 0, 0, 0];
    return c.xf[Math.min(c.xf.length - 1, Math.max(0, st.frame))];
  }

  load(P[0], idlePicker()); P[0].el.loop = false;
  const mouth = { idx: [0, 0, 0, 0], wt: [1, 0, 0, 0], alpha: 0 };
  const pose = { rot: 0, zoom: 1.03, x: 0, y: 0 };
  let focusY = manifest.canon ? (manifest.canon.eyes[0][1] + manifest.canon.chin[1]) / 2 : VH * 0.4;
  let last = performance.now(), running = true, raf = 0;

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr)), h = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    // "cover" fit: fill the canvas, keep the face near the upper-middle when the picture is cropped.
    const s = Math.max(w / VW, h / VH);
    const visW = w / s, visH = h / s;
    const ox = (VW - visW) / 2;
    const oy = Math.min(Math.max(focusY - visH * 0.44, 0), VH - visH);
    gl.uniform4f(U.uView, visW, visH, ox, oy);
  }

  function tick(now) {
    if (!running) return;
    raf = requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    resize();
    const a = P[cur], b = P[1 - cur];
    const dur = a.el.duration || 0, rem = dur ? dur - a.el.currentTime : Infinity;

    if (wantIdle && !fade) { wantIdle = false; if (!(a.clip || '').startsWith('idle')) { armed = null; urgent = true; } }
    // Decide and preload what comes next about a second before the hand-over.
    if (!fade && !armed && (rem < 1.0 || urgent)) {
      armed = queue.length ? queue.shift() : idlePicker(a.clip);
      load(b, armed);
    }
    if (!fade && armed && (rem < FADE + 0.04 || urgent) && b.el.readyState >= 2) {
      b.el.play().catch(() => {});
      fade = { t: 0 }; urgent = false;
    }
    if (fade) {
      fade.t += dt;
      if (fade.t >= FADE && (b.ready || fade.t > 1.2)) {   // never wait for ever on a player that will not report frames
        a.el.pause(); cur = 1 - cur; fade = null; armed = null;
        onClip && onClip(P[cur].clip);
      }
    }
    for (let i = 0; i < 2; i++) {
      const st = P[i];
      if (st.poll && st.el.readyState >= 2) { st.frame = Math.floor(st.el.currentTime * manifest.clips[st.clip].fps); st.fresh = true; st.ready = true; }
      if (st.fresh && st.el.readyState >= 2 && st.el.videoWidth) {
        gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, vtex[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, st.el);
        st.fresh = false;
      }
    }
    api.onFrame && api.onFrame(dt);
    // uA is always texture unit 0, so express the mix relative to it.
    const k = fade ? Math.min(1, fade.t / FADE) : 0; const sm = k * k * (3 - 2 * k);
    const mixToB = cur === 0 ? sm : 1 - sm;
    const x0 = xfOf(P[0]), x1 = xfOf(P[1]);
    gl.uniform1f(U.uMix, (fade || cur === 1) ? (fade ? mixToB : 1) : 0);
    gl.uniform4f(U.uXfA, x0[0], x0[1], x0[2], x0[3]); gl.uniform4f(U.uXfB, x1[0], x1[1], x1[2], x1[3]);
    gl.uniform4f(U.uIdx, mouth.idx[0], mouth.idx[1], mouth.idx[2], mouth.idx[3]);
    gl.uniform4f(U.uWt, mouth.wt[0], mouth.wt[1], mouth.wt[2], mouth.wt[3]);
    gl.uniform1f(U.uAlpha, api.speakable ? mouth.alpha : 0);
    gl.uniform4f(U.uPose, pose.rot, pose.zoom, pose.x, pose.y);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  const api = {
    manifest, canvas,
    /** Called every frame before drawing, with dt in seconds. */
    onFrame: null,
    /** True while the clip on screen has a closed, neutral mouth the speech layer can sit on. */
    get speakable() { const c = P[cur].clip; return !!c && c.startsWith('idle') && (!fade || (P[1 - cur].clip || '').startsWith('idle')); },
    get clip() { return P[cur].clip; },
    get clips() { return names.slice(); },
    setMouth(m) { mouth.idx = m.idx; mouth.wt = m.wt; mouth.alpha = m.alpha; },
    setPose(p) { Object.assign(pose, p); },
    setIdlePicker(fn) { idlePicker = fn; },
    onClipChange(fn) { onClip = fn; },
    /** Play a reaction at the next hand-over; {now:true} cross-fades to it immediately. */
    react(name, { now = false } = {}) {
      if (!blobs[name]) return false;
      if (now && !fade) { queue.unshift(name); armed = null; urgent = true; }
      else queue.push(name);
      return true;
    },
    /** Drop pending reactions and return to an idle clip right away (used when she starts to speak). */
    toIdle() { queue.length = 0; wantIdle = true; },
    async start() { resize(); try { await P[cur].el.play(); } catch { /* needs a tap; caller retries */ } last = performance.now(); running = true; cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); },
    stop() { running = false; cancelAnimationFrame(raf); P.forEach((p) => p.el.pause()); },
    resume() { return P[cur].el.play(); },
    /** Resolves true once an idle clip is fully on screen (the mouth layer may show), false after maxMs. */
    whenSpeakable(maxMs = 900) {
      return new Promise((res) => {
        const t0 = performance.now();
        const check = () => { if (api.speakable && !fade) res(true); else if (performance.now() - t0 > maxMs) res(false); else setTimeout(check, 30); };
        check();
      });
    },
  };
  document.addEventListener('visibilitychange', () => { if (!document.hidden && running) P[cur].el.play().catch(() => {}); });
  return api;
}
