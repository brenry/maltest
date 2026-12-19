// Mallory hero renderer: real hair strands (task hero-stage). Reads the strand files of task hero-hair
// (pack3d/head/hair.json + hair-lod*.bin, format: .tests/swarm/hero-hair/FORMAT.md v1) and draws every strand as a thin
// camera-facing ribbon:
//   - width = the true strand width in pixels, but never thinner than about one pixel; when the true width is smaller the
//     ribbon is made more transparent instead (coverage kept, no shimmering stair steps), resolved by MSAA alpha-to-coverage
//   - shading: two highlight lobes along the strand (a narrow neutral one shifted toward the root, a broad one tinted by her
//     hair colour shifted toward the tip), wrapped diffuse on an outward "volume" normal, back-light glow, darker roots,
//     self-shadow by depth in the hair volume (or the file's own per-point AO)
//   - motion: rigid with the head pivot + a travelling wave for wind and a damped spring for inertia (no solver, cannot explode)
// Colours come from the file (measured on her real frames by hero-hair); nothing here invents a colour.
import * as THREE from '../../vendor/three.module.min.js';

const VERT = /* glsl */`
attribute vec3 aTan;
attribute vec2 aTS;        // t along the strand (0 root .. 1 tip), side (-1 | +1)
attribute vec4 aTraits;    // phase 0..1, radius scale, follow weight 0..1, ao 0..1
attribute vec3 aRootC;
attribute vec3 aTipC;
uniform float uTime, uWind, uRootW, uTipW, uMinPx;
uniform vec3 uWindDir, uLag, uCentre;
uniform vec2 uViewport;
varying float vT, vCover, vAO;
varying vec3 vTanW, vPosW, vNrmW, vRootC, vTipC;
void main() {
  float t = aTS.x;
  float follow = pow( t, 1.3 ) * mix( 0.45, 1.0, aTraits.z );
  float ph = aTraits.x * 6.2832;
  // wind: a wave that travels from root to tip, plus a smaller side flutter; inertia: the spring's lag vector
  vec3 side = normalize( cross( uWindDir, vec3( 0.0, 1.0, 0.0 ) ) + 1e-4 );
  vec3 wind = uWindDir * ( 0.6 + 0.4 * sin( uTime * 1.6 + ph - t * 2.8 ) ) * 0.03
            + side * 0.011 * sin( uTime * 2.4 + ph * 1.7 - t * 3.4 );
  vec3 p = position + ( wind * uWind + uLag ) * follow;
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  vec3 tv = normalize( ( modelViewMatrix * vec4( aTan, 0.0 ) ).xyz );
  vec4 c0 = projectionMatrix * mv;
  vec4 c1 = projectionMatrix * ( mv + vec4( tv * 0.002, 0.0 ) );
  vec2 d = ( c1.xy / c1.w - c0.xy / c0.w ) * uViewport;
  vec2 dir = length( d ) > 1e-6 ? normalize( d ) : vec2( 1.0, 0.0 );
  vec2 perp = vec2( -dir.y, dir.x );
  float rM = mix( uRootW, uTipW, t ) * 0.5 * aTraits.y;
  float rPx = rM * projectionMatrix[1][1] * uViewport.y * 0.5 / max( c0.w, 1e-4 );
  float drawPx = max( rPx, uMinPx );
  vCover = clamp( rPx / drawPx, 0.0, 1.0 );
  c0.xy += perp * aTS.y * drawPx * 2.0 / uViewport * c0.w;
  gl_Position = c0;
  vT = t; vAO = aTraits.w;
  vec4 pw = modelMatrix * vec4( p, 1.0 ); vPosW = pw.xyz;
  vTanW = normalize( ( modelMatrix * vec4( aTan, 0.0 ) ).xyz );
  vNrmW = normalize( ( modelMatrix * vec4( p - uCentre, 0.0 ) ).xyz );
  vRootC = aRootC; vTipC = aTipC;
}`;

const FRAG = /* glsl */`
uniform vec3 uKeyDir, uKeyCol, uFillDir, uFillCol, uRimDir, uRimCol, uAmbUp, uAmbDown;
uniform float uShiftR, uShiftTRT, uRough, uRootDark, uOpacity;
varying float vT, vCover, vAO;
varying vec3 vTanW, vPosW, vNrmW, vRootC, vTipC;
vec3 lin( vec3 c ) { return pow( c, vec3( 2.2 ) ); }
float lobe( vec3 T, vec3 N, vec3 H, float shift, float width ) {
  vec3 Ts = normalize( T + shift * N );
  float th = dot( Ts, H );
  return exp( -th * th / ( 2.0 * width * width ) );
}
vec3 light( vec3 L, vec3 col, vec3 T, vec3 N, vec3 V, vec3 base ) {
  vec3 H = normalize( L + V );
  float w = max( 0.04, uRough * 0.22 );
  // the highlights are seen only where the strand faces the light (azimuthal falloff), the narrow one is neutral, the broad one tinted
  float az = pow( clamp( dot( N, H ), 0.0, 1.0 ), 2.0 );
  float r = lobe( T, N, H, uShiftR, w ) * 0.16 * az;
  float trt = lobe( T, N, H, uShiftTRT, w * 2.0 ) * 0.3 * az;
  float nl = dot( N, L );
  float diff = clamp( 0.14 + 0.74 * ( nl * 0.5 + 0.5 ), 0.0, 1.0 ) * smoothstep( -0.6, 0.4, nl );
  float sinTL = sqrt( max( 0.0, 1.0 - dot( T, L ) * dot( T, L ) ) );
  float glow = pow( clamp( dot( -L, V ), 0.0, 1.0 ), 4.0 ) * pow( sinTL, 4.0 ) * 0.6;
  float facing = smoothstep( -0.3, 0.25, nl );
  return col * ( base * diff + ( vec3( r ) + base * trt * 2.0 ) * facing + base * glow );
}
void main() {
  vec3 T = normalize( vTanW ), N = normalize( vNrmW ), V = normalize( cameraPosition - vPosW );
  vec3 base = lin( mix( vRootC, vTipC, smoothstep( 0.0, 1.0, vT ) ) );
  base *= mix( uRootDark, 1.0, smoothstep( 0.0, 0.22, vT ) );
  vec3 c = light( uKeyDir, uKeyCol, T, N, V, base ) + light( uFillDir, uFillCol, T, N, V, base ) + light( uRimDir, uRimCol, T, N, V, base );
  c += base * mix( uAmbDown, uAmbUp, N.y * 0.5 + 0.5 );
  c *= mix( 0.35, 1.0, vAO );
  float a = vCover * uOpacity * ( 1.0 - 0.55 * smoothstep( 0.82, 1.0, vT ) );
  gl_FragColor = vec4( c, a );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const TYPES = { u8: Uint8Array, u16: Uint16Array, u32: Uint32Array };
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

/** read one LOD of the strand files and build a ribbon mesh. Returns { group, mesh, meta, origin, update(dt, t, o), stats } */
export async function createHair(base, opts = {}) {
  const { lod = 1, glbName = '', glbBytes = 0 } = opts;
  const r = await fetch(base + 'hair.json'); if (!r.ok) throw new Error('hair.json ' + r.status);
  const meta = await r.json();
  if (meta.format && meta.format !== 'mallory-hair') throw new Error('hair.json: unknown format ' + meta.format);
  const bind = meta.rootBinding || {};
  const fitted = String(bind.glb || meta.glb || '');
  // the hair belongs to this head when the file names match, or when it names the same face mesh (same vertex count)
  const sameMesh = bind.meshVertexCount && opts.faceVerts && +bind.meshVertexCount === +opts.faceVerts;
  if (fitted && glbName && !fitted.endsWith('/' + glbName) && fitted !== glbName && !sameMesh) throw new Error('hair.json was fitted to ' + fitted + ', not ' + glbName);
  if (fitted && glbName && bind.glbBytes && glbBytes && +bind.glbBytes !== +glbBytes) console.warn('Mallory hero: hair fitted to another build of ' + glbName);
  const lods = (meta.lods || []).slice().sort((a, b) => a.lod - b.lod);
  if (!lods.length) throw new Error('hair.json has no lods');
  const L = lods.find((x) => x.lod === lod) || lods[Math.min(lods.length - 1, Math.max(0, lod))];
  const rb = await fetch(base + L.file); if (!rb.ok) throw new Error(L.file + ' ' + rb.status);
  const buf = await rb.arrayBuffer();
  const S = (n) => { const s = L.sections && L.sections[n]; if (!s) return null; return new TYPES[s.type](buf, s.offset, s.count * s.components); };
  const N = L.strands, P = L.pointsPerStrand;
  const q = S('pos'); if (!q) throw new Error('hair: no pos section');
  const col = S('colour'), tr = S('traits'), aoS = S('ao');
  const mn = meta.bounds.min, sz = meta.bounds.max.map((v, i) => v - mn[i]);
  const ctr = [0, 1, 2].map((a) => mn[a] + sz[a] / 2), R = Math.max(...sz) / 2;
  const cAll = meta.colour || {};
  const rootDef = cAll.root || [60, 30, 22], tipDef = cAll.tip || cAll.mid || rootDef;

  const V = N * P * 2;
  const pos = new Float32Array(V * 3), tan = new Float32Array(V * 3), ts = new Float32Array(V * 2), trait = new Float32Array(V * 4);
  const rc = new Uint8Array(V * 3), tc = new Uint8Array(V * 3);
  const idx = new Uint32Array(N * (P - 1) * 6);
  const pt = (i, k, out) => { const o = (i * P + k) * 3; out[0] = mn[0] + q[o] / 65535 * sz[0]; out[1] = mn[1] + q[o + 1] / 65535 * sz[1]; out[2] = mn[2] + q[o + 2] / 65535 * sz[2]; return out; };
  const a = [0, 0, 0], b = [0, 0, 0], c = [0, 0, 0];
  let ii = 0;
  for (let i = 0; i < N; i++) {
    const phase = tr ? tr[i * 4] / 255 : (i * 0.618) % 1, rad = tr ? (tr[i * 4 + 1] || 128) / 128 : 1, follow = tr ? tr[i * 4 + 2] / 255 : 1;
    const r0 = col ? [col[i * 8], col[i * 8 + 1], col[i * 8 + 2]] : rootDef, t0 = col ? [col[i * 8 + 3], col[i * 8 + 4], col[i * 8 + 5]] : tipDef;
    for (let k = 0; k < P; k++) {
      pt(i, k, b); pt(i, Math.max(0, k - 1), a); pt(i, Math.min(P - 1, k + 1), c);
      let tx = c[0] - a[0], ty = c[1] - a[1], tz = c[2] - a[2]; const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
      const t = k / (P - 1);
      // self-shadow: the file's own value, else deeper inside the hair volume (nearer its centre) = darker
      const ao = aoS ? aoS[i * P + k] / 255 : Math.min(1, Math.max(0, (Math.hypot(b[0] - ctr[0], b[1] - ctr[1], b[2] - ctr[2]) / R - 0.35) / 0.6));
      for (let s = 0; s < 2; s++) {
        const v = (i * P + k) * 2 + s;
        pos.set(b, v * 3); tan[v * 3] = tx; tan[v * 3 + 1] = ty; tan[v * 3 + 2] = tz;
        ts[v * 2] = t; ts[v * 2 + 1] = s ? 1 : -1;
        trait[v * 4] = phase; trait[v * 4 + 1] = rad; trait[v * 4 + 2] = follow; trait[v * 4 + 3] = ao;
        rc.set(r0, v * 3); tc.set(t0, v * 3);
      }
      if (k < P - 1) { const v0 = (i * P + k) * 2; idx[ii++] = v0; idx[ii++] = v0 + 1; idx[ii++] = v0 + 2; idx[ii++] = v0 + 1; idx[ii++] = v0 + 3; idx[ii++] = v0 + 2; }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aTan', new THREE.BufferAttribute(tan, 3));
  g.setAttribute('aTS', new THREE.BufferAttribute(ts, 2));
  g.setAttribute('aTraits', new THREE.BufferAttribute(trait, 4));
  g.setAttribute('aRootC', new THREE.BufferAttribute(rc, 3, true));
  g.setAttribute('aTipC', new THREE.BufferAttribute(tc, 3, true));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(...ctr), R * 1.6);

  const sh = meta.shading || {};
  const w = L.width || {};
  // a real head has about 100 000 hairs; a file strand stands for a clump of them, so its ribbon is widened by that ratio (the
  // coverage of the whole head stays right; the area-conserving alpha below handles what is thinner than a pixel)
  const clump = clamp(opts.clump || (meta.hairsPerStrand ? +meta.hairsPerStrand : 100000 / N), 1, 40);
  const U = {
    uTime: { value: 0 }, uWind: { value: 0 }, uRootW: { value: (+w.root || 7e-5) * clump }, uTipW: { value: (+w.tip || 3e-5) * clump }, uMinPx: { value: 0.55 },
    uWindDir: { value: new THREE.Vector3(0.8, 0, 0.6).normalize() }, uLag: { value: new THREE.Vector3() }, uCentre: { value: new THREE.Vector3(...ctr) },
    uViewport: { value: new THREE.Vector2(1920, 960) },
    uKeyDir: { value: new THREE.Vector3(0, 0, 1) }, uKeyCol: { value: new THREE.Color(1, 1, 1) },
    uFillDir: { value: new THREE.Vector3(0, 0, 1) }, uFillCol: { value: new THREE.Color(0, 0, 0) },
    uRimDir: { value: new THREE.Vector3(0, 0, -1) }, uRimCol: { value: new THREE.Color(0, 0, 0) },
    uAmbUp: { value: new THREE.Color(0.2, 0.2, 0.2) }, uAmbDown: { value: new THREE.Color(0.1, 0.1, 0.1) },
    uShiftR: { value: sh.shiftR != null ? -Math.abs(+sh.shiftR) : -0.07 }, uShiftTRT: { value: sh.shiftTRT != null ? Math.abs(+sh.shiftTRT) : 0.11 },
    uRough: { value: +sh.roughness || 0.32 }, uRootDark: { value: 0.5 }, uOpacity: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, transparent: false, depthWrite: true });
  mat.alphaToCoverage = true;
  mat.extensions = { derivatives: false };
  const mesh = new THREE.Mesh(g, mat); mesh.name = 'HeroHairStrands'; mesh.frustumCulled = false; mesh.renderOrder = 2;
  const group = new THREE.Group(); group.name = 'HeroHair'; group.add(mesh);
  const origin = Array.isArray(meta.origin) ? meta.origin : [0, 0, 0];

  // inertia: one damped spring per axis, driven by how fast the head turns (no solver, never explodes)
  const sp = { x: 0, vx: 0, z: 0, vz: 0, y: 0, vy: 0 };
  const qPrev = new THREE.Quaternion(), qd = new THREE.Quaternion(), e = new THREE.Euler(); let have = false;
  const pPrev = new THREE.Vector3(), pv = new THREE.Vector3();
  function update(dt, t, { headQuat, headPos, wind = 0, lights, viewport, minPx = 0.55, reduced = false }) {
    U.uTime.value = t; U.uWind.value = reduced ? 0 : wind; U.uMinPx.value = minPx;
    if (viewport) U.uViewport.value.copy(viewport);
    if (lights) for (const k in lights) if (U[k]) U[k].value.copy(lights[k]);
    if (!dt || reduced) { U.uLag.value.set(0, 0, 0); return; }
    let yawV = 0, pitchV = 0, mvx = 0, mvy = 0;
    if (have) {
      qd.copy(qPrev).invert().premultiply(headQuat); e.setFromQuaternion(qd, 'YXZ');
      yawV = e.y / dt; pitchV = e.x / dt;
      pv.copy(headPos).sub(pPrev).divideScalar(dt); mvx = pv.x; mvy = pv.y;
    }
    qPrev.copy(headQuat); pPrev.copy(headPos); have = true;
    const k = 77, c = 11, n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
    for (let s = 0; s < n; s++) {
      sp.vx += (-k * sp.x - c * sp.vx - 0.9 * yawV - 6 * mvx) * h; sp.x += sp.vx * h;
      sp.vz += (-k * sp.z - c * sp.vz + 0.6 * pitchV) * h; sp.z += sp.vz * h;
      sp.vy += (-k * sp.y - c * sp.vy - 6 * mvy) * h; sp.y += sp.vy * h;
    }
    const cl = (x) => Math.max(-0.035, Math.min(0.035, x * 0.02));
    U.uLag.value.set(cl(sp.x), cl(sp.y), cl(sp.z));
  }
  return { group, mesh, meta, origin, update, uniforms: U, stats: { lod: L.lod, strands: N, points: P, tris: N * (P - 1) * 2, bytes: buf.byteLength, clump: +clump.toFixed(1) } };
}
