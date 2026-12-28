import * as THREE from 'three';
import * as pdfjsLib from 'pdfjs-dist';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/pdf.worker.min.mjs';

const COUNTDOWN_SECONDS = 3;
const TEST_DURATION_SECONDS = 30;
const FULL_SUITE_SECONDS = TEST_DURATION_SECONDS * 3;
const BLADE_COUNT = 48000;
const TERRAIN_SEGMENTS = 280;
const TERRAIN_SIZE = 2200;
const PDF_URL = '../assets/aistudio/PDF_Scroll_Test_100_Pages_24777a11.pdf';
const PDF_PAGE_GAP_PX = 18;
const PDF_MAX_CACHE_PAGES = 16;
const PDF_MAX_CONCURRENT_RENDERS = 2;
const STORAGE_KEY = 'device_benchmark_3d_gh_history_v1';

const el = (id) => document.getElementById(id);

// Deterministic noise helpers
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix, iz) {
  let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise(x, z) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x, z, octaves = 5, lacunarity = 2.02, gain = 0.5) {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    val += amp * smoothNoise(x * freq, z * freq);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return val / norm;
}

function ridgedFbm(x, z, octaves = 6, lacunarity = 2.02, gain = 0.48) {
  let sum = 0;
  let freq = 1;
  let amp = 0.55;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    const n = smoothNoise(x * freq, z * freq) * 2 - 1;
    let sig = 1 - Math.abs(n);
    sig *= sig * weight;
    weight = Math.max(0.25, Math.min(1, sig * 1.85));
    sum += sig * amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return sum;
}

function grassHillHeight(x, z) {
  const slopeRise = Math.max(0, (-z + 24) * 0.14);
  const broad =
    Math.sin(x * 0.055 + 0.4) * 2.15 +
    Math.cos(z * 0.075 - 0.6) * 1.45 +
    Math.sin(x * 0.04 + z * 0.055) * 1.15;
  const micro = (fbm(x * 0.045 + 11.3, z * 0.045 - 7.1, 3) - 0.5) * 3.1;
  const crown = -Math.pow(x * 0.018, 2) * 0.45;
  return slopeRise + broad + micro + crown;
}

function alpineHeight(x, z) {
  const nx = x * 0.0020;
  const nz = z * 0.0020;
  const wx = (fbm(nx * 0.7 + 2.3, nz * 0.7 - 4.1, 3) - 0.5) * 0.78;
  const wz = (fbm(nx * 0.7 - 7.4, nz * 0.7 + 3.2, 3) - 0.5) * 0.78;
  const ridge = ridgedFbm(nx + wx, nz + wz, 6, 2.02, 0.48);
  const macro = fbm(nx * 0.48 + 12.1, nz * 0.48 - 8.4, 3);
  const crag = ridgedFbm(nx * 2.4 - 4.5, nz * 2.4 + 6.1, 3, 2.0, 0.45);
  const back = Math.max(0, (-z + 200) / 1700);
  let h = Math.pow(Math.max(0, ridge), 1.06) * (165 + macro * 120) + crag * 18 - 35;

  const hero = Math.max(0, 1 - Math.hypot((x - 190) / 260, (z - 150) / 220));
  h += Math.pow(hero, 1.45) * 118;
  const mid = Math.max(0, 1 - Math.hypot((x + 40) / 240, (z + 90) / 210));
  h += Math.pow(mid, 1.55) * 110;
  const valley = Math.max(0, 1 - Math.hypot((x + 175) / 310, (z - 180) / 250));
  h -= Math.pow(valley, 1.4) * 58;
  h += back * 88;
  return h;
}

function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatTriPerSec(val) {
  if (!Number.isFinite(val) || val <= 0) return '0 tri/s';
  if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B tri/s`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M tri/s`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K tri/s`;
  return `${Math.round(val)} tri/s`;
}

function formatPagesPerSec(val) {
  if (!Number.isFinite(val) || val <= 0) return '0.0';
  return val.toFixed(1);
}

function computeAutoScrollPosition(elapsedSec, maxScrollPx, cycleDurationSec = TEST_DURATION_SECONDS) {
  if (!Number.isFinite(maxScrollPx) || maxScrollPx <= 0 || cycleDurationSec <= 0) {
    return { scrollTop: 0, direction: 'down' };
  }
  const safeElapsed = Math.max(0, elapsedSec);
  const phase = (safeElapsed % cycleDurationSec) / cycleDurationSec;
  const isDown = phase <= 0.5;
  const linear = isDown ? phase * 2 : (1 - phase) * 2;
  const eased = 0.5 - 0.5 * Math.cos(Math.PI * linear);
  return {
    scrollTop: eased * maxScrollPx,
    direction: isDown ? 'down' : 'up',
  };
}

function readHeapMemoryMb() {
  const mem = performance.memory;
  if (!mem || !Number.isFinite(mem.usedJSHeapSize) || mem.usedJSHeapSize <= 0) return null;
  return mem.usedJSHeapSize / (1024 * 1024);
}

function formatPdfPageLabel(pageNum, totalPages) {
  if (totalPages === 200) {
    return `Mục ${Math.ceil(pageNum / 2)}/100 · PDF ${pageNum}/200`;
  }
  return `Trang ${pageNum}/${totalPages}`;
}

function createGrassScene(aspect) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#edf3f7');
  const camera = new THREE.PerspectiveCamera(42, aspect, 0.2, 420);

  const skyGeo = new THREE.SphereGeometry(280, 24, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `varying vec3 vWp; void main(){ vec4 wp = modelMatrix * vec4(position,1.0); vWp = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
    fragmentShader: `
      varying vec3 vWp;
      void main(){
        float h = clamp(normalize(vWp).y, 0.0, 1.0);
        vec3 col = mix(vec3(0.87, 0.91, 0.95), vec3(0.97, 0.98, 0.99), smoothstep(0.0, 0.25, h));
        col = mix(col, vec3(0.93, 0.96, 0.97), smoothstep(0.25, 0.9, h));
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  const gGeo = new THREE.PlaneGeometry(104, 64, 88, 56);
  gGeo.rotateX(-Math.PI / 2);
  const gp = gGeo.attributes.position;
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i);
    const z = gp.getZ(i) - 4;
    gp.setZ(i, z);
    gp.setY(i, grassHillHeight(x, z));
  }
  gGeo.computeVertexNormals();
  scene.add(new THREE.Mesh(gGeo, new THREE.MeshBasicMaterial({ color: 0x1d3408 })));

  const bladeGeo = new THREE.InstancedBufferGeometry();
  const pos = [];
  const uv = [];
  const idx = [];
  const segs = 2;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const w = 0.115 * (1 - t * 0.78);
    if (i < segs) {
      pos.push(-w, t, 0, w, t, 0);
      uv.push(0, t, 1, t);
    } else {
      pos.push(0, t, 0);
      uv.push(0.5, 1);
    }
  }
  for (let i = 0; i < segs; i++) {
    const r = i * 2;
    if (i < segs - 1) idx.push(r, r + 1, r + 2, r + 1, r + 3, r + 2);
    else idx.push(r, r + 1, r + 2);
  }
  bladeGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  bladeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  bladeGeo.setIndex(idx);

  const rng = mulberry32(42197);
  const offsets = new Float32Array(BLADE_COUNT * 3);
  const scales = new Float32Array(BLADE_COUNT * 2);
  const angles = new Float32Array(BLADE_COUNT);
  const tilts = new Float32Array(BLADE_COUNT);
  const seeds = new Float32Array(BLADE_COUNT * 2);

  const cols = 240;
  const rows = 200;
  let bi = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (bi >= BLADE_COUNT) break;
      const rx = ((c + rng()) / cols - 0.5) * 108;
      const rz = 26 - Math.pow((r + rng()) / rows, 0.96) * 68;
      offsets[bi * 3] = rx;
      offsets[bi * 3 + 1] = grassHillHeight(rx, rz) - 0.06;
      offsets[bi * 3 + 2] = rz;
      const hw = smoothNoise(rx * 0.1 + 1.2, rz * 0.1 - 3.4);
      scales[bi * 2] = 0.85 + rng() * 0.55;
      scales[bi * 2 + 1] = 1.45 + hw * 0.65 + rng() * 0.45;
      const fa = smoothNoise(rx * 0.05 + 2.4, rz * 0.05 - 1.9);
      const fb = smoothNoise(rx * 0.11 - 6.1, rz * 0.11 + 3.2);
      angles[bi] = -0.82 + (fa - 0.5) * 1.95 + (fb - 0.5) * 0.72;
      tilts[bi] = 0.95 + rng() * 0.48;
      const dc = smoothNoise(rx * 0.22 + 9.4, rz * 0.22 + 2.8);
      seeds[bi * 2] = rng();
      seeds[bi * 2 + 1] = dc > 0.62 && rng() < 0.22 ? 0.62 + rng() * 0.38 : rng() * 0.06;
      bi++;
    }
  }

  bladeGeo.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets, 3));
  bladeGeo.setAttribute('aScale', new THREE.InstancedBufferAttribute(scales, 2));
  bladeGeo.setAttribute('aAngle', new THREE.InstancedBufferAttribute(angles, 1));
  bladeGeo.setAttribute('aTilt', new THREE.InstancedBufferAttribute(tilts, 1));
  bladeGeo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 2));
  bladeGeo.instanceCount = BLADE_COUNT;

  const bladeMat = new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `
      uniform float uTime;
      attribute vec3 aOffset; attribute vec2 aScale; attribute float aAngle; attribute float aTilt; attribute vec2 aSeed;
      varying float vH; varying float vEdge; varying float vShade; varying float vSeed; varying float vDry; varying float vGust; varying vec3 vWp;
      void main() {
        float h = uv.y; vH = h; vEdge = uv.x; vSeed = aSeed.x; vDry = aSeed.y;
        vec3 local = vec3(position.x * aScale.x, position.y * aScale.y, 0.0);
        float w1 = sin(aOffset.x * 0.13 - uTime * 1.25 + aOffset.z * 0.08);
        float w2 = sin(aOffset.x * 0.065 + aOffset.z * 0.14 - uTime * 0.8 + aSeed.x * 0.65);
        float gust = w1 * 0.6 + w2 * 0.4;
        vGust = clamp(gust * 0.5 + 0.5, 0.0, 1.0);
        float c = cos(aAngle), s = sin(aAngle);
        vec3 rp = vec3(local.x * c, local.y, local.x * s);
        float lm = (aTilt * 0.92 + gust * 0.46) * aScale.y * 0.62 * h * h;
        vec2 wd = vec2(cos(aAngle + 1.15), sin(aAngle + 1.15));
        rp.x += wd.x * lm; rp.z += wd.y * lm; rp.y -= lm * lm * 0.24;
        float hs = smoothstep(-3.5, 8.5, aOffset.y);
        float rc = sin(aOffset.x * 0.17 + aOffset.z * 0.11 - uTime * 0.7) * 0.5 + 0.5;
        vShade = mix(0.42, 1.08, hs * 0.55 + vGust * 0.28 + rc * 0.17);
        vWp = aOffset + rp;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
      }`,
    fragmentShader: `
      varying float vH; varying float vEdge; varying float vShade; varying float vSeed; varying float vDry; varying float vGust; varying vec3 vWp;
      void main() {
        vec3 col = mix(vec3(0.04,0.085,0.012), vec3(0.145,0.285,0.032), smoothstep(0.0,0.42,vH));
        col = mix(col, vec3(0.30,0.49,0.072), smoothstep(0.34,0.78,vH));
        col = mix(col, vec3(0.50,0.68,0.15), smoothstep(0.74,1.0,vH) * (0.4 + 0.6 * vGust));
        col *= mix(0.72, 1.28, vSeed) * (0.80 + (1.0 - abs(vEdge * 2.0 - 1.0)) * 0.30);
        if (vDry > 0.35) col = mix(col, mix(vec3(0.18,0.075,0.02), vec3(0.58,0.25,0.065), vH), smoothstep(0.35,0.82,vDry));
        col *= mix(0.30, 1.08, smoothstep(0.0,0.72,vH)) * vShade;
        col = mix(col, vec3(0.93,0.96,0.97), smoothstep(54.0,110.0,length(cameraPosition - vWp)) * 0.22);
        gl_FragColor = vec4(pow(max(col, vec3(0.0)), vec3(0.92)), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(bladeGeo, bladeMat);
  mesh.frustumCulled = false;
  scene.add(mesh);

  const tris = Math.round(gGeo.index.count / 3 + (bladeGeo.index.count / 3) * BLADE_COUNT);
  return {
    scene,
    camera,
    tris,
    detail: `${BLADE_COUNT.toLocaleString('en-US')} ngọn cỏ động`,
    update(t) {
      bladeMat.uniforms.uTime.value = t;
      const cx = Math.sin(t * 0.14) * 14;
      const cz = 34 + Math.cos(t * 0.1) * 4;
      const cy = 12.6 + Math.sin(t * 0.17) * 0.7;
      camera.position.set(cx, cy, cz);
      camera.lookAt(cx * 0.28, 4.6, -16);
    },
  };
}

function bakeShadows(heights, size, cell, sunDir) {
  const out = new Float32Array(size * size);
  const len = Math.max(0.001, Math.hypot(sunDir.x, sunDir.z));
  const dx = sunDir.x / len;
  const dz = sunDir.z / len;
  const slope = sunDir.y / len;
  for (let iz = 0; iz < size; iz++) {
    for (let ix = 0; ix < size; ix++) {
      const base = heights[iz * size + ix];
      let occ = 0;
      let dist = 1.5;
      for (let s = 0; s < 16; s++) {
        const sx = Math.round(ix + dx * dist);
        const sz = Math.round(iz + dz * dist);
        if (sx < 0 || sx >= size || sz < 0 || sz >= size) break;
        const diff = heights[sz * size + sx] - (base + dist * cell * slope);
        if (diff > 0) occ = Math.max(occ, Math.min(1, diff / (18 + dist * 1.4)));
        if (occ > 0.92) break;
        dist += s < 6 ? 1.8 : 3.8;
      }
      out[iz * size + ix] = 1 - occ;
    }
  }
  return out;
}

function createTerrainScene(aspect) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#edf0f9');
  const camera = new THREE.PerspectiveCamera(42, aspect, 4, 4200);
  const sunDir = new THREE.Vector3(-0.78, 0.24, -0.58).normalize();

  const skyGeo = new THREE.SphereGeometry(3200, 32, 18);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uSunDir: { value: sunDir.clone() } },
    vertexShader: `varying vec3 vD; void main(){ vD = normalize((modelMatrix * vec4(position,1.0)).xyz); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform vec3 uSunDir; varying vec3 vD;
      void main(){
        vec3 d = normalize(vD); float h = clamp(d.y,0.0,1.0);
        float sd = max(0.0, dot(d, normalize(uSunDir)));
        vec3 col = mix(mix(vec3(0.95,0.95,0.98), vec3(1.0,0.96,0.92), pow(sd,1.8)), vec3(0.87,0.90,0.96), smoothstep(0.0,0.55,h));
        col += vec3(1.0,0.92,0.82) * (pow(sd,6.0)*0.55 + pow(sd,32.0)*0.65);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  const grid = TERRAIN_SEGMENTS + 1;
  const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  const heights = new Float32Array(grid * grid);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i) - 340;
    const h = alpineHeight(x, z);
    pos.setZ(i, z);
    pos.setY(i, h);
    heights[i] = h;
  }
  geo.computeVertexNormals();
  geo.setAttribute('aShadow', new THREE.BufferAttribute(bakeShadows(heights, grid, TERRAIN_SIZE / TERRAIN_SEGMENTS, sunDir), 1));

  const mat = new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: sunDir.clone() } },
    vertexShader: `
      attribute float aShadow;
      varying vec3 vWp; varying vec3 vN; varying float vSh; varying float vH;
      void main(){ vWp = (modelMatrix * vec4(position,1.0)).xyz; vN = normalize(normal); vSh = aShadow; vH = position.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `
      uniform vec3 uSunDir; varying vec3 vWp; varying vec3 vN; varying float vSh; varying float vH;
      float h2(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float n2(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h2(i),h2(i+vec2(1,0)),f.x), mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x), f.y); }
      float rd(vec2 p){ return n2(p*0.055)*0.52 + n2(p*0.16)*0.30 + n2(p*0.44)*0.18; }
      void main(){
        vec3 bn = normalize(vN); float slope = 1.0 - clamp(bn.y,0.0,1.0);
        float d0 = rd(vWp.xz);
        vec3 n = normalize(bn + vec3(-(rd(vWp.xz+vec2(2.2,0.0))-d0)*1.65, 0.0, -(rd(vWp.xz+vec2(0.0,2.2))-d0)*1.65));
        vec3 sd = normalize(uSunDir); vec3 vd = normalize(cameraPosition - vWp);
        float rm = smoothstep(0.18,0.46,slope + d0*0.16);
        float hm = smoothstep(90.0,230.0,vH+d0*28.0);
        vec3 veg = mix(vec3(0.30,0.33,0.11), vec3(0.50,0.46,0.17), n2(vWp.xz*0.018));
        vec3 rk = mix(vec3(0.17,0.16,0.19), vec3(0.38,0.35,0.32), d0);
        vec3 alb = mix(veg, rk, rm);
        alb = mix(alb, vec3(0.76,0.67,0.51), hm*(0.45+0.35*(1.0-rm)));
        float sh = mix(0.20,1.0,smoothstep(0.12,0.86,vSh));
        float dl = max(0.0,dot(n,sd))*sh;
        float spec = pow(max(0.0,dot(n,normalize(sd+vd))),22.0)*sh*(0.28+0.58*rm);
        vec3 col = alb*vec3(0.44,0.49,0.66)*(0.40+0.60*clamp(n.y,0.0,1.0))*0.34 + alb*vec3(1.0,0.92,0.72)*dl*2.45 + vec3(1.0,0.92,0.72)*spec*0.92;
        col += vec3(0.32,0.24,0.09) * smoothstep(0.56,1.0,dl) * (0.5+0.5*hm);
        float dist = length(cameraPosition - vWp);
        float ff = clamp((1.0 - exp(-pow(dist*0.00072,1.52)))*(0.72+0.35*exp(-max(0.0,vH+35.0)*0.0020)),0.0,0.96);
        col = mix(col, mix(vec3(0.80,0.83,0.92), vec3(1.0,0.95,0.88), pow(max(0.0,dot(-vd,sd)),3.2)*0.65), ff);
        col = clamp((col*(2.51*col+0.03))/(col*(2.43*col+0.59)+0.14),0.0,1.0);
        gl_FragColor = vec4(col,1.0);
      }`,
  });
  scene.add(new THREE.Mesh(geo, mat));

  const tris = Math.round(geo.index.count / 3);
  return {
    scene,
    camera,
    tris,
    detail: `${TERRAIN_SEGMENTS}×${TERRAIN_SEGMENTS} lưới (${tris.toLocaleString('en-US')} tri)`,
    update(t) {
      const cx = -35 + Math.sin(t * 0.1) * 110;
      const cz = 560 - Math.sin(t * 0.07) * 90;
      const cy = 345 + Math.cos(t * 0.13) * 16;
      camera.position.set(cx, cy, cz);
      camera.lookAt(cx * 0.45 + 35, 92, -420);
    },
  };
}

// Renderer init
function detectSoftwareGl() {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(raw);
  } catch {
    return true;
  }
}
const isSoftwareGl = detectSoftwareGl();

const root = el('webgl-root');
const renderer = new THREE.WebGLRenderer({ antialias: !isSoftwareGl, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
root.appendChild(renderer.domElement);

const scenes = {
  grass: createGrassScene(window.innerWidth / window.innerHeight),
  terrain: createTerrainScene(window.innerWidth / window.innerHeight),
};

let activeScene = 'grass';
let phase = 'idle';
let mode = 'suite';
let runStartMs = 0;
let grassSamples = [];
let terrainSamples = [];
let pdfSamples = [];
let lastFrameMs = performance.now();
let lastHudMs = 0;
let smoothMs = 0;
const bootMs = performance.now();

// Virtualized PDF.js state
const pdfStageEl = el('pdf-stage');
const pdfScrollEl = el('pdf-scroll');
const pdfStatusEl = el('pdf-status');
const pdfStatusTextEl = el('pdf-status-text');
const pdfPagesEl = el('pdf-pages');
const pdfFileInputEl = el('pdf-file-input');

let pdfDoc = null;
let pdfLoadingTask = null;
let pdfTotalPages = 0;
let pdfPageAspect = 1.414;
let pdfPageW = 720;
let pdfPageH = 1018;
let pdfLoading = false;
let pdfError = '';
let pdfDocLabel = '100 mục (200 trang PDF)';
let pdfLoadToken = 0;
let pdfSlots = new Map();
let pdfActiveRenders = 0;
let pdfRenderedCount = 0;
let pdfRenderTimesMs = [];
let pdfRenderEventsMs = [];
let pdfPeakMemoryMb = null;
let pdfCurrentPage = 1;
let pdfDirection = 'down';
let pdfRunStartMs = 0;
let pdfColdResetDone = false;

function clearPdfCache() {
  for (const slot of pdfSlots.values()) {
    slot.cancelled = true;
    slot.div.remove();
  }
  pdfSlots.clear();
  pdfPagesEl.innerHTML = '';
}

function layoutPdfPages() {
  if (!pdfDoc || pdfTotalPages <= 0) return;
  const viewW = pdfScrollEl.clientWidth || window.innerWidth;
  pdfPageW = Math.min(760, Math.max(260, viewW - 40));
  pdfPageH = Math.round(pdfPageW * pdfPageAspect);
  const totalH = pdfTotalPages * (pdfPageH + PDF_PAGE_GAP_PX) - PDF_PAGE_GAP_PX;
  pdfPagesEl.style.width = `${pdfPageW}px`;
  pdfPagesEl.style.height = `${Math.max(0, totalH)}px`;
  const stride = pdfPageH + PDF_PAGE_GAP_PX;
  for (const [pageNum, slot] of pdfSlots.entries()) {
    slot.div.style.top = `${(pageNum - 1) * stride}px`;
    slot.div.style.width = `${pdfPageW}px`;
    slot.div.style.height = `${pdfPageH}px`;
  }
}

function resetPdfMetrics() {
  pdfRenderedCount = 0;
  pdfRenderTimesMs = [];
  pdfRenderEventsMs = [];
  pdfPeakMemoryMb = readHeapMemoryMb();
  pdfCurrentPage = 1;
  pdfDirection = 'down';
  pdfScrollEl.scrollTop = 0;
  clearPdfCache();
}

function setPdfStatus(msg, isHidden = false) {
  pdfStatusTextEl.textContent = msg;
  pdfStatusEl.classList.toggle('hidden', isHidden);
  pdfPagesEl.classList.toggle('hidden', !isHidden);
}

async function openPdfSource(source, labelText) {
  const token = ++pdfLoadToken;
  pdfLoading = true;
  pdfError = '';
  clearPdfCache();
  if (pdfDoc) {
    try {
      await pdfDoc.cleanup();
    } catch {}
    pdfDoc = null;
  }
  if (pdfLoadingTask) {
    try {
      await pdfLoadingTask.destroy();
    } catch {}
    pdfLoadingTask = null;
  }
  setPdfStatus('Đang nạp tài liệu PDF minh họa...', false);
  try {
    const task =
      source instanceof ArrayBuffer
        ? pdfjsLib.getDocument({ data: new Uint8Array(source) })
        : pdfjsLib.getDocument({ url: source });
    pdfLoadingTask = task;
    const doc = await task.promise;
    if (token !== pdfLoadToken) {
      task.destroy().catch(() => {});
      return;
    }
    pdfDoc = doc;
    pdfTotalPages = doc.numPages;
    const firstPage = await doc.getPage(1);
    if (token !== pdfLoadToken) return;
    const vp = firstPage.getViewport({ scale: 1 });
    pdfPageAspect = vp.width > 0 ? vp.height / vp.width : 1.414;
    pdfDocLabel =
      labelText ||
      (pdfTotalPages === 200 ? '100 mục (200 trang PDF)' : `${pdfTotalPages} trang PDF`);
    pdfLoading = false;
    setPdfStatus('', true);
    layoutPdfPages();
    syncPdfVisiblePages();
    if (activeScene === 'pdf') {
      el('detail-label').textContent = `PDF.js · ${pdfDocLabel}`;
    }
  } catch (err) {
    if (token !== pdfLoadToken) return;
    pdfLoading = false;
    pdfError = 'Không tải được file PDF mặc định. Vui lòng chọn file PDF trên thiết bị.';
    setPdfStatus(pdfError, false);
    if (activeScene === 'pdf') {
      el('detail-label').textContent = 'PDF.js · Chưa nạp tài liệu';
    }
  }
}

function ensurePdfLoaded() {
  if (pdfDoc || pdfLoading) return;
  openPdfSource(PDF_URL);
}

function getRollingPagesPerSec(nowMs) {
  const cutoff = nowMs - 2500;
  while (pdfRenderEventsMs.length && pdfRenderEventsMs[0] < cutoff) {
    pdfRenderEventsMs.shift();
  }
  if (!pdfRenderEventsMs.length) return 0;
  const elapsedSec =
    phase === 'running-pdf'
      ? Math.max(0.5, Math.min(2.5, (nowMs - pdfRunStartMs) / 1000))
      : 2.5;
  return pdfRenderEventsMs.length / elapsedSec;
}

async function renderPdfSlot(pageNum, slot) {
  if (!pdfDoc || slot.rendered || slot.rendering || slot.cancelled) return;
  slot.rendering = true;
  pdfActiveRenders++;
  const started = performance.now();
  try {
    const page = await pdfDoc.getPage(pageNum);
    if (slot.cancelled || !pdfDoc) return;
    const baseVp = page.getViewport({ scale: 1 });
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const scale = (pdfPageW / Math.max(1, baseVp.width)) * dpr;
    const viewport = page.getViewport({ scale });
    slot.canvas.width = Math.max(1, Math.floor(viewport.width));
    slot.canvas.height = Math.max(1, Math.floor(viewport.height));
    await page.render({ canvas: slot.canvas, viewport }).promise;
    if (slot.cancelled) return;
    slot.rendered = true;
    const finished = performance.now();
    pdfRenderedCount++;
    pdfRenderEventsMs.push(finished);
    pdfRenderTimesMs.push(finished - started);
    if (pdfRenderTimesMs.length > 240) pdfRenderTimesMs.shift();
    const mem = readHeapMemoryMb();
    if (mem !== null && (pdfPeakMemoryMb === null || mem > pdfPeakMemoryMb)) {
      pdfPeakMemoryMb = mem;
    }
  } catch {
    // Ignore aborted renders during eviction
  } finally {
    slot.rendering = false;
    pdfActiveRenders = Math.max(0, pdfActiveRenders - 1);
    if (activeScene === 'pdf') {
      syncPdfVisiblePages();
    }
  }
}

function syncPdfVisiblePages() {
  if (!pdfDoc || pdfTotalPages <= 0 || activeScene !== 'pdf') return;
  const scrollTop = pdfScrollEl.scrollTop;
  const viewH = pdfScrollEl.clientHeight || window.innerHeight;
  const stride = Math.max(1, pdfPageH + PDF_PAGE_GAP_PX);
  const firstVis = Math.max(1, Math.floor(scrollTop / stride) + 1);
  const lastVis = Math.min(pdfTotalPages, Math.ceil((scrollTop + viewH) / stride));
  const centerPage = Math.max(
    1,
    Math.min(pdfTotalPages, Math.floor((scrollTop + viewH * 0.35) / stride) + 1),
  );
  pdfCurrentPage = centerPage;

  const firstKeep = Math.max(1, firstVis - 1);
  const lastKeep = Math.min(pdfTotalPages, lastVis + 2);
  const now = performance.now();

  const candidates = [];
  for (let p = firstKeep; p <= lastKeep; p++) {
    let slot = pdfSlots.get(p);
    if (!slot) {
      const div = document.createElement('div');
      div.className = 'pdf-page-slot';
      div.style.top = `${(p - 1) * stride}px`;
      div.style.width = `${pdfPageW}px`;
      div.style.height = `${pdfPageH}px`;
      const canvas = document.createElement('canvas');
      const tag = document.createElement('span');
      tag.className = 'pdf-page-tag';
      tag.textContent = formatPdfPageLabel(p, pdfTotalPages);
      div.appendChild(canvas);
      div.appendChild(tag);
      pdfPagesEl.appendChild(div);
      slot = { div, canvas, rendered: false, rendering: false, cancelled: false, lastUsed: now };
      pdfSlots.set(p, slot);
    } else {
      slot.lastUsed = now;
    }
    if (!slot.rendered && !slot.rendering) {
      candidates.push({ pageNum: p, dist: Math.abs(p - centerPage), slot });
    }
  }

  candidates.sort((a, b) => a.dist - b.dist);
  for (const c of candidates) {
    if (pdfActiveRenders >= PDF_MAX_CONCURRENT_RENDERS) break;
    renderPdfSlot(c.pageNum, c.slot);
  }

  if (pdfSlots.size > PDF_MAX_CACHE_PAGES) {
    const evictable = Array.from(pdfSlots.entries())
      .filter(([p, s]) => (p < firstKeep || p > lastKeep) && !s.rendering)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    while (pdfSlots.size > PDF_MAX_CACHE_PAGES && evictable.length) {
      const [p, s] = evictable.shift();
      s.cancelled = true;
      s.div.remove();
      pdfSlots.delete(p);
    }
  }
}

pdfScrollEl.addEventListener('scroll', () => {
  if (activeScene === 'pdf' && phase !== 'running-pdf') {
    syncPdfVisiblePages();
  }
});

pdfFileInputEl?.addEventListener('change', async (ev) => {
  const file = ev.target.files?.[0];
  if (!file) return;
  try {
    const buf = await file.arrayBuffer();
    await openPdfSource(buf, file.name);
  } catch {}
});

function setPreview(id) {
  activeScene = id;
  el('nav-grass').classList.toggle('active', id === 'grass');
  el('nav-terrain').classList.toggle('active', id === 'terrain');
  el('nav-pdf').classList.toggle('active', id === 'pdf');
  el('card-grass').classList.toggle('active', id === 'grass');
  el('card-terrain').classList.toggle('active', id === 'terrain');
  el('card-pdf').classList.toggle('active', id === 'pdf');
  pdfStageEl.classList.toggle('hidden', id !== 'pdf');
  root.classList.toggle('hidden', id === 'pdf');
  if (id === 'grass') {
    el('idle-label').textContent = 'Bài 1 · Grass Rendering Test';
    el('detail-label').textContent = scenes.grass.detail;
  } else if (id === 'terrain') {
    el('idle-label').textContent = 'Bài 2 · Terrain Rendering Test';
    el('detail-label').textContent = scenes.terrain.detail;
  } else {
    el('idle-label').textContent = 'Bài 3 · PDF Scroll page Test';
    el('detail-label').textContent = pdfDoc
      ? `PDF.js · ${pdfDocLabel}`
      : pdfError
        ? 'PDF.js · Chưa nạp tài liệu'
        : 'PDF.js · Đang nạp...';
    ensurePdfLoaded();
    requestAnimationFrame(() => {
      layoutPdfPages();
      syncPdfVisiblePages();
    });
  }
}

function summarize(samples, trisFallback) {
  if (!samples.length) return null;
  const sorted = samples.map((s) => s.fps).sort((a, b) => a - b);
  const low1Count = Math.max(1, Math.floor(sorted.length * 0.01));
  const avgFps = samples.length / TEST_DURATION_SECONDS;
  const avgMs = samples.reduce((a, b) => a + b.ms, 0) / samples.length;
  const avgTriSec = samples.reduce((a, b) => a + b.triSec, 0) / samples.length;
  const peakTriSec = Math.max(...samples.map((s) => s.triSec));
  return {
    avgFps: Number(avgFps.toFixed(1)),
    avgMs: Number(avgMs.toFixed(1)),
    low1: Number((sorted.slice(0, low1Count).reduce((a, b) => a + b, 0) / low1Count).toFixed(1)),
    minFps: Number(sorted[0].toFixed(1)),
    maxFps: Number(sorted[sorted.length - 1].toFixed(1)),
    avgTriSec: Math.round(avgTriSec),
    peakTriSec: Math.round(peakTriSec),
    tris: trisFallback,
  };
}

function summarizePdf(samples) {
  const base = summarize(samples, 0);
  if (!base) return null;
  const avgPageRenderMs = pdfRenderTimesMs.length
    ? Number((pdfRenderTimesMs.reduce((a, b) => a + b, 0) / pdfRenderTimesMs.length).toFixed(1))
    : 0;
  return {
    ...base,
    pagesRendered: pdfRenderedCount,
    pagesPerSec: Number((pdfRenderedCount / TEST_DURATION_SECONDS).toFixed(2)),
    avgPageRenderMs,
    peakMemoryMb: pdfPeakMemoryMb !== null ? Number(pdfPeakMemoryMb.toFixed(1)) : null,
    pdfPageCount: pdfTotalPages,
  };
}

function calculateScore(g, t, p) {
  const parts = [];
  if (g) parts.push(g.avgFps * 6 + g.low1 * 2);
  if (t) parts.push(t.avgFps * 5 + t.avgTriSec / 1e5);
  if (p) parts.push(p.avgFps * 5 + p.pagesPerSec * 25);
  if (!parts.length) return 0;
  return Math.round(parts.reduce((a, b) => a + b, 0) / parts.length);
}

function loadHistory() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function showResults(record) {
  const history = loadHistory();
  const display = record || history[0];
  const body = el('results-body');
  if (!display) {
    body.innerHTML = `<p style="color:#98a6b5">Chưa có kết quả benchmark nào được lưu trên thiết bị này.</p>`;
  } else {
    const g = display.grass;
    const t = display.terrain;
    const p = display.pdf;
    const rows = history
      .slice(0, 8)
      .map(
        (r) => `
        <tr>
          <td>${new Date(r.ts).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
          <td class="num">${r.grass ? r.grass.avgFps.toFixed(1) : '—'}</td>
          <td class="num">${r.terrain ? r.terrain.avgFps.toFixed(1) : '—'}</td>
          <td class="num">${r.pdf ? r.pdf.avgFps.toFixed(1) : '—'}</td>
          <td class="num">${r.pdf ? formatPagesPerSec(r.pdf.pagesPerSec) : '—'}</td>
          <td class="num">${r.score}</td>
        </tr>`,
      )
      .join('');
    body.innerHTML = `
      <div class="summary-bar">
        <div>
          <p class="eyebrow">Điểm tổng hợp</p>
          <span class="score-num">${display.score}</span>
        </div>
        <button id="rerun-btn" type="button" class="btn-primary">Chạy lại (90s)</button>
      </div>
      <div class="results-grid">
        <div class="result-card">
          <p class="eyebrow">Bài 1 · 30s · Đơn vị: FPS</p>
          <h3>Grass Rendering Test</h3>
          ${g ? `<div class="stat-grid">
            <div><p class="eyebrow">Avg FPS</p><p class="stat-val">${g.avgFps.toFixed(1)}</p></div>
            <div><p class="eyebrow">1% Low</p><p class="stat-val">${g.low1.toFixed(1)}</p></div>
            <div><p class="eyebrow">Min / Max</p><p class="stat-val">${g.minFps.toFixed(0)} / ${g.maxFps.toFixed(0)}</p></div>
            <div><p class="eyebrow">Triangles/frame</p><p class="stat-val">${g.tris.toLocaleString('en-US')}</p></div>
          </div>` : `<p class="eyebrow">Chưa chạy bài 1</p>`}
        </div>
        <div class="result-card">
          <p class="eyebrow">Bài 2 · 30s · FPS, Triangles/s</p>
          <h3>Terrain Rendering Test</h3>
          ${t ? `<div class="stat-grid">
            <div><p class="eyebrow">Avg FPS</p><p class="stat-val">${t.avgFps.toFixed(1)}</p></div>
            <div><p class="eyebrow">Avg Tri/s</p><p class="stat-val">${formatTriPerSec(t.avgTriSec)}</p></div>
            <div><p class="eyebrow">Peak Tri/s</p><p class="stat-val">${formatTriPerSec(t.peakTriSec)}</p></div>
            <div><p class="eyebrow">1% Low</p><p class="stat-val">${t.low1.toFixed(1)}</p></div>
          </div>` : `<p class="eyebrow">Chưa chạy bài 2</p>`}
        </div>
        <div class="result-card">
          <p class="eyebrow">Bài 3 · 30s · PDF.js · Trung bình</p>
          <h3>PDF Scroll page Test</h3>
          ${p ? `<div class="stat-grid">
            <div><p class="eyebrow">Avg FPS</p><p class="stat-val">${p.avgFps.toFixed(1)}</p></div>
            <div><p class="eyebrow">Trang/giây</p><p class="stat-val">${formatPagesPerSec(p.pagesPerSec)}</p></div>
            <div><p class="eyebrow">ms/frame</p><p class="stat-val">${p.avgMs.toFixed(1)} ms</p></div>
            <div><p class="eyebrow">${p.peakMemoryMb !== null ? 'Bộ nhớ đỉnh' : 'Render/trang'}</p><p class="stat-val">${p.peakMemoryMb !== null ? `${p.peakMemoryMb.toFixed(0)} MB` : `${p.avgPageRenderMs.toFixed(1)} ms`}</p></div>
          </div>` : `<p class="eyebrow">Chưa chạy bài 3</p>`}
        </div>
      </div>
      <table class="history-table">
        <thead><tr><th>Thời gian</th><th class="num">Grass FPS</th><th class="num">Terrain FPS</th><th class="num">PDF FPS</th><th class="num">PDF Trang/s</th><th class="num">Điểm</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    el('rerun-btn')?.addEventListener('click', () => startRun('suite'));
  }
  el('results-modal').classList.remove('hidden');
}

function setUiState(next) {
  const idle = next === 'idle';
  const count = next === 'countdown';
  const run = next === 'running-grass' || next === 'running-terrain' || next === 'running-pdf';
  const runPdf = next === 'running-pdf';
  el('top-bar').classList.toggle('hidden', !idle);
  el('idle-readout').classList.toggle('hidden', !idle);
  el('dock-wrap').classList.toggle('hidden', !idle);
  el('countdown-overlay').classList.toggle('hidden', !count);
  el('run-hud-left').classList.toggle('hidden', !run);
  el('run-hud-right').classList.toggle('hidden', !run);
  el('progress-rail').classList.toggle('hidden', !run);
  el('run-sub2-box').classList.toggle('hidden', !runPdf);
  el('run-extra').classList.toggle('hidden', !runPdf);
  pdfScrollEl.classList.toggle('running', runPdf);
}

function updateForceLandscape() {
  const active =
    phase === 'countdown' ||
    phase === 'running-grass' ||
    phase === 'running-terrain' ||
    phase === 'running-pdf';
  const isPortrait = window.innerHeight > window.innerWidth;
  document.body.classList.toggle('force-landscape', active && isPortrait);
  document.body.dataset.landscape = active && isPortrait ? 'rotated' : 'natural';
  requestAnimationFrame(() => {
    resizeRenderer();
    if (activeScene === 'pdf') {
      layoutPdfPages();
      syncPdfVisiblePages();
    }
  });
}

function resizeRenderer() {
  const w = Math.max(1, root.clientWidth || window.innerWidth);
  const h = Math.max(1, root.clientHeight || window.innerHeight);
  renderer.setSize(w, h);
  scenes.grass.camera.aspect = w / h;
  scenes.grass.camera.updateProjectionMatrix();
  scenes.terrain.camera.aspect = w / h;
  scenes.terrain.camera.updateProjectionMatrix();
}

async function enterFullscreenAndLandscape() {
  try {
    const docEl = document.documentElement;
    if (!document.fullscreenElement && docEl.requestFullscreen) {
      await docEl.requestFullscreen({ navigationUI: 'hide' }).catch(async () => {
        await docEl.requestFullscreen?.().catch(() => {});
      });
    }
  } catch {}
  try {
    if (screen.orientation && typeof screen.orientation.lock === 'function') {
      await screen.orientation.lock('landscape');
    }
  } catch {}
}

function exitFullscreenAndUnlock() {
  document.body.classList.remove('force-landscape');
  document.body.dataset.landscape = 'natural';
  try {
    screen.orientation?.unlock?.();
  } catch {}
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
  requestAnimationFrame(() => {
    resizeRenderer();
    if (activeScene === 'pdf') {
      layoutPdfPages();
      syncPdfVisiblePages();
    }
  });
}

function startRun(runMode) {
  mode = runMode;
  grassSamples = [];
  terrainSamples = [];
  pdfSamples = [];
  pdfColdResetDone = false;
  runStartMs = performance.now();
  phase = 'countdown';
  el('results-modal').classList.add('hidden');
  const startScene = mode === 'terrain' ? 'terrain' : mode === 'pdf' ? 'pdf' : 'grass';
  setPreview(startScene);
  if (mode === 'suite' || mode === 'pdf') {
    ensurePdfLoaded();
  }
  setUiState('countdown');
  updateForceLandscape();
  enterFullscreenAndLandscape().then(() => updateForceLandscape());
}

function stopRun() {
  phase = 'idle';
  setUiState('idle');
  exitFullscreenAndUnlock();
}

function finishRun() {
  phase = 'idle';
  setUiState('idle');
  exitFullscreenAndUnlock();
  const g = mode === 'suite' || mode === 'grass' ? summarize(grassSamples, scenes.grass.tris) : null;
  const t = mode === 'suite' || mode === 'terrain' ? summarize(terrainSamples, scenes.terrain.tris) : null;
  const p = mode === 'suite' || mode === 'pdf' ? summarizePdf(pdfSamples) : null;
  const score = calculateScore(g, t, p);
  const record = { ts: Date.now(), mode, grass: g, terrain: t, pdf: p, score };
  try {
    const next = [record, ...loadHistory()].slice(0, 12);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  showResults(record);
}

el('nav-grass').addEventListener('click', () => setPreview('grass'));
el('nav-terrain').addEventListener('click', () => setPreview('terrain'));
el('nav-pdf').addEventListener('click', () => setPreview('pdf'));
el('preview-grass-btn').addEventListener('click', () => setPreview('grass'));
el('preview-terrain-btn').addEventListener('click', () => setPreview('terrain'));
el('preview-pdf-btn').addEventListener('click', () => setPreview('pdf'));
el('start-suite-btn').addEventListener('click', () => startRun('suite'));
el('dock-start-btn').addEventListener('click', () => startRun('suite'));
el('run-grass-btn').addEventListener('click', () => startRun('grass'));
el('run-terrain-btn').addEventListener('click', () => startRun('terrain'));
el('run-pdf-btn').addEventListener('click', () => startRun('pdf'));
el('cancel-countdown-btn').addEventListener('click', stopRun);
el('stop-run-btn').addEventListener('click', stopRun);
el('nav-results').addEventListener('click', () => showResults(null));
el('dock-results-btn').addEventListener('click', () => showResults(null));
el('close-results-btn').addEventListener('click', () => el('results-modal').classList.add('hidden'));
el('dock-toggle').addEventListener('click', () => {
  const wrap = el('dock-wrap');
  const collapsed = wrap.classList.toggle('collapsed');
  el('dock-toggle').textContent = collapsed ? 'Hiện bảng điều khiển' : 'Ẩn bảng điều khiển';
  el('dock-toggle').setAttribute('aria-expanded', String(!collapsed));
});

window.addEventListener('resize', () => {
  updateForceLandscape();
  resizeRenderer();
  if (activeScene === 'pdf') {
    layoutPdfPages();
    syncPdfVisiblePages();
  }
});
window.addEventListener('orientationchange', () => {
  updateForceLandscape();
  resizeRenderer();
  if (activeScene === 'pdf') {
    layoutPdfPages();
    syncPdfVisiblePages();
  }
});

function animate() {
  const now = performance.now();
  const dtMs = Math.max(1, now - lastFrameMs);
  lastFrameMs = now;
  const elapsed = (now - bootMs) / 1000;

  if (phase !== 'idle') {
    const runSec = (now - runStartMs) / 1000;
    if (runSec < COUNTDOWN_SECONDS) {
      phase = 'countdown';
      el('countdown-digit').textContent = String(Math.max(1, Math.ceil(COUNTDOWN_SECONDS - runSec)));
      el('countdown-subtitle').textContent =
        mode === 'suite' ? 'Chuẩn bị chạy tự động 90s toàn màn hình' : 'Chuẩn bị chạy bài test 30s';
      el('countdown-test').textContent =
        mode === 'terrain'
          ? 'Bài 2 · Terrain Rendering Test'
          : mode === 'pdf'
            ? 'Bài 3 · PDF Scroll page Test'
            : 'Bài 1 · Grass Rendering Test';
    } else {
      const testSec = runSec - COUNTDOWN_SECONDS;
      const totalSec = mode === 'suite' ? FULL_SUITE_SECONDS : TEST_DURATION_SECONDS;
      if (testSec >= totalSec) {
        finishRun();
      } else {
        let nextPhase = 'running-grass';
        if (mode === 'suite') {
          if (testSec >= TEST_DURATION_SECONDS * 2) nextPhase = 'running-pdf';
          else if (testSec >= TEST_DURATION_SECONDS) nextPhase = 'running-terrain';
          else nextPhase = 'running-grass';
        } else if (mode === 'terrain') {
          nextPhase = 'running-terrain';
        } else if (mode === 'pdf') {
          nextPhase = 'running-pdf';
        }

        if (phase !== nextPhase) {
          phase = nextPhase;
          const nextScene =
            nextPhase === 'running-terrain'
              ? 'terrain'
              : nextPhase === 'running-pdf'
                ? 'pdf'
                : 'grass';
          setPreview(nextScene);
          setUiState(nextPhase);
          if (nextPhase === 'running-pdf' && !pdfColdResetDone) {
            pdfColdResetDone = true;
            pdfRunStartMs = now;
            resetPdfMetrics();
            layoutPdfPages();
            syncPdfVisiblePages();
          }
        }

        const pSec =
          mode === 'suite'
            ? phase === 'running-pdf'
              ? testSec - TEST_DURATION_SECONDS * 2
              : phase === 'running-terrain'
                ? testSec - TEST_DURATION_SECONDS
                : testSec
            : testSec;

        el('run-title').textContent =
          mode === 'suite'
            ? phase === 'running-grass'
              ? 'Bài 1/3 · Grass Rendering Test'
              : phase === 'running-terrain'
                ? 'Bài 2/3 · Terrain Rendering Test'
                : 'Bài 3/3 · PDF Scroll page Test'
            : phase === 'running-grass'
              ? 'Grass Rendering Test'
              : phase === 'running-terrain'
                ? 'Terrain Rendering Test'
                : 'PDF Scroll page Test';
        el('run-phase-clock').textContent = `${formatClock(pSec)} / 0:30`;
        el('run-total-clock').textContent = mode === 'suite' ? `Tổng ${formatClock(testSec)} / 1:30` : '';
        el('progress-fill').style.width = `${Math.min(100, (testSec / totalSec) * 100).toFixed(2)}%`;
        el('progress-fill').style.background =
          phase === 'running-grass'
            ? '#78b326'
            : phase === 'running-terrain'
              ? '#e6be6c'
              : '#5fa8ff';

        if (phase === 'running-pdf' && pdfDoc) {
          const maxScroll = Math.max(0, pdfScrollEl.scrollHeight - pdfScrollEl.clientHeight);
          const pos = computeAutoScrollPosition(pSec, maxScroll, TEST_DURATION_SECONDS);
          pdfScrollEl.scrollTop = pos.scrollTop;
          pdfDirection = pos.direction;
          syncPdfVisiblePages();
        }
      }
    }
  }

  let tris = 0;
  if (activeScene !== 'pdf') {
    const sc = scenes[activeScene];
    sc.update(elapsed);
    renderer.render(sc.scene, sc.camera);
    tris = renderer.info.render.triangles || sc.tris;
  }

  const instFps = Math.min(240, 1000 / dtMs);
  smoothMs = smoothMs === 0 ? dtMs : smoothMs * 0.8 + dtMs * 0.2;
  const smoothFps = Math.min(240, 1000 / Math.max(1, smoothMs));
  const triSec = tris * instFps;
  const rollingPagesSec = activeScene === 'pdf' ? getRollingPagesPerSec(now) : 0;

  if (phase === 'running-grass') grassSamples.push({ fps: instFps, ms: dtMs, triSec });
  if (phase === 'running-terrain') terrainSamples.push({ fps: instFps, ms: dtMs, triSec });
  if (phase === 'running-pdf') {
    const mem = readHeapMemoryMb();
    if (mem !== null && (pdfPeakMemoryMb === null || mem > pdfPeakMemoryMb)) {
      pdfPeakMemoryMb = mem;
    }
    pdfSamples.push({ fps: instFps, ms: dtMs, triSec: 0, pagesPerSec: rollingPagesSec });
  }

  if (now - lastHudMs >= 160) {
    lastHudMs = now;
    el('idle-fps').textContent = `${smoothFps.toFixed(1)} FPS`;
    el('idle-sub').textContent =
      activeScene === 'pdf'
        ? pdfDoc
          ? `${formatPdfPageLabel(pdfCurrentPage, pdfTotalPages)}`
          : 'PDF.js'
        : formatTriPerSec(tris * smoothFps);
    el('run-fps').textContent = smoothFps.toFixed(1);
    if (phase === 'running-terrain') {
      el('run-sub-label').textContent = 'Triangles/s';
      el('run-sub-val').textContent = formatTriPerSec(tris * smoothFps);
    } else if (phase === 'running-pdf') {
      el('run-sub-label').textContent = 'ms/frame';
      el('run-sub-val').textContent = `${smoothMs.toFixed(1)} ms`;
      el('run-sub2-val').textContent = formatPagesPerSec(rollingPagesSec);
      const dirText = pdfDirection === 'down' ? 'Cuộn xuống ↓' : 'Cuộn lên ↑';
      el('run-extra').textContent = pdfDoc
        ? `${formatPdfPageLabel(pdfCurrentPage, pdfTotalPages)} · ${dirText}`
        : 'Đang nạp PDF...';
    } else {
      el('run-sub-label').textContent = 'Frame time';
      el('run-sub-val').textContent = `${smoothMs.toFixed(1)} ms`;
    }
  }

  if (isSoftwareGl && activeScene !== 'pdf') {
    afterDraw(animate);
  } else {
    requestAnimationFrame(animate);
  }
}

function afterDraw(cb) {
  const gl = renderer.getContext();
  if (typeof gl.fenceSync === 'function') {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        setTimeout(poll, 8);
      } else {
        if (sync) gl.deleteSync(sync);
        setTimeout(cb, 80);
      }
    };
    setTimeout(poll, 8);
  } else {
    setTimeout(cb, 80);
  }
}

const initParams = new URLSearchParams(window.location.search);
const initTest = initParams.get('test');
if (initTest === 'terrain' || initTest === 'pdf') {
  setPreview(initTest);
} else {
  setPreview('grass');
}
if (initParams.get('autostart') === '1') {
  startRun(initTest === 'grass' || initTest === 'terrain' || initTest === 'pdf' ? initTest : 'suite');
}
animate();
