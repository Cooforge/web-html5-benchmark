import * as THREE from 'three';

const COUNTDOWN_SECONDS = 3;
const TEST_DURATION_SECONDS = 30;
const BLADE_COUNT = 48000;
const TERRAIN_SEGMENTS = 280;
const TERRAIN_SIZE = 2200;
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

function createGrassScene(aspect) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#edf3f7');
  const camera = new THREE.PerspectiveCamera(42, aspect, 0.2, 420);

  // Soft overcast sky dome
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

  // Rolling ground base cropped cleanly inside the grass crest so tips bristle against sky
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
  const gMat = new THREE.MeshBasicMaterial({ color: 0x1d3408 });
  scene.add(new THREE.Mesh(gGeo, gMat));

  // Curved tapered instanced grass blades (48,000 × 3 tris)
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
const root = el('webgl-root');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
root.appendChild(renderer.domElement);

const scenes = {
  grass: createGrassScene(window.innerWidth / window.innerHeight),
  terrain: createTerrainScene(window.innerWidth / window.innerHeight),
};

let activeScene = 'grass';
let phase = 'idle'; // idle | countdown | running-grass | running-terrain
let mode = 'suite'; // suite | grass | terrain
let runStartMs = 0;
let grassSamples = [];
let terrainSamples = [];
let lastFrameMs = performance.now();
let lastHudMs = 0;
let smoothFps = 0;
const bootMs = performance.now();
const isTouch = window.matchMedia('(pointer: coarse)').matches;

function setPreview(id) {
  activeScene = id;
  el('nav-grass').classList.toggle('active', id === 'grass');
  el('nav-terrain').classList.toggle('active', id === 'terrain');
  el('card-grass').classList.toggle('active', id === 'grass');
  el('card-terrain').classList.toggle('active', id === 'terrain');
  el('idle-label').textContent = id === 'grass' ? 'Bài 1 · Grass Rendering Test' : 'Bài 2 · Terrain Rendering Test';
  el('detail-label').textContent = scenes[id].detail;
}

function summarize(samples, trisFallback) {
  if (!samples.length) return null;
  const sorted = samples.map((s) => s.fps).sort((a, b) => a - b);
  const low1Count = Math.max(1, Math.floor(sorted.length * 0.01));
  const avgFps = samples.length / TEST_DURATION_SECONDS;
  const avgTriSec = samples.reduce((a, b) => a + b.triSec, 0) / samples.length;
  const peakTriSec = Math.max(...samples.map((s) => s.triSec));
  return {
    avgFps: Number(avgFps.toFixed(1)),
    low1: Number((sorted.slice(0, low1Count).reduce((a, b) => a + b, 0) / low1Count).toFixed(1)),
    minFps: Number(sorted[0].toFixed(1)),
    maxFps: Number(sorted[sorted.length - 1].toFixed(1)),
    avgTriSec: Math.round(avgTriSec),
    peakTriSec: Math.round(peakTriSec),
    tris: trisFallback,
  };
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
    const rows = history
      .slice(0, 8)
      .map(
        (r) => `
        <tr>
          <td>${new Date(r.ts).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td>
          <td class="num">${r.grass ? r.grass.avgFps.toFixed(1) : '—'}</td>
          <td class="num">${r.terrain ? r.terrain.avgFps.toFixed(1) : '—'}</td>
          <td class="num">${r.terrain ? formatTriPerSec(r.terrain.avgTriSec) : '—'}</td>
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
        <button id="rerun-btn" type="button" class="btn-primary">Chạy lại (60s)</button>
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
      </div>
      <table class="history-table">
        <thead><tr><th>Thời gian</th><th class="num">Grass FPS</th><th class="num">Terrain FPS</th><th class="num">Terrain Tri/s</th><th class="num">Điểm</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
    el('rerun-btn')?.addEventListener('click', () => startRun('suite'));
  }
  el('results-modal').classList.remove('hidden');
}

function setUiState(next) {
  const idle = next === 'idle';
  const count = next === 'countdown';
  const run = next === 'running-grass' || next === 'running-terrain';
  el('top-bar').classList.toggle('hidden', !idle);
  el('idle-readout').classList.toggle('hidden', !idle);
  el('dock-wrap').classList.toggle('hidden', !idle);
  el('countdown-overlay').classList.toggle('hidden', !count);
  el('run-hud-left').classList.toggle('hidden', !run);
  el('run-hud-right').classList.toggle('hidden', !run);
  el('progress-rail').classList.toggle('hidden', !run);
}

function startRun(runMode) {
  mode = runMode;
  grassSamples = [];
  terrainSamples = [];
  runStartMs = performance.now();
  phase = 'countdown';
  el('results-modal').classList.add('hidden');
  setPreview(mode === 'terrain' ? 'terrain' : 'grass');
  setUiState('countdown');
  applyViewport();
  lockLandscape();
}

// Toàn màn hình rồi khóa ngang (khóa hướng chỉ chạy được khi đã toàn màn hình)
async function lockLandscape() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.();
  } catch {}
  if (phase === 'idle') return releaseLandscape(); // đã bấm Hủy trong lúc chờ
  try {
    // 'landscape-primary': khóa cứng một chiều, con quay không xoay được nữa
    await screen.orientation.lock('landscape-primary');
  } catch {
    // Thiết bị không hỗ trợ: applyViewport() sẽ xoay giao diện bằng CSS
  }
}

function releaseLandscape() {
  try {
    screen.orientation?.unlock?.();
  } catch {}
  if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
}

function stopRun() {
  phase = 'idle';
  setUiState('idle');
  releaseLandscape();
  applyViewport();
}

function finishRun() {
  phase = 'idle';
  setUiState('idle');
  releaseLandscape();
  applyViewport();
  const g = mode === 'suite' || mode === 'grass' ? summarize(grassSamples, scenes.grass.tris) : null;
  const t = mode === 'suite' || mode === 'terrain' ? summarize(terrainSamples, scenes.terrain.tris) : null;
  const score = Math.round(
    g && t
      ? (g.avgFps * 6 + g.low1 * 2) * 0.5 + (t.avgFps * 5 + t.avgTriSec / 1e5) * 0.5
      : g
        ? g.avgFps * 6 + g.low1 * 2
        : t
          ? t.avgFps * 5 + t.avgTriSec / 1e5
          : 0,
  );
  const record = { ts: Date.now(), mode, grass: g, terrain: t, score };
  try {
    const next = [record, ...loadHistory()].slice(0, 12);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {}
  showResults(record);
}

// Wire controls
el('nav-grass').addEventListener('click', () => setPreview('grass'));
el('nav-terrain').addEventListener('click', () => setPreview('terrain'));
el('preview-grass-btn').addEventListener('click', () => setPreview('grass'));
el('preview-terrain-btn').addEventListener('click', () => setPreview('terrain'));
el('start-suite-btn').addEventListener('click', () => startRun('suite'));
el('dock-start-btn').addEventListener('click', () => startRun('suite'));
el('run-grass-btn').addEventListener('click', () => startRun('grass'));
el('run-terrain-btn').addEventListener('click', () => startRun('terrain'));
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

function applyViewport() {
  // Đang chạy test mà màn hình cảm ứng vẫn dọc thì tự xoay giao diện 90°
  const rotate = phase !== 'idle' && isTouch && window.innerHeight > window.innerWidth;
  const w = rotate ? window.innerHeight : window.innerWidth;
  const h = rotate ? window.innerWidth : window.innerHeight;
  const html = document.documentElement;
  html.classList.toggle('force-landscape', rotate);
  html.style.setProperty('--app-w', `${w}px`);
  html.style.setProperty('--app-h', `${h}px`);
  renderer.setSize(w, h);
  scenes.grass.camera.aspect = w / h;
  scenes.grass.camera.updateProjectionMatrix();
  scenes.terrain.camera.aspect = w / h;
  scenes.terrain.camera.updateProjectionMatrix();
}

window.addEventListener('resize', applyViewport);

function animate() {
  requestAnimationFrame(animate);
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
        mode === 'suite' ? 'Chuẩn bị chạy tự động 60s toàn màn hình' : 'Chuẩn bị chạy bài test 30s';
      el('countdown-test').textContent =
        mode === 'terrain' ? 'Bài 2 · Terrain Rendering Test' : 'Bài 1 · Grass Rendering Test';
    } else {
      const testSec = runSec - COUNTDOWN_SECONDS;
      const totalSec = mode === 'suite' ? TEST_DURATION_SECONDS * 2 : TEST_DURATION_SECONDS;
      if (testSec >= totalSec) {
        finishRun();
      } else if (mode === 'suite' && testSec >= TEST_DURATION_SECONDS) {
        if (phase !== 'running-terrain') {
          phase = 'running-terrain';
          setPreview('terrain');
          setUiState(phase);
        }
      } else if (mode === 'terrain') {
        if (phase !== 'running-terrain') {
          phase = 'running-terrain';
          setPreview('terrain');
          setUiState(phase);
        }
      } else if (phase !== 'running-grass') {
        phase = 'running-grass';
        setPreview('grass');
        setUiState(phase);
      }

      if (phase === 'running-grass' || phase === 'running-terrain') {
        const pSec = mode === 'suite' && phase === 'running-terrain' ? testSec - TEST_DURATION_SECONDS : testSec;
        el('run-title').textContent =
          mode === 'suite'
            ? phase === 'running-grass'
              ? 'Bài 1/2 · Grass Rendering Test'
              : 'Bài 2/2 · Terrain Rendering Test'
            : phase === 'running-grass'
              ? 'Grass Rendering Test'
              : 'Terrain Rendering Test';
        el('run-phase-clock').textContent = `${formatClock(pSec)} / 0:30`;
        el('run-total-clock').textContent = mode === 'suite' ? `Tổng ${formatClock(testSec)} / 1:00` : '';
        el('progress-fill').style.width = `${Math.min(100, (testSec / totalSec) * 100).toFixed(2)}%`;
        el('progress-fill').style.background = phase === 'running-grass' ? '#78b326' : '#e6be6c';
      }
    }
  }

  const sc = scenes[activeScene];
  sc.update(elapsed);
  renderer.render(sc.scene, sc.camera);

  const instFps = Math.min(240, 1000 / dtMs);
  smoothFps = smoothFps === 0 ? instFps : smoothFps * 0.85 + instFps * 0.15;
  const tris = renderer.info.render.triangles || sc.tris;
  const triSec = tris * instFps;

  if (phase === 'running-grass') grassSamples.push({ fps: instFps, ms: dtMs, triSec });
  if (phase === 'running-terrain') terrainSamples.push({ fps: instFps, ms: dtMs, triSec });

  if (now - lastHudMs >= 160) {
    lastHudMs = now;
    el('idle-fps').textContent = `${smoothFps.toFixed(1)} FPS`;
    el('idle-tri').textContent = formatTriPerSec(tris * smoothFps);
    el('run-fps').textContent = smoothFps.toFixed(1);
    if (phase === 'running-terrain') {
      el('run-sub-label').textContent = 'Triangles/s';
      el('run-sub-val').textContent = formatTriPerSec(tris * smoothFps);
    } else {
      el('run-sub-label').textContent = 'Frame time';
      el('run-sub-val').textContent = `${dtMs.toFixed(1)} ms`;
    }
  }
}

setPreview('grass');
animate();
