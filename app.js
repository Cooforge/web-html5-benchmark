(() => {
  'use strict';

  const DURATION_SEC = 30;
  const FHD_W = 1920;
  const FHD_H = 1080;
  const STORAGE_KEY = 'html5_gpu_benchmark_history_v1';

  const TESTS = [
    {
      id: 'aquarium',
      title: '1. WebGL Aquarium Test',
      tech: 'WebGL2',
      load: 'Trung bình – Cao',
      desc: 'Kiểm tra hiệu năng GPU dựng 10.000 cá 3D bơi theo đàn dưới mái vòm kính, đáy đá, xác tàu và san hô.',
    },
    {
      id: 'ocean',
      title: '2. Ocean Wave Rendering Test',
      tech: 'WebGL2 / WebGPU',
      load: 'Cao',
      desc: 'Kiểm tra GPU dựng sóng biển đa phổ Gerstner 3D, bọt sóng trắng, phản xạ Fresnel và bầu trời Rayleigh.',
    },
    {
      id: 'grass',
      title: '3. Grass Field Test',
      tech: 'WebGL2 / WebGPU',
      load: 'Cao',
      desc: 'Kiểm tra GPU dựng 100.000 ngọn cỏ 3D chuyển động theo từng đợt gió với ánh sáng tán xạ.',
    },
    {
      id: 'volume',
      title: '4. Volume Shader BM',
      tech: 'WebGPU / WebGL2',
      load: 'Cao – Rất cao',
      desc: 'Kiểm tra hiệu năng GPU xử lý shader raymarching fractal Mandelbulb 3D phức tạp trên nền đen sâu.',
    },
    {
      id: 'sobel',
      title: '5. GPU Edge Detection Test',
      tech: 'WebGL2 / WebGPU',
      load: 'Trung bình – Cao',
      desc: 'Kiểm tra GPU xử lý phát hiện cạnh hình ảnh theo thời gian thực bằng thuật toán Sobel 3×3 qua FBO 2 lượt.',
    },
    {
      id: 'terrain',
      title: '6. 3D Terrain Rendering Test',
      tech: 'WebGL2 / WebGPU',
      load: 'Cao',
      desc: 'Kiểm tra GPU dựng lưới địa hình đồi núi 3D đa quãng tám, ánh nắng vàng xiên góc và sương mù chiều sâu.',
    },
    {
      id: 'city',
      title: '7. 3D City Rendering Test',
      tech: 'WebGL2 / WebGPU',
      load: 'Cao – Rất cao',
      desc: 'Kiểm tra GPU dựng instanced 1.024 tòa nhà cao tầng, đèn đường vàng phát sáng, ống dẫn uốn lượn và sương mù.',
    },
  ];

  const state = {
    fishCount: 10000,
    grassCount: 100000,
    waveIntensity: 1.0,
    fractalSteps: 80,
    sobelStrength: 2.0,
    sobelViewMode: 'edges',
    lockFhd: true,
    queue: [],
    queueIndex: 0,
    results: [],
    activeId: null,
    activeCleanup: null,
    countdownTimer: null,
    gpuName: 'GPU',
    isSoftwareGl: false,
  };

  const $ = (id) => document.getElementById(id);

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function seededRandom(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function detectGpu() {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { name: 'Không hỗ trợ WebGL', api: 'None', webgpu: 'gpu' in navigator, sw: true };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const sw = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(raw);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return {
      name: raw,
      api: c.getContext('webgl2') ? 'WebGL 2.0' : 'WebGL 1.0',
      webgpu: 'gpu' in navigator,
      sw,
    };
  }

  function computeMegapixelsPerSec(w, h, fps) {
    if (fps <= 0 || w <= 0 || h <= 0 || !Number.isFinite(fps)) return 0;
    return (w * h * fps) / 1000000;
  }

  function computeTrianglesPerSec(tris, fps) {
    if (fps <= 0 || tris <= 0 || !Number.isFinite(fps)) return 0;
    return tris * fps;
  }

  function formatTrianglesPerSec(tps) {
    if (tps <= 0 || !Number.isFinite(tps)) return '0';
    if (tps >= 1000000) return `${(tps / 1000000).toFixed(2)}M`;
    if (tps >= 1000) return `${(tps / 1000).toFixed(1)}K`;
    return `${Math.round(tps)}`;
  }

  function workloadFactor(id) {
    if (id === 'aquarium') return 0.65 + 0.95 * (Math.log10(clamp(state.fishCount, 10, 30000)) / Math.log10(30000));
    if (id === 'ocean') return 1.05 + 0.2 * (clamp(state.waveIntensity, 0.5, 2.0) - 1.0);
    if (id === 'grass') return 0.75 + 0.85 * (clamp(state.grassCount, 10000, 200000) / 120000);
    if (id === 'volume') return 1.25 + 0.6 * (clamp(state.fractalSteps, 40, 128) / 80);
    if (id === 'terrain') return 1.25;
    if (id === 'city') return 1.45;
    return 1.0;
  }

  function computeOnePercentLow(samples) {
    if (!samples.length) return 0;
    const sorted = samples.slice().sort((a, b) => b - a);
    const n = Math.max(1, Math.ceil(sorted.length * 0.01));
    let sum = 0;
    for (let i = 0; i < n; i++) sum += sorted[i];
    return sum > 0 ? 1000 / (sum / n) : 0;
  }

  function computeScore(id, avgFps, lowFps, w, h) {
    if (avgFps <= 0) return 0;
    const pixelFactor = clamp((w * h) / (FHD_W * FHD_H), 0.2, 4.0);
    const stab = clamp(lowFps / Math.max(avgFps, 0.001), 0.25, 1.0);
    return Math.round(avgFps * (0.72 + 0.28 * stab) * pixelFactor * workloadFactor(id) * 20);
  }

  function compileShader(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'Shader error');
    return s;
  }

  function makeProgram(gl, vs, fs) {
    const p = gl.createProgram();
    const s1 = compileShader(gl, gl.VERTEX_SHADER, vs);
    const s2 = compileShader(gl, gl.FRAGMENT_SHADER, fs);
    gl.attachShader(p, s1);
    gl.attachShader(p, s2);
    gl.linkProgram(p);
    gl.deleteShader(s1);
    gl.deleteShader(s2);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'Link error');
    return p;
  }

  function perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy * 0.5);
    const nf = 1 / (near - far);
    out.fill(0);
    out[0] = f / aspect; out[5] = f; out[10] = (far + near) * nf; out[11] = -1; out[14] = 2 * far * near * nf;
    return out;
  }

  function lookAt(out, ex, ey, ez, cx, cy, cz) {
    let zx = ex - cx, zy = ey - cy, zz = ez - cz;
    let l = Math.hypot(zx, zy, zz) || 1; zx /= l; zy /= l; zz /= l;
    let xx = zz, xy = 0, xz = -zx;
    l = Math.hypot(xx, xy, xz) || 1; xx /= l; xz /= l;
    const yx = zy * xz, yy = zz * xx - zx * xz, yz = -zy * xx;
    out[0] = xx; out[1] = yx; out[2] = zx; out[3] = 0;
    out[4] = 0; out[5] = yy; out[6] = zy; out[7] = 0;
    out[8] = xz; out[9] = yz; out[10] = zz; out[11] = 0;
    out[12] = -(xx * ex + xz * ez);
    out[13] = -(yx * ex + yy * ey + yz * ez);
    out[14] = -(zx * ex + zy * ey + zz * ez);
    out[15] = 1;
    return out;
  }

  function mulMat(out, a, b) {
    for (let i = 0; i < 4; i++) {
      const b0 = b[i * 4], b1 = b[i * 4 + 1], b2 = b[i * 4 + 2], b3 = b[i * 4 + 3];
      out[i * 4] = b0 * a[0] + b1 * a[4] + b2 * a[8] + b3 * a[12];
      out[i * 4 + 1] = b0 * a[1] + b1 * a[5] + b2 * a[9] + b3 * a[13];
      out[i * 4 + 2] = b0 * a[2] + b1 * a[6] + b2 * a[10] + b3 * a[14];
      out[i * 4 + 3] = b0 * a[3] + b1 * a[7] + b2 * a[11] + b3 * a[15];
    }
    return out;
  }

  function requestLandscapeAndFullscreen() {
    const el = document.documentElement;
    if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
    else if (el.webkitRequestFullscreen) {
      try { Promise.resolve(el.webkitRequestFullscreen()).catch(() => {}); } catch (_) {}
    }
    if (screen.orientation && screen.orientation.lock) {
      screen.orientation.lock('landscape').catch(() => {});
    }
  }

  function exitLandscape() {
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
    if (screen.orientation && screen.orientation.unlock) {
      try { screen.orientation.unlock(); } catch (_) {}
    }
  }

  function getRenderSize() {
    if (state.lockFhd) return { w: FHD_W, h: FHD_H };
    const dpr = state.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const lw = vh > vw ? vh : vw;
    const lh = vh > vw ? vw : vh;
    return { w: Math.max(2, Math.floor(lw * dpr)), h: Math.max(2, Math.floor(lh * dpr)) };
  }

  function runScene(id, onDone) {
    if (state.activeCleanup) state.activeCleanup();
    state.activeId = id;

    const canvas = $('glCanvas');
    const gl = canvas.getContext('webgl2', { antialias: !state.isSoftwareGl, alpha: false, powerPreference: 'high-performance' });
    if (!gl) {
      alert('Trình duyệt không hỗ trợ WebGL 2.0');
      return;
    }

    const sz = getRenderSize();
    canvas.width = sz.w;
    canvas.height = sz.h;
    gl.viewport(0, 0, sz.w, sz.h);

    const drawFn = buildScene(gl, id);
    const proj = new Float32Array(16);
    const view = new Float32Array(16);
    const vp = new Float32Array(16);
    perspective(proj, (id === 'aquarium' ? 58 : 52) * Math.PI / 180, sz.w / sz.h, 0.2, 600);

    const samples = [];
    const recent = [];
    let totalMs = 0;
    let lastNow = 0;
    let startNow = performance.now();
    let lastHud = 0;
    let stopped = false;
    let timerId = 0;
    let rafId = 0;

    const workloadText = () => {
      if (id === 'aquarium') return `${state.fishCount.toLocaleString('vi-VN')} cá 3D`;
      if (id === 'ocean') return `Sóng ${state.waveIntensity.toFixed(1)}×`;
      if (id === 'grass') return `${state.grassCount.toLocaleString('vi-VN')} ngọn cỏ 3D`;
      if (id === 'volume') return `Mandelbulb · ${state.fractalSteps} bước SDF`;
      if (id === 'terrain') return `${(drawFn.triangles || 131072).toLocaleString('vi-VN')} tam giác · Địa hình 3D`;
      if (id === 'city') return `${(drawFn.buildings || 1024).toLocaleString('vi-VN')} tòa nhà · ${(drawFn.triangles || 0).toLocaleString('vi-VN')} tam giác`;
      return `Sobel 3×3 · ${state.sobelStrength.toFixed(1)}× · ${state.sobelViewMode === 'edges' ? 'Chỉ cạnh' : state.sobelViewMode === 'original' ? 'Gốc' : 'Chia đôi'}`;
    };

    const finish = (completed) => {
      if (stopped) return;
      stopped = true;
      cancelAnimationFrame(rafId);
      clearTimeout(timerId);
      const avgFps = totalMs > 0 ? (samples.length * 1000) / totalMs : 0;
      const lowFps = computeOnePercentLow(samples);
      const score = computeScore(id, avgFps, lowFps, sz.w, sz.h);
      const res = {
        id,
        title: TESTS.find((x) => x.id === id).title,
        workload: workloadText(),
        avgFps,
        lowFps,
        ms: samples.length ? totalMs / samples.length : 0,
        mpPerSec: computeMegapixelsPerSec(sz.w, sz.h, avgFps),
        tps: computeTrianglesPerSec(drawFn.triangles || 0, avgFps),
        buildings: drawFn.buildings || 0,
        score,
        w: sz.w,
        h: sz.h,
        completed,
      };
      drawFn.dispose();
      onDone(res);
    };

    const tick = () => {
      if (stopped) return;
      const now = performance.now();
      const t = (now - startNow) / 1000;
      if (lastNow > 0) {
        const dt = now - lastNow;
        if (dt > 0.05 && dt < 5000) {
          samples.push(dt);
          totalMs += dt;
          recent.push(dt);
          if (recent.length > 24) recent.shift();
        }
      }
      lastNow = now;

      drawFn.render(t, sz.w, sz.h, proj, view, vp);

      if (now - lastHud >= 100 || t >= DURATION_SEC) {
        lastHud = now;
        const rSum = recent.reduce((a, b) => a + b, 0);
        const fps = rSum > 0 ? (recent.length * 1000) / rSum : 0;
        const avgFps = totalMs > 0 ? (samples.length * 1000) / totalMs : 0;
        const lowFps = computeOnePercentLow(samples);
        const score = computeScore(id, avgFps, lowFps, sz.w, sz.h);
        const lastMs = samples.length ? samples[samples.length - 1] : 0;

        const mpPerSec = computeMegapixelsPerSec(sz.w, sz.h, fps || avgFps);
        const tps = computeTrianglesPerSec(drawFn.triangles || 0, fps || avgFps);

        $('hudTestName').textContent = `${TESTS.find((x) => x.id === id).title} (${state.queueIndex + 1}/${state.queue.length})`;
        $('hudFps').textContent = Math.round(fps);
        $('hudAvg').textContent = avgFps.toFixed(1);
        $('hudLow').textContent = lowFps.toFixed(1);
        $('hudMs').textContent = lastMs.toFixed(1);
        $('hudMpWrap').classList.toggle('hidden', id !== 'sobel');
        $('hudMp').textContent = mpPerSec.toFixed(1);
        $('hudBuildingsWrap').classList.toggle('hidden', id !== 'city');
        $('hudBuildings').textContent = (drawFn.buildings || 1024).toLocaleString('vi-VN');
        $('hudTpsWrap').classList.toggle('hidden', id !== 'terrain' && id !== 'city');
        $('hudTps').textContent = formatTrianglesPerSec(tps);
        $('hudScore').textContent = score.toLocaleString('vi-VN');
        $('hudMeta').textContent = `${sz.w} × ${sz.h} · ${workloadText()}`;
        $('hudTimer').textContent = `${Math.max(0, DURATION_SEC - t).toFixed(1)}s`;
      }

      if (t >= DURATION_SEC) {
        finish(true);
        return;
      }

      if (!state.isSoftwareGl) {
        rafId = requestAnimationFrame(tick);
      } else {
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (stopped) { if (sync) gl.deleteSync(sync); return; }
          const st = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
          if (st === gl.UNSIGNALED) timerId = setTimeout(poll, 6);
          else { if (sync) gl.deleteSync(sync); timerId = setTimeout(tick, 70); }
        };
        timerId = setTimeout(poll, 6);
      }
    };

    state.activeCleanup = () => finish(false);
    tick();
  }

  function buildScene(gl, id) {
    if (id === 'aquarium') return buildAquariumScene(gl);
    if (id === 'ocean') return buildOceanScene(gl);
    if (id === 'grass') return buildGrassScene(gl);
    if (id === 'volume') return buildVolumeScene(gl);
    if (id === 'terrain') return buildTerrainScene(gl);
    if (id === 'city') return buildCityScene(gl);
    return buildSobelScene(gl);
  }

  function buildAquariumScene(gl) {
    const MAX_FISH = 30000;
    const domeProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec2 aUv;
      uniform mat4 uVP; out vec2 vUv; out vec3 vPos;
      void main(){ vUv=aUv; vPos=aPos; gl_Position=uVP*vec4(aPos,1.0); }`,
      `#version 300 es
      precision highp float; in vec2 vUv; in vec3 vPos; uniform float uTime; out vec4 o;
      void main(){
        float h=clamp((vPos.y+8.0)/58.0,0.0,1.0);
        vec3 sky=mix(vec3(0.08,0.34,0.44),vec3(0.56,0.90,0.96),pow(h,0.85));
        float lon=abs(fract(vUv.x*16.0)-0.5), lat=abs(fract(vUv.y*8.0)-0.5);
        float rib=1.0-smoothstep(0.44,0.475,max(lon,lat));
        float ca=sin(vUv.x*36.0+uTime*0.7)*cos(vUv.y*28.0-uTime*0.6);
        sky+=vec3(0.24,0.56,0.62)*pow(max(0.0,ca*0.5+0.5),3.0)*0.22*h;
        o=vec4(mix(sky,vec3(0.12,0.32,0.40),(1.0-rib)*0.82*smoothstep(0.03,0.16,h)),1.0);
      }`
    );
    const fishProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNorm; layout(location=2) in vec2 aUv;
      layout(location=3) in vec4 aOrbit; layout(location=4) in vec4 aStyle;
      uniform mat4 uVP; uniform float uTime;
      out vec3 vN; out vec2 vUv; out float vSp; out float vD;
      void main(){
        float sp=clamp(1.0-aUv.x,0.0,1.0);
        vec3 loc=aPos; loc.x+=sin(uTime*aStyle.z+aOrbit.z*11.0+sp*4.5)*(0.04+sp*sp*0.36);
        float ang=aOrbit.z+uTime*aOrbit.y;
        vec3 wc=vec3(cos(ang)*aOrbit.x,aOrbit.w+sin(ang*2.0)*aStyle.w,sin(ang)*aOrbit.x);
        vec3 fwd=normalize(vec3(-sin(ang),0.0,cos(ang)));
        vec3 right=normalize(cross(vec3(0,1,0),fwd));
        vec3 wp=wc+(right*loc.x+vec3(0,loc.y,0)+fwd*loc.z)*aStyle.x;
        vN=normalize(right*aNorm.x+vec3(0,aNorm.y,0)+fwd*aNorm.z);
        vUv=aUv; vSp=aStyle.y; vD=length(wp.xz);
        gl_Position=uVP*vec4(wp,1.0);
      }`,
      `#version 300 es
      precision highp float; in vec3 vN; in vec2 vUv; in float vSp; in float vD; out vec4 o;
      void main(){
        vec3 n=normalize(vN); float top=smoothstep(-0.25,0.65,n.y);
        vec3 silver=mix(vec3(0.76,0.85,0.90),vec3(0.24,0.44,0.60),top);
        vec3 red=mix(vec3(0.84,0.52,0.44),vec3(0.68,0.24,0.20),top);
        vec3 base=mix(silver,red,step(0.5,vSp));
        float diff=0.38+0.62*max(dot(n,normalize(vec3(0.15,0.95,0.25))),0.0);
        o=vec4(mix(base*diff,vec3(0.10,0.36,0.46),smoothstep(16.0,50.0,vD)*0.82),1.0);
      }`
    );

    const dV=[], dU=[], dI=[];
    for(let r=0;r<=12;r++){const v=r/12,p=v*Math.PI*0.72,y=Math.cos(p)*56-8,rr=Math.sin(p)*56;
      for(let s=0;s<=24;s++){const u=s/24,t=u*Math.PI*2;dV.push(Math.cos(t)*rr,y,Math.sin(t)*rr);dU.push(u,v);}}
    for(let r=0;r<12;r++)for(let s=0;s<24;s++){const a=r*25+s;dI.push(a,a+1,a+25,a+1,a+26,a+25);}
    const dVao=gl.createVertexArray(); gl.bindVertexArray(dVao);
    let b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(dV),gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(dU),gl.STATIC_DRAW); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,2,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(dI),gl.STATIC_DRAW);

    const fV=[], fN=[], fU=[], fI=[];
    for(let iz=0;iz<=8;iz++){const t=iz/8,z=(t-0.5)*2.0;const ry=t<0.18?0.1+(1-t/0.18)*0.42:0.08+Math.sin((t-0.18)/0.82*Math.PI)*0.34;const rx=t<0.18?0.02:0.03+Math.sin((t-0.18)/0.82*Math.PI)*0.15;
      for(let ir=0;ir<=6;ir++){const u=ir/6,a=u*Math.PI*2;fV.push(Math.cos(a)*rx,Math.sin(a)*ry,z);fN.push(Math.cos(a),Math.sin(a),0.2);fU.push(t,u);}}
    for(let iz=0;iz<8;iz++)for(let ir=0;ir<6;ir++){const a=iz*7+ir;fI.push(a,a+7,a+1,a+1,a+7,a+8);}
    const rng=seededRandom(1337);
    const orb=new Float32Array(MAX_FISH*4), sty=new Float32Array(MAX_FISH*4);
    for(let i=0;i<MAX_FISH;i++){
      orb[i*4]=8+rng()*34; orb[i*4+1]=0.14+rng()*0.26; orb[i*4+2]=rng()*Math.PI*2; orb[i*4+3]=-9+rng()*20;
      sty[i*4]=0.58+rng()*0.68; sty[i*4+1]=rng()<0.34?1:0; sty[i*4+2]=5.5+rng()*4.5; sty[i*4+3]=0.6+rng()*1.8;
    }
    const fVao=gl.createVertexArray(); gl.bindVertexArray(fVao);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(fV),gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(fN),gl.STATIC_DRAW); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,3,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(fU),gl.STATIC_DRAW); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2,2,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,orb,gl.STATIC_DRAW); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3,4,gl.FLOAT,false,0,0); gl.vertexAttribDivisor(3,1);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,sty,gl.STATIC_DRAW); gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4,4,gl.FLOAT,false,0,0); gl.vertexAttribDivisor(4,1);
    b=gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(fI),gl.STATIC_DRAW);

    gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
    return {
      render(t, w, h, proj, view, vp) {
        gl.clearColor(0.08, 0.30, 0.39, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        lookAt(view, Math.sin(t * 0.08) * 2.5, -5.0, 22.0, Math.sin(t * 0.14) * 3.0, 2.5, -10.0);
        mulMat(vp, proj, view);
        gl.useProgram(domeProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(domeProg, 'uVP'), false, vp);
        gl.uniform1f(gl.getUniformLocation(domeProg, 'uTime'), t);
        gl.bindVertexArray(dVao); gl.drawElements(gl.TRIANGLES, dI.length, gl.UNSIGNED_SHORT, 0);
        gl.useProgram(fishProg);
        gl.uniformMatrix4fv(gl.getUniformLocation(fishProg, 'uVP'), false, vp);
        gl.uniform1f(gl.getUniformLocation(fishProg, 'uTime'), t);
        gl.bindVertexArray(fVao); gl.drawElementsInstanced(gl.TRIANGLES, fI.length, gl.UNSIGNED_SHORT, 0, state.fishCount);
      },
      dispose() { gl.deleteProgram(domeProg); gl.deleteProgram(fishProg); gl.deleteVertexArray(dVao); gl.deleteVertexArray(fVao); },
    };
  }

  function buildOceanScene(gl) {
    const N = 160;
    const skyProg = makeProgram(gl,
      `#version 300 es
      out vec2 vUv; void main(){vec2 p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0);vUv=p*0.5+0.5;gl_Position=vec4(p,0.9999,1.0);}`,
      `#version 300 es
      precision highp float; in vec2 vUv; out vec4 o;
      void main(){float h=clamp((vUv.y-0.42)/0.58,0.0,1.0);vec3 s=mix(vec3(0.68,0.78,0.86),vec3(0.18,0.32,0.50),pow(h,0.65));o=vec4(s,1.0);}`
    );
    const prog = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec2 aG; uniform mat4 uVP; uniform float uTime; uniform float uInt;
      out vec3 vW; out vec3 vN; out float vFoam;
      void wave(vec2 xz,vec2 dir,float a,float f,float sp,float st,inout vec3 d,inout vec3 tg,inout vec3 bn,inout float j){
        vec2 dr=normalize(dir); float ph=dot(dr,xz)*f+uTime*sp; float s=sin(ph),c=cos(ph);
        d+=vec3(dr.x*st*a*c,a*s,dr.y*st*a*c);
        tg+=vec3(-dr.x*dr.x*st*a*f*s,dr.x*a*f*c,-dr.x*dr.y*st*a*f*s);
        bn+=vec3(-dr.x*dr.y*st*a*f*s,dr.y*a*f*c,-dr.y*dr.y*st*a*f*s);
        j+=st*a*f*s;
      }
      void main(){
        float dz=pow(aG.y,2.2)*320.0+3.5; vec2 bx=vec2((aG.x-0.5)*(60.0+dz*2.1),-dz);
        vec2 sx=bx+vec2(uTime*1.3,-uTime*1.8);
        vec3 d=vec3(0),tg=vec3(1,0,0),bn=vec3(0,0,1); float j=0.0; float A=uInt;
        wave(sx,vec2(0.18,0.98),1.9*A,0.17,1.55,0.58,d,tg,bn,j);
        wave(sx,vec2(-0.34,0.94),1.3*A,0.24,1.95,0.54,d,tg,bn,j);
        wave(sx,vec2(0.56,0.82),0.9*A,0.34,2.35,0.50,d,tg,bn,j);
        wave(sx,vec2(0.84,-0.54),0.55*A,0.62,3.10,0.44,d,tg,bn,j);
        wave(sx,vec2(-0.78,-0.62),0.38*A,0.88,3.65,0.42,d,tg,bn,j);
        float fade=1.0-smoothstep(130.0,310.0,dz);
        vW=vec3(bx.x+d.x*fade,d.y*fade,bx.y+d.z*fade);
        vN=normalize(cross(bn,tg)); vFoam=smoothstep(0.48,1.45,j)+smoothstep(1.3*A,3.0*A,vW.y)*0.6;
        gl_Position=uVP*vec4(vW,1.0);
      }`,
      `#version 300 es
      precision highp float; in vec3 vW; in vec3 vN; in float vFoam; uniform vec3 uCam; out vec4 o;
      void main(){
        vec3 N=normalize(vN), V=normalize(uCam-vW), L=normalize(vec3(-0.18,0.72,-0.66));
        float fr=0.02+0.98*pow(1.0-clamp(dot(N,V),0.0,1.0),4.5);
        vec3 col=mix(vec3(0.04,0.11,0.19),vec3(0.45,0.62,0.76),clamp(fr*0.85,0.0,0.85));
        float spec=pow(max(dot(N,normalize(L+V)),0.0),110.0)*1.2; col+=vec3(0.92,0.96,1.0)*spec;
        float foam=sin(vW.x*1.2+vW.z*0.9)*0.3+0.7;
        col=mix(col,vec3(0.86,0.90,0.93),clamp(vFoam*foam,0.0,0.92));
        col=mix(col,vec3(0.60,0.71,0.80),smoothstep(95.0,310.0,length(vW-uCam)));
        o=vec4(col,1.0);
      }`
    );
    const verts=new Float32Array((N+1)*(N+1)*2); let p=0;
    for(let z=0;z<=N;z++)for(let x=0;x<=N;x++){verts[p++]=x/N;verts[p++]=z/N;}
    const idx=new Uint32Array(N*N*6); p=0;
    for(let z=0;z<N;z++)for(let x=0;x<N;x++){const a=z*(N+1)+x,c=a+N+1;idx[p++]=a;idx[p++]=a+1;idx[p++]=c;idx[p++]=a+1;idx[p++]=c+1;idx[p++]=c;}
    const skyVao=gl.createVertexArray(), vao=gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,vb); gl.bufferData(gl.ARRAY_BUFFER,verts,gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
    const ib=gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,idx,gl.STATIC_DRAW);
    return {
      render(t, w, h, proj, view, vp) {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST); gl.useProgram(skyProg); gl.bindVertexArray(skyVao); gl.drawArrays(gl.TRIANGLES,0,3);
        gl.enable(gl.DEPTH_TEST);
        const cx=Math.sin(t*0.14)*3.0, cy=11.0, cz=4.0;
        lookAt(view, cx, cy, cz, 0, 2.5, -48.0); mulMat(vp, proj, view);
        gl.useProgram(prog);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog,'uVP'),false,vp);
        gl.uniform1f(gl.getUniformLocation(prog,'uTime'),t);
        gl.uniform1f(gl.getUniformLocation(prog,'uInt'),state.waveIntensity);
        gl.uniform3f(gl.getUniformLocation(prog,'uCam'),cx,cy,cz);
        gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES,idx.length,gl.UNSIGNED_INT,0);
      },
      dispose() { gl.deleteProgram(skyProg); gl.deleteProgram(prog); gl.deleteVertexArray(skyVao); gl.deleteVertexArray(vao); },
    };
  }

  function buildGrassScene(gl) {
    const MAX_G = 200000;
    const skyProg = makeProgram(gl,
      `#version 300 es
      out vec2 vUv; void main(){vec2 p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0);vUv=p*0.5+0.5;gl_Position=vec4(p,0.9999,1.0);}`,
      `#version 300 es
      precision highp float; in vec2 vUv; out vec4 o;
      void main(){
        float h=clamp((vUv.y-0.38)/0.62,0.0,1.0);
        vec3 s=mix(vec3(0.68,0.87,0.99),vec3(0.14,0.45,0.82),pow(h,0.75));
        float d=length((vUv-vec2(0.32,0.82))*vec2(1.77,1.0));
        s+=vec3(0.95,0.98,1.0)*(exp(-d*5.8)*0.55+exp(-d*26.0)*1.1);
        o=vec4(s,1.0);
      }`
    );
    const prog = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aP; layout(location=1) in vec4 aB; layout(location=2) in vec4 aS;
      uniform mat4 uVP; uniform float uTime; out float vH; out float vT;
      void main(){
        float h=aP.y; vH=h; vT=aS.z;
        float w=sin(aB.x*0.14+aB.y*0.18+uTime*2.15+aS.w)*0.65+sin(aB.x*0.36-aB.y*0.24+uTime*3.1)*0.35;
        float bw=0.082*aS.y*(1.0-pow(h,1.35)); float lean=(aS.x*0.5+w*0.34)*h*h;
        vec3 loc=vec3(aP.x*bw*cos(aB.z)+lean*0.72,aB.w*h,aP.x*bw*sin(aB.z)+lean*0.45);
        float hy=-0.0022*aB.y*aB.y-0.0014*aB.x*aB.x;
        gl_Position=uVP*vec4(aB.x+loc.x,hy+loc.y,aB.y+loc.z,1.0);
      }`,
      `#version 300 es
      precision highp float; in float vH; in float vT; out vec4 o;
      void main(){
        vec3 c=mix(vec3(0.16,0.28,0.04),vec3(0.76,0.90,0.24),smoothstep(0.0,1.0,vH));
        o=vec4(c*(0.88+0.24*vT),1.0);
      }`
    );
    const skyVao=gl.createVertexArray(), vao=gl.createVertexArray();
    const bv=[], bi=[];
    for(let i=0;i<=4;i++){const y=i/4;bv.push(-1,y,0,1,y,0);}
    for(let i=0;i<4;i++){const a=i*2;bi.push(a,a+1,a+2,a+1,a+3,a+2);}
    const rng=seededRandom(55901);
    const bd=new Float32Array(MAX_G*4), sd=new Float32Array(MAX_G*4);
    for(let i=0;i<MAX_G;i++){
      const du=Math.pow(rng(),0.72), z=-2-du*56, hs=10+du*48;
      bd[i*4]=(rng()*2-1)*hs; bd[i*4+1]=z; bd[i*4+2]=rng()*Math.PI*2; bd[i*4+3]=1.4+rng()*1.6;
      sd[i*4]=(rng()-0.35)*1.15; sd[i*4+1]=0.8+rng()*0.9; sd[i*4+2]=rng(); sd[i*4+3]=rng()*Math.PI*2;
    }
    gl.bindVertexArray(vao);
    let b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(bv),gl.STATIC_DRAW); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0,3,gl.FLOAT,false,0,0);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,bd,gl.STATIC_DRAW); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1,4,gl.FLOAT,false,0,0); gl.vertexAttribDivisor(1,1);
    b=gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER,b); gl.bufferData(gl.ARRAY_BUFFER,sd,gl.STATIC_DRAW); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2,4,gl.FLOAT,false,0,0); gl.vertexAttribDivisor(2,1);
    b=gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,b); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(bi),gl.STATIC_DRAW);
    return {
      render(t, w, h, proj, view, vp) {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.disable(gl.DEPTH_TEST); gl.useProgram(skyProg); gl.bindVertexArray(skyVao); gl.drawArrays(gl.TRIANGLES,0,3);
        gl.enable(gl.DEPTH_TEST);
        lookAt(view, Math.sin(t*0.16)*1.4, 2.05, 1.6, 0, 2.2, -24.0); mulMat(vp, proj, view);
        gl.useProgram(prog);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog,'uVP'),false,vp);
        gl.uniform1f(gl.getUniformLocation(prog,'uTime'),t);
        gl.bindVertexArray(vao); gl.drawElementsInstanced(gl.TRIANGLES,bi.length,gl.UNSIGNED_SHORT,0,state.grassCount);
      },
      dispose() { gl.deleteProgram(skyProg); gl.deleteProgram(prog); gl.deleteVertexArray(skyVao); gl.deleteVertexArray(vao); },
    };
  }

  function buildVolumeScene(gl) {
    const prog = makeProgram(gl,
      `#version 300 es
      void main() {
        vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
        gl_Position = vec4(pos, 0.0, 1.0);
      }`,
      `#version 300 es
      precision highp float;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform int uMaxSteps;
      out vec4 fragColor;

      mat2 rot(float a) {
        float c = cos(a), s = sin(a);
        return mat2(c, -s, s, c);
      }

      vec3 mapDE(vec3 pos, float t) {
        pos.xz = rot(t * 0.22) * pos.xz;
        pos.yz = rot(0.32 + sin(t * 0.14) * 0.18) * pos.yz;

        vec3 z = pos;
        float dr = 1.0;
        float r = 0.0;
        float trap = 1e10;
        float power = 8.0 + sin(t * 0.18) * 0.45;
        int hitIter = 0;

        for (int i = 0; i < 8; i++) {
          r = length(z);
          if (r > 2.2) break;
          trap = min(trap, r);
          float theta = acos(clamp(z.z / max(r, 0.0001), -1.0, 1.0));
          float phi = atan(z.y, z.x);
          dr = pow(max(r, 0.0001), power - 1.0) * power * dr + 1.0;

          float zr = pow(max(r, 0.0001), power);
          theta *= power;
          phi *= power;

          z = zr * vec3(sin(theta) * cos(phi), sin(phi) * sin(theta), cos(theta)) + pos;
          hitIter = i + 1;
        }

        float dist = 0.5 * log(max(r, 0.0001)) * r / max(dr, 0.0001);
        return vec3(dist, clamp(trap, 0.0, 2.0), float(hitIter) / 8.0);
      }

      vec3 calcNormal(vec3 p, float t) {
        vec2 e = vec2(0.0018, -0.0018);
        return normalize(
          e.xyy * mapDE(p + e.xyy, t).x +
          e.yyx * mapDE(p + e.yyx, t).x +
          e.yxy * mapDE(p + e.yxy, t).x +
          e.xxx * mapDE(p + e.xxx, t).x
        );
      }

      vec3 fractalPalette(float x) {
        vec3 a = vec3(0.32, 0.30, 0.36);
        vec3 b = vec3(0.42, 0.40, 0.42);
        vec3 c = vec3(1.00, 1.00, 1.00);
        vec3 d = vec3(0.32, 0.62, 0.88);
        return clamp(a + b * cos(6.28318 * (c * x + d)), 0.0, 1.0);
      }

      void main() {
        vec2 uv = (gl_FragCoord.xy - 0.5 * uResolution) / min(uResolution.x, uResolution.y);
        vec3 ro = vec3(0.0, 0.0, 3.35);
        vec3 rd = normalize(vec3(uv * 1.12, -1.55));

        float b = dot(ro, rd);
        float c = dot(ro, ro) - 1.48 * 1.48;
        float h = b * b - c;
        if (h < 0.0) {
          fragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }
        float sq = sqrt(h);
        float tNear = max(0.0, -b - sq);
        float tFar = -b + sq;

        float dist = tNear;
        bool hit = false;
        vec3 res = vec3(0.0);
        int stepsTaken = 0;
        int limit = clamp(uMaxSteps, 32, 128);

        for (int i = 0; i < 128; i++) {
          if (i >= limit || dist > tFar) break;
          vec3 p = ro + rd * dist;
          res = mapDE(p, uTime);
          stepsTaken = i;
          if (res.x < 0.0018 * (0.65 + dist * 0.25)) {
            hit = true;
            break;
          }
          dist += res.x * 0.92;
        }

        if (!hit) {
          fragColor = vec4(0.0, 0.0, 0.0, 1.0);
          return;
        }

        vec3 p = ro + rd * dist;
        vec3 N = calcNormal(p, uTime);
        vec3 V = -rd;

        float stepAo = pow(clamp(1.0 - float(stepsTaken) / float(max(limit, 1)), 0.0, 1.0), 2.3);
        float trapAo = smoothstep(0.06, 0.85, res.y);
        float ao = mix(0.09, 1.0, stepAo * 0.72 + trapAo * 0.28);

        vec3 keyDir = normalize(vec3(0.55, 0.72, 0.82));
        vec3 fillDir = normalize(vec3(-0.70, -0.35, 0.55));
        float diffKey = max(dot(N, keyDir), 0.0);
        float diffFill = max(dot(N, fillDir), 0.0);
        float spec = pow(max(dot(N, normalize(keyDir + V)), 0.0), 36.0);
        float rim = pow(1.0 - max(dot(N, V), 0.0), 3.2);

        float huePos = res.y * 1.15 + res.z * 0.65 + (N.x * 0.16 + N.y * 0.14);
        vec3 albedo = fractalPalette(huePos);
        albedo = mix(vec3(0.04, 0.42, 0.26), albedo, smoothstep(0.05, 0.75, res.y));
        albedo = mix(albedo, vec3(0.86, 0.36, 0.06), smoothstep(0.58, 0.88, res.z) * (1.0 - trapAo) * 0.65);

        vec3 col = albedo * (0.16 + diffKey * 0.92 + diffFill * 0.28) * ao;
        col += vec3(0.75, 0.95, 0.90) * spec * 0.24 * ao;
        col += mix(vec3(0.06, 0.65, 0.48), vec3(0.52, 0.12, 0.78), 0.5 + 0.5 * N.y) * rim * 0.26;
        col = col / (vec3(1.0) + col * 0.55);

        fragColor = vec4(pow(clamp(col, 0.0, 1.0), vec3(0.95)), 1.0);
      }`
    );
    const vao = gl.createVertexArray();
    gl.disable(gl.DEPTH_TEST);
    return {
      render(t, w, h) {
        gl.useProgram(prog);
        gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), w, h);
        gl.uniform1f(gl.getUniformLocation(prog, 'uTime'), t);
        gl.uniform1i(gl.getUniformLocation(prog, 'uMaxSteps'), Math.round(state.fractalSteps));
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      dispose() { gl.deleteProgram(prog); gl.deleteVertexArray(vao); },
    };
  }

  function buildSobelScene(gl) {
    const sceneProg = makeProgram(gl,
      `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
        vUv = pos * 0.5 + 0.5;
        gl_Position = vec4(pos, 0.0, 1.0);
      }`,
      `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform vec2 uResolution;
      uniform float uTime;
      out vec4 fragColor;

      vec3 bokeh(vec2 p, vec2 c, float r, vec3 col, float alpha) {
        float d = length(p - c);
        float disk = smoothstep(r * 1.05, r * 0.35, d);
        return col * disk * alpha;
      }

      vec4 bladeShape(vec2 p, float baseAngle) {
        float ca = cos(-baseAngle), sa = sin(-baseAngle);
        vec2 q = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
        if (q.x < -0.02 || q.x > 0.46) return vec4(0.0);
        float u = clamp(q.x / 0.44, 0.0, 1.0);
        float upperEdge = 0.055 + sin(u * 2.1) * 0.135 - u * 0.10;
        float lowerEdge = -0.035 - sin(u * 1.65) * 0.145 + pow(u, 1.75) * 0.19;
        float topD = upperEdge - q.y;
        float botD = q.y - lowerEdge;
        float tipD = 0.44 - q.x;
        float inside = smoothstep(-0.004, 0.004, min(min(topD, botD), tipD));
        if (inside < 0.01) return vec4(0.0);

        float v = clamp((q.y - lowerEdge) / max(0.02, upperEdge - lowerEdge), 0.0, 1.0);
        vec3 innerFold = vec3(0.42, 0.14, 0.02);
        vec3 gold = vec3(1.0, 0.78, 0.14);
        vec3 orange = vec3(0.95, 0.37, 0.06);
        vec3 base = mix(gold, orange, smoothstep(0.18, 0.90, u * 0.82 + v * 0.30));
        float crease = smoothstep(0.03, 0.0, abs(v - 0.56)) * smoothstep(0.0, 0.18, u) * 0.18;
        float curlShade = smoothstep(0.0, 0.24, u) * (0.72 + 0.28 * sin(v * 3.14159));
        vec3 col = mix(innerFold, base, curlShade) - crease;
        col += vec3(0.28, 0.22, 0.08) * smoothstep(0.03, 0.0, abs(topD)) * 0.22;
        return vec4(col, inside);
      }

      void main() {
        vec2 aspect = vec2(uResolution.x / max(uResolution.y, 1.0), 1.0);
        vec2 p = (vUv - vec2(0.5)) * vec2(aspect.x * 1.48, 1.48);

        vec3 bg = mix(vec3(0.05, 0.06, 0.04), vec3(0.16, 0.17, 0.09), smoothstep(0.95, 0.05, length(p - vec2(-0.08, 0.12))));
        float drift = uTime * 0.06;
        bg += bokeh(p, vec2(-0.62 + sin(drift) * 0.04, 0.44), 0.11, vec3(0.68, 0.76, 0.82), 0.32);
        bg += bokeh(p, vec2(-0.42, 0.30 + cos(drift) * 0.03), 0.09, vec3(0.38, 0.58, 0.68), 0.26);
        bg += bokeh(p, vec2(-0.18, 0.50), 0.10, vec3(0.82, 0.80, 0.72), 0.24);
        bg += bokeh(p, vec2(0.34, 0.42), 0.12, vec3(0.62, 0.72, 0.78), 0.30);
        bg += bokeh(p, vec2(0.56, 0.24), 0.13, vec3(0.68, 0.72, 0.64), 0.28);
        bg += bokeh(p, vec2(0.68, 0.48), 0.10, vec3(0.54, 0.64, 0.72), 0.24);
        bg += bokeh(p, vec2(-0.56, -0.10), 0.12, vec3(0.50, 0.58, 0.52), 0.22);
        bg += bokeh(p, vec2(0.46, -0.18), 0.14, vec3(0.70, 0.66, 0.44), 0.20);
        bg += bokeh(p, vec2(0.08, -0.46), 0.15, vec3(0.82, 0.50, 0.14), 0.22);
        bg += bokeh(p, vec2(-0.34, -0.44), 0.12, vec3(0.74, 0.40, 0.10), 0.20);

        float stem = smoothstep(0.024, 0.017, abs(p.x)) * step(p.y, 0.04);
        vec3 stemCol = mix(vec3(0.04, 0.04, 0.05), vec3(0.28, 0.26, 0.24), smoothstep(0.02, 0.0, abs(p.x + 0.006)));
        vec3 col = mix(bg, stemCol, stem);

        vec2 wp = p - vec2(0.0, 0.04);
        float spin = -uTime * 0.55;
        for (int i = 0; i < 8; i++) {
          float ang = spin + float(i) * (6.2831853 / 8.0);
          vec4 b = bladeShape(wp, ang);
          col = mix(col, b.rgb, b.a);
        }

        float hubR = length(wp);
        float hubShadow = smoothstep(0.062, 0.036, hubR);
        float hubCore = smoothstep(0.040, 0.032, hubR);
        float hubDot = smoothstep(0.030, 0.012, length(wp - vec2(-0.01, 0.012)));
        col = mix(col, vec3(0.14, 0.06, 0.02), hubShadow * 0.72);
        col = mix(col, mix(vec3(0.88, 0.56, 0.08), vec3(1.0, 0.90, 0.42), hubDot), hubCore);
        fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }`
    );

    const sobelProg = makeProgram(gl,
      `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
        vUv = pos * 0.5 + 0.5;
        gl_Position = vec4(pos, 0.0, 1.0);
      }`,
      `#version 300 es
      precision highp float;
      in vec2 vUv;
      uniform sampler2D uTex;
      uniform vec2 uTexelSize;
      uniform float uStrength;
      uniform int uViewMode;
      out vec4 fragColor;

      float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

      vec3 runSobel(vec2 uv) {
        vec2 dx = vec2(uTexelSize.x, 0.0);
        vec2 dy = vec2(0.0, uTexelSize.y);
        float tl = luma(texture(uTex, uv - dx + dy).rgb);
        float tc = luma(texture(uTex, uv + dy).rgb);
        float tr = luma(texture(uTex, uv + dx + dy).rgb);
        float ml = luma(texture(uTex, uv - dx).rgb);
        float mr = luma(texture(uTex, uv + dx).rgb);
        float bl = luma(texture(uTex, uv - dx - dy).rgb);
        float bc = luma(texture(uTex, uv - dy).rgb);
        float br = luma(texture(uTex, uv + dx - dy).rgb);
        float gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
        float gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
        float mag = sqrt(gx * gx + gy * gy) * uStrength;
        return vec3(smoothstep(0.08, 0.72, mag));
      }

      void main() {
        if (uViewMode == 2) { fragColor = vec4(texture(uTex, vUv).rgb, 1.0); return; }
        if (uViewMode == 1) { fragColor = vec4(runSobel(vUv), 1.0); return; }
        if (abs(vUv.x - 0.5) < uTexelSize.x * 1.4) { fragColor = vec4(0.92, 0.94, 0.96, 1.0); return; }
        if (vUv.x < 0.5) {
          vec2 leftUv = vec2(vUv.x * 1.32 + 0.17, vUv.y);
          fragColor = vec4(texture(uTex, clamp(leftUv, 0.0, 1.0)).rgb, 1.0);
        } else {
          vec2 rightUv = vec2((vUv.x - 0.5) * 1.32 + 0.17, vUv.y);
          fragColor = vec4(runSobel(clamp(rightUv, 0.0, 1.0)), 1.0);
        }
      }`
    );

    const vao = gl.createVertexArray();
    let fbo = null;
    let fboTex = null;
    let fboW = 0;
    let fboH = 0;

    const ensureFbo = (w, h) => {
      if (fbo && fboW === w && fboH === h) return;
      if (fbo) gl.deleteFramebuffer(fbo);
      if (fboTex) gl.deleteTexture(fboTex);
      fboTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, fboTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, fboTex, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      fboW = w;
      fboH = h;
    };

    gl.disable(gl.DEPTH_TEST);
    return {
      render(t, w, h) {
        ensureFbo(w, h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.viewport(0, 0, w, h);
        gl.useProgram(sceneProg);
        gl.uniform2f(gl.getUniformLocation(sceneProg, 'uResolution'), w, h);
        gl.uniform1f(gl.getUniformLocation(sceneProg, 'uTime'), t);
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        gl.useProgram(sobelProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, fboTex);
        gl.uniform1i(gl.getUniformLocation(sobelProg, 'uTex'), 0);
        gl.uniform2f(gl.getUniformLocation(sobelProg, 'uTexelSize'), 1 / w, 1 / h);
        gl.uniform1f(gl.getUniformLocation(sobelProg, 'uStrength'), state.sobelStrength);
        const modeInt = state.sobelViewMode === 'edges' ? 1 : state.sobelViewMode === 'original' ? 2 : 0;
        gl.uniform1i(gl.getUniformLocation(sobelProg, 'uViewMode'), modeInt);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      dispose() {
        gl.deleteProgram(sceneProg);
        gl.deleteProgram(sobelProg);
        gl.deleteVertexArray(vao);
        if (fbo) gl.deleteFramebuffer(fbo);
        if (fboTex) gl.deleteTexture(fboTex);
      },
    };
  }

  function buildTerrainScene(gl) {
    const grid = 256;
    const triangles = grid * grid * 2;
    const skyProg = makeProgram(gl,
      `#version 300 es
      out vec2 vUv;
      void main() {
        vec2 pos = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
        vUv = pos * 0.5 + 0.5;
        gl_Position = vec4(pos, 0.9999, 1.0);
      }`,
      `#version 300 es
      precision highp float;
      in vec2 vUv; out vec4 fragColor;
      void main() {
        float h = clamp((vUv.y - 0.62) / 0.38, 0.0, 1.0);
        vec3 sky = mix(vec3(0.76, 0.80, 0.90), vec3(0.95, 0.96, 0.99), pow(h, 0.68));
        float d = length((vUv - vec2(0.08, 0.95)) * vec2(1.45, 1.0));
        sky += vec3(0.38, 0.25, 0.16) * exp(-d * 2.4) * 0.7;
        sky += vec3(0.55, 0.44, 0.36) * exp(-d * 6.2) * 0.85;
        fragColor = vec4(clamp(sky, 0.0, 1.0), 1.0);
      }`
    );
    const prog = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec2 aGrid;
      uniform mat4 uVP; uniform vec2 uCamXZ;
      out vec3 vWorldPos; out vec3 vNormal; out float vHeight; out float vDist;
      float hash21(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
      float vnoise(vec2 p){ vec2 i=floor(p),f=fract(p); vec2 u=f*f*(3.0-2.0*f); return mix(mix(hash21(i),hash21(i+vec2(1,0)),u.x),mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),u.x),u.y); }
      float evalH(vec2 xz){
        vec2 p=xz*0.0046; float h=0.0,amp=0.56,freq=1.0,w=1.0; mat2 rot=mat2(0.8,-0.6,0.6,0.8);
        for(int i=0;i<6;i++){ float r=1.0-abs(vnoise(p*freq)*2.0-1.0); r=r*r*w; w=clamp(r*1.95,0.25,1.0); h+=r*amp; p=rot*p; freq*=2.12; amp*=0.49; }
        float macro=vnoise(xz*0.00145+vec2(4.2,1.7));
        float massif=0.58+0.92*pow(macro,1.35);
        return (h*112.0*massif)*(0.42+0.58*smoothstep(0.08,0.72,h))-18.0;
      }
      void main(){
        float depthT=pow(aGrid.y,1.95);
        float distZ=depthT*880.0+18.0;
        vec2 localXZ=vec2((aGrid.x-0.5)*(220.0+distZ*2.35),-distZ);
        vec2 wxz=localXZ+uCamXZ;
        float h=evalH(wxz), eps=2.6+depthT*6.5;
        vec3 N=normalize(vec3(h-evalH(wxz+vec2(eps,0.0)),eps,h-evalH(wxz+vec2(0.0,eps))));
        vec3 wp=vec3(localXZ.x,h,localXZ.y);
        vWorldPos=vec3(wxz.x,h,wxz.y); vNormal=N; vHeight=h; vDist=length(wp-vec3(0.0,128.0,0.0));
        gl_Position=uVP*vec4(wp,1.0);
      }`,
      `#version 300 es
      precision highp float;
      in vec3 vWorldPos; in vec3 vNormal; in float vHeight; in float vDist;
      uniform vec2 uResolution; out vec4 fragColor;
      float hash21(vec2 p){ p=fract(p*vec2(234.34,435.345)); p+=dot(p,p+34.23); return fract(p.x*p.y); }
      float vnoise(vec2 p){ vec2 i=floor(p),f=fract(p); vec2 u=f*f*(3.0-2.0*f); return mix(mix(hash21(i),hash21(i+vec2(1,0)),u.x),mix(hash21(i+vec2(0,1)),hash21(i+vec2(1,1)),u.x),u.y); }
      float mfbm(vec2 p){ float v=0.0,a=0.5; mat2 rot=mat2(0.8,-0.6,0.6,0.8); for(int i=0;i<4;i++){ v+=a*(1.0-abs(vnoise(p)*2.0-1.0)); p=rot*p*2.15; a*=0.5; } return v; }
      void main(){
        float df=1.0-smoothstep(180.0,720.0,vDist);
        vec2 mp=vWorldPos.xz*0.095; float e=0.20,m0=mfbm(mp);
        vec3 bump=vec3((m0-mfbm(mp+vec2(e,0.0)))*6.8,0.0,(m0-mfbm(mp+vec2(0.0,e)))*6.8)*(0.25+0.75*df);
        vec3 N=normalize(vNormal+bump*0.68);
        vec3 L=normalize(vec3(-0.80,0.30,0.52));
        vec3 V=normalize(vec3(0.0,130.0,0.0)-vWorldPos);
        vec3 H=normalize(L+V);
        float slope=clamp(1.0-vNormal.y,0.0,1.0), hn=clamp((vHeight+18.0)/138.0,0.0,1.0);
        vec3 moss=mix(vec3(0.075,0.072,0.022),vec3(0.38,0.32,0.075),clamp(m0*0.75+vnoise(vWorldPos.xz*0.022)*0.5,0.0,1.0));
        vec3 rock=mix(vec3(0.055,0.052,0.062),vec3(0.34,0.29,0.24),clamp(m0*0.95+hn*0.32,0.0,1.0));
        float rm=smoothstep(0.14,0.42,slope)+smoothstep(0.56,0.88,hn)*0.52;
        vec3 albedo=mix(moss,rock,clamp(rm,0.0,1.0));
        albedo=mix(albedo,vec3(0.76,0.68,0.54),smoothstep(0.62,0.95,hn)*smoothstep(0.62,0.14,slope)*0.56);
        float ndotl=max(dot(N,L),0.0), ml=smoothstep(-0.08,0.38,dot(vNormal,L)), sc=pow(ndotl,1.25)*(0.28+0.72*ml);
        vec3 sun=vec3(2.45,1.82,0.92)*(sc*1.48);
        float ao=clamp(0.24+0.76*smoothstep(-15.0,105.0,vHeight)+0.14*vNormal.y,0.18,1.0);
        vec3 amb=mix(vec3(0.032,0.034,0.058),vec3(0.13,0.15,0.24),0.5+0.5*vNormal.y)*ao;
        float spec=pow(max(dot(N,H),0.0),28.0)*(0.4+0.6*rm)*sc;
        vec3 col=albedo*(amb+sun)+vec3(1.0,0.90,0.62)*spec*1.05;
        float fogDist=max(0.0,vDist-155.0);
        float fogMid=1.0-exp(-pow(fogDist*0.00215,1.48));
        vec3 fogCol=mix(vec3(0.18,0.20,0.29),vec3(0.50,0.56,0.72),smoothstep(0.12,0.68,fogMid));
        fogCol=mix(fogCol,vec3(0.76,0.80,0.90),smoothstep(380.0,900.0,vDist));
        fogCol+=vec3(0.28,0.18,0.12)*pow(clamp(dot(normalize(-V),normalize(vec3(-0.82,0.22,-0.52))),0.0,1.0),2.8)*0.58;
        col=mix(col,fogCol,clamp(fogMid*0.94,0.0,0.94));
        col=(col*(2.51*col+0.03))/(col*(2.43*col+0.59)+0.14);
        col=pow(clamp(col,0.0,1.0),vec3(1.0/2.18));
        vec2 suv=gl_FragCoord.xy/max(uResolution,vec2(1.0));
        col*=clamp(1.0-dot((suv-0.5)*vec2(1.26,1.12),(suv-0.5)*vec2(1.26,1.12))*0.52,0.58,1.0);
        fragColor=vec4(col,1.0);
      }`
    );
    const skyVao = gl.createVertexArray();
    const verts = new Float32Array((grid + 1) * (grid + 1) * 2);
    let p = 0;
    for (let z = 0; z <= grid; z++) for (let x = 0; x <= grid; x++) { verts[p++] = x / grid; verts[p++] = z / grid; }
    const idx = new Uint32Array(grid * grid * 6);
    p = 0;
    const row = grid + 1;
    for (let z = 0; z < grid; z++) for (let x = 0; x < grid; x++) {
      const a = z * row + x, b = a + 1, c = (z + 1) * row + x, d = c + 1;
      idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    gl.disable(gl.CULL_FACE);

    return {
      triangles,
      render(t, w, h, proj, view, vp) {
        gl.clearColor(0.86, 0.87, 0.93, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        perspective(proj, 46 * Math.PI / 180, w / h, 2.0, 1400.0);
        gl.disable(gl.DEPTH_TEST);
        gl.useProgram(skyProg); gl.bindVertexArray(skyVao); gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.enable(gl.DEPTH_TEST);
        lookAt(view, 0, 128 + Math.sin(t * 0.14) * 5, 0, Math.sin(t * 0.06) * 26, 58, -340, 0, 1, 0);
        mulMat(vp, proj, view);
        gl.useProgram(prog);
        gl.uniformMatrix4fv(gl.getUniformLocation(prog, 'uVP'), false, vp);
        gl.uniform2f(gl.getUniformLocation(prog, 'uCamXZ'), 112 + Math.sin(t * 0.08) * 32, -t * 22);
        gl.uniform2f(gl.getUniformLocation(prog, 'uResolution'), w, h);
        gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      },
      dispose() {
        gl.deleteProgram(skyProg); gl.deleteProgram(prog);
        gl.deleteVertexArray(skyVao); gl.deleteVertexArray(vao);
        gl.deleteBuffer(vb); gl.deleteBuffer(ib);
      },
    };
  }

  function buildCityScene(gl) {
    const gridSide = 32, buildings = gridSide * gridSide, spacing = 12.0, sphereCount = 160;
    const rand = seededRandom(20261229);
    const bufs = [], vaos = [];
    const mkBuf = (arr) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); bufs.push(b); return b; };

    const bldgData = new Float32Array(buildings * 4);
    const lampsList = [];
    const half = (gridSide - 1) * 0.5;
    for (let gz = 0; gz < gridSide; gz++) for (let gx = 0; gx < gridSide; gx++) {
      const idx = gz * gridSide + gx, bx = (gx - half) * spacing, bz = (gz - half) * spacing;
      bldgData[idx * 4] = bx; bldgData[idx * 4 + 1] = bz; bldgData[idx * 4 + 2] = 11.2 + rand() * 5.2; bldgData[idx * 4 + 3] = rand();
      const s = (gx + gz) % 2 === 0 ? 1 : -1;
      lampsList.push(bx + 3.45 * s, bz + 3.45 * s, 5.4 + (rand() - 0.5) * 0.35);
      lampsList.push(bx - 3.45 * s, bz - 3.45 * s, 5.4 + (rand() - 0.5) * 0.35);
    }
    const lampData = new Float32Array(lampsList), lampCount = lampData.length / 3;
    const pipesList = [];
    for (let i = -9; i <= 9; i++) { const o = i * spacing; pipesList.push(0, o, 0, rand() * 6.28318, o, 0, 1, rand() * 6.28318); }
    const pipeData = new Float32Array(pipesList), pipeCount = pipeData.length / 4;
    const sphereData = new Float32Array(sphereCount * 4);
    for (let i = 0; i < sphereCount; i++) {
      sphereData[i * 4] = (Math.floor(rand() * 20) - 10) * spacing;
      sphereData[i * 4 + 1] = i % 2;
      sphereData[i * 4 + 2] = (rand() - 0.5) * 280;
      sphereData[i * 4 + 3] = rand() < 0.22 ? 1.0 : 0.0;
    }

    // Window texture
    const wcv = document.createElement('canvas'); wcv.width = 64; wcv.height = 128;
    const wctx = wcv.getContext('2d'); wctx.fillStyle = '#262729'; wctx.fillRect(0, 0, 64, 128);
    const wr = seededRandom(889977);
    for (let r = 0; r < 24; r++) for (let c = 0; c < 8; c++) {
      const k = wr();
      if (k < 0.14) { wctx.fillStyle = wr() < 0.5 ? '#ded85d' : '#c8c468'; wctx.fillRect(c * 8 + 1, r * (128 / 24) + 1, 6, 128 / 24 - 2); }
      else if (k < 0.34) { wctx.fillStyle = wr() < 0.5 ? '#6d6f73' : '#4d4f52'; wctx.fillRect(c * 8 + 1, r * (128 / 24) + 1, 6, 128 / 24 - 2); }
      else if (k < 0.56) { wctx.fillStyle = '#111214'; wctx.fillRect(c * 8 + 1, r * (128 / 24) + 1, 6, 128 / 24 - 2); }
    }
    const winTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, winTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, wcv);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.generateMipmap(gl.TEXTURE_2D);

    const groundProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec2 aPos; uniform mat4 uVP; uniform vec3 uCamPos; out vec3 vW; out float vD;
      void main(){ vW=vec3(aPos.x,0.0,aPos.y); vD=length(vW-uCamPos); gl_Position=uVP*vec4(vW,1.0); }`,
      `#version 300 es
      precision highp float; in vec3 vW; in float vD; out vec4 fragColor;
      void main(){
        vec2 c=fract(vW.xz/12.0)-0.5;
        vec3 col=vec3(0.036,0.038,0.042)+vec3(0.24,0.21,0.06)*exp(-dot(c,c)*10.0)*0.035;
        col=mix(col,vec3(0.32,0.33,0.34),clamp(1.0-exp(-pow(max(0.0,vD-12.0)*0.0118,1.65)),0.0,1.0));
        fragColor=vec4(col,1.0);
      }`
    );
    const swProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec4 aI;
      uniform mat4 uVP; uniform vec3 uCamPos; out vec2 vL; out vec3 vN; out float vD;
      void main(){ vec3 wp=aPos*vec3(7.4,0.24,7.4)+vec3(aI.x,0.12,aI.y); vL=aPos.xz; vN=aN; vD=length(wp-uCamPos); gl_Position=uVP*vec4(wp,1.0); }`,
      `#version 300 es
      precision highp float; in vec2 vL; in vec3 vN; in float vD; out vec4 fragColor;
      void main(){
        vec3 col=vec3(0.41,0.42,0.43);
        if(vN.y>0.5){
          float e=max(abs(vL.x),abs(vL.y));
          float s=max(smoothstep(0.47,0.478,e)*(1.0-smoothstep(0.494,0.5,e)),smoothstep(0.435,0.443,e)*(1.0-smoothstep(0.456,0.464,e)));
          col=mix(col,vec3(0.84,0.85,0.86),s*0.92)*mix(0.58,1.0,smoothstep(0.18,0.36,e));
        } else col*=0.62;
        col*=0.72+0.28*max(dot(vN,normalize(vec3(0.35,0.92,0.28))),0.0);
        col=mix(col,vec3(0.32,0.33,0.34),clamp(1.0-exp(-pow(max(0.0,vD-12.0)*0.0118,1.65)),0.0,1.0));
        fragColor=vec4(col,1.0);
      }`
    );
    const bldgProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec2 aUv; layout(location=3) in vec4 aI;
      uniform mat4 uVP; uniform vec3 uCamPos; out vec2 vUv; out vec3 vN; out float vD; out float vS;
      void main(){
        vec3 wp=vec3(aPos.x*4.15,(aPos.y+0.5)*aI.z,aPos.z*4.15)+vec3(aI.x,0.22,aI.y);
        vUv=vec2(aUv.x+aI.w,aUv.y*(aI.z/13.0)); vN=aN; vS=aI.w; vD=length(wp-uCamPos);
        gl_Position=uVP*vec4(wp,1.0);
      }`,
      `#version 300 es
      precision highp float; in vec2 vUv; in vec3 vN; in float vD; in float vS; uniform sampler2D uWinTex; out vec4 fragColor;
      void main(){
        vec3 col;
        if(vN.y>0.5) col=vec3(0.44,0.45,0.46)*(0.86+0.14*vS);
        else { vec4 w=texture(uWinTex,vUv); float sh=0.72+0.32*max(dot(vN,normalize(vec3(0.45,0.85,0.32))),0.0); col=mix(w.rgb*sh,w.rgb*1.12,smoothstep(0.6,0.8,w.a)); }
        col=mix(col,vec3(0.32,0.33,0.34),clamp(1.0-exp(-pow(max(0.0,vD-12.0)*0.0118,1.65)),0.0,1.0));
        fragColor=vec4(col,1.0);
      }`
    );
    const solidProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec4 aI;
      uniform mat4 uVP; uniform vec3 uCamPos; uniform float uMode; uniform float uTime;
      out vec3 vN; out float vD; out float vCF;
      void main(){
        vec3 wp; vCF=0.0;
        if(uMode<0.5) wp=aPos*vec3(4.36,0.42,4.36)+vec3(aI.x,aI.z+0.38,aI.y);
        else if(uMode<1.5) wp=vec3(aPos.x*0.14,(aPos.y+0.5)*aI.z,aPos.z*0.14)+vec3(aI.x,0.18,aI.y);
        else if(uMode<2.5) wp=aPos*0.62+vec3(aI.x,aI.z+0.25,aI.y);
        else { float sp=6.5+(aI.w>0.5?2.5:0.0), tr=mod(aI.z+uTime*sp+160.0,320.0)-160.0; wp=aPos*1.12+vec3(aI.y<0.5?tr:aI.x,1.12,aI.y<0.5?aI.x:tr); vCF=aI.w; }
        vN=aN; vD=length(wp-uCamPos); gl_Position=uVP*vec4(wp,1.0);
      }`,
      `#version 300 es
      precision highp float; in vec3 vN; in float vD; in float vCF;
      uniform vec3 uColor; uniform vec3 uAltColor; uniform float uEmissive; out vec4 fragColor;
      void main(){
        vec3 base=mix(uColor,uAltColor,vCF);
        float ndotl=max(dot(vN,normalize(vec3(0.45,0.85,0.35))),0.0);
        vec3 col=uEmissive>0.5?base*1.25:base*(0.46+0.58*ndotl)+vec3(pow(ndotl,24.0)*0.35);
        col=mix(col,vec3(0.32,0.33,0.34),clamp((1.0-exp(-pow(max(0.0,vD-12.0)*0.0118,1.65)))*(uEmissive>0.5?0.90:1.0),0.0,1.0));
        fragColor=vec4(col,1.0);
      }`
    );
    const pipeProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec4 aI;
      uniform mat4 uVP; uniform vec3 uCamPos; uniform float uTime; out vec3 vN; out float vD;
      void main(){
        float al=aPos.x, ph=aI.w;
        vec3 loc=vec3(al,aPos.y+3.2+2.3*sin(al*0.165+ph+uTime*0.42),aPos.z+0.85*sin(al*0.11-ph*0.7));
        vec3 wp=aI.z>0.5?vec3(loc.z+aI.x,loc.y,loc.x):vec3(loc.x,loc.y,loc.z+aI.y);
        vN=normalize(aI.z>0.5?vec3(aN.z,aN.y,aN.x):aN); vD=length(wp-uCamPos); gl_Position=uVP*vec4(wp,1.0);
      }`,
      `#version 300 es
      precision highp float; in vec3 vN; in float vD; out vec4 fragColor;
      void main(){
        vec3 col=vec3(0.70,0.72,0.74)*(0.55+0.52*max(dot(vN,normalize(vec3(0.4,0.9,0.3))),0.0));
        col=mix(col,vec3(0.32,0.33,0.34),clamp(1.0-exp(-pow(max(0.0,vD-12.0)*0.0118,1.65)),0.0,1.0));
        fragColor=vec4(col,1.0);
      }`
    );
    const haloProg = makeProgram(gl,
      `#version 300 es
      layout(location=0) in vec2 aC; layout(location=1) in vec3 aP;
      uniform mat4 uVP; uniform vec3 uR; uniform vec3 uU; uniform vec3 uCamPos; out vec2 vUv; out float vD;
      void main(){ vec3 c=vec3(aP.x,aP.z+0.25,aP.y); vUv=aC; vD=length(c-uCamPos); gl_Position=uVP*vec4(c+(uR*aC.x+uU*aC.y)*2.95,1.0); }`,
      `#version 300 es
      precision highp float; in vec2 vUv; in float vD; out vec4 fragColor;
      void main(){ float a=exp(-dot(vUv,vUv)*4.4)*0.65*exp(-pow(max(0.0,vD-10.0)*0.0165,1.8)); fragColor=vec4(vec3(1.0,0.94,0.38)*a,a); }`
    );

    const bldgInst = mkBuf(bldgData), lampInst = mkBuf(lampData), pipeInst = mkBuf(pipeData), sphInst = mkBuf(sphereData);
    const groundVao = gl.createVertexArray(); vaos.push(groundVao); gl.bindVertexArray(groundVao);
    mkBuf(new Float32Array([-320,-320,320,-320,-320,320,320,-320,320,320,-320,320]));
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const faces = [
      [[0,0,1],[[-0.5,-0.5,0.5],[0.5,-0.5,0.5],[0.5,0.5,0.5],[-0.5,0.5,0.5]]],
      [[0,0,-1],[[0.5,-0.5,-0.5],[-0.5,-0.5,-0.5],[-0.5,0.5,-0.5],[0.5,0.5,-0.5]]],
      [[1,0,0],[[0.5,-0.5,0.5],[0.5,-0.5,-0.5],[0.5,0.5,-0.5],[0.5,0.5,0.5]]],
      [[-1,0,0],[[-0.5,-0.5,-0.5],[-0.5,-0.5,0.5],[-0.5,0.5,0.5],[-0.5,0.5,-0.5]]],
      [[0,1,0],[[-0.5,0.5,0.5],[0.5,0.5,0.5],[0.5,0.5,-0.5],[-0.5,0.5,-0.5]]],
      [[0,-1,0],[[-0.5,-0.5,-0.5],[0.5,-0.5,-0.5],[0.5,-0.5,0.5],[-0.5,-0.5,0.5]]],
    ];
    const cp = [], cn = [], cu = [], uvs = [[0,0],[1,0],[1,1],[0,1]], ord = [0,1,2,0,2,3];
    for (const f of faces) for (const k of ord) { cp.push(...f[1][k]); cn.push(...f[0]); cu.push(...uvs[k]); }
    const cpb = mkBuf(new Float32Array(cp)), cnb = mkBuf(new Float32Array(cn)), cub = mkBuf(new Float32Array(cu));
    const mkBoxVao = (withUv, loc) => {
      const v = gl.createVertexArray(); vaos.push(v); gl.bindVertexArray(v);
      gl.bindBuffer(gl.ARRAY_BUFFER, cpb); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, cnb); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      if (withUv) { gl.bindBuffer(gl.ARRAY_BUFFER, cub); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0); }
      gl.bindBuffer(gl.ARRAY_BUFFER, bldgInst); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(loc, 1);
      return v;
    };
    const swVao = mkBoxVao(false, 2), bldgVao = mkBoxVao(true, 3), roofVao = mkBoxVao(false, 2);

    const mkIdxVao = (pos, norm, idx, instBuf, instSize) => {
      const v = gl.createVertexArray(); vaos.push(v); gl.bindVertexArray(v);
      mkBuf(new Float32Array(pos)); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      mkBuf(new Float32Array(norm)); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW); bufs.push(ib);
      gl.bindBuffer(gl.ARRAY_BUFFER, instBuf); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, instSize, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(2, 1);
      return { vao: v, count: idx.length };
    };
    const mkSphere = (segs, rings, instBuf, instSize) => {
      const sp = [], sn = [], si = [];
      for (let r = 0; r <= rings; r++) {
        const th = r / rings * Math.PI, st = Math.sin(th), ct = Math.cos(th);
        for (let s = 0; s <= segs; s++) { const ph = s / segs * Math.PI * 2; sp.push(st * Math.cos(ph), ct, st * Math.sin(ph)); sn.push(st * Math.cos(ph), ct, st * Math.sin(ph)); }
      }
      for (let r = 0; r < rings; r++) for (let s = 0; s < segs; s++) { const a = r * (segs + 1) + s; si.push(a, a + segs + 1, a + 1, a + 1, a + segs + 1, a + segs + 2); }
      return mkIdxVao(sp, sn, si, instBuf, instSize);
    };
    const cPos = [], cNorm = [], cIdx = [];
    for (let i = 0; i <= 8; i++) { const a = i / 8 * Math.PI * 2, cx = Math.cos(a), cz = Math.sin(a); cPos.push(cx, -0.5, cz, cx, 0.5, cz); cNorm.push(cx, 0, cz, cx, 0, cz); }
    for (let i = 0; i < 8; i++) { const a = i * 2; cIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    const poleMesh = mkIdxVao(cPos, cNorm, cIdx, lampInst, 3);
    const bulbMesh = mkSphere(8, 6, lampInst, 3);
    const sphMesh = mkSphere(14, 10, sphInst, 4);

    const tPos = [], tNorm = [], tIdx = [];
    for (let i = 0; i <= 64; i++) { const x = (i / 64 - 0.5) * 300; for (let s = 0; s <= 6; s++) { const a = s / 6 * Math.PI * 2; tPos.push(x, Math.cos(a) * 0.34, Math.sin(a) * 0.34); tNorm.push(0, Math.cos(a), Math.sin(a)); } }
    for (let i = 0; i < 64; i++) for (let s = 0; s < 6; s++) { const a = i * 7 + s; tIdx.push(a, a + 1, a + 7, a + 1, a + 8, a + 7); }
    const pipeMesh = mkIdxVao(tPos, tNorm, tIdx, pipeInst, 4);

    const haloVao = gl.createVertexArray(); vaos.push(haloVao); gl.bindVertexArray(haloVao);
    mkBuf(new Float32Array([-1,-1,1,-1,-1,1,1,-1,1,1,-1,1])); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, lampInst); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(1, 1);
    gl.bindVertexArray(null);

    const triangles = Math.round(2 + buildings * 36 + lampCount * (poleMesh.count / 3 + bulbMesh.count / 3 + 2) + pipeCount * (pipeMesh.count / 3) + sphereCount * (sphMesh.count / 3));
    return {
      triangles,
      buildings,
      render(t, w, h, proj, view, vp) {
        gl.clearColor(0.32, 0.33, 0.34, 1.0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        perspective(proj, 52 * Math.PI / 180, w / h, 0.8, 340.0);
        const ang = 0.62 + t * 0.045, dx = Math.sin(t * 0.08) * 14, dz = Math.cos(t * 0.06) * 14;
        const cx = dx + Math.sin(ang) * 34, cy = 23.5 + Math.sin(t * 0.14) * 1.4, cz = dz + Math.cos(ang) * 34;
        const tx = dx - Math.sin(ang) * 24, ty = 3.5, tz = dz - Math.cos(ang) * 24;
        lookAt(view, cx, cy, cz, tx, ty, tz, 0, 1, 0); mulMat(vp, proj, view);
        const fx = tx - cx, fy = ty - cy, fz = tz - cz, fl = Math.hypot(fx, fy, fz) || 1;
        let rx = -fz / fl, rz = fx / fl; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
        const ux = -rz * (fy / fl), uy = rz * (fx / fl) - rx * (fz / fl), uz = rx * (fy / fl);

        gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
        gl.useProgram(groundProg); gl.uniformMatrix4fv(gl.getUniformLocation(groundProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(groundProg, 'uCamPos'), cx, cy, cz);
        gl.bindVertexArray(groundVao); gl.drawArrays(gl.TRIANGLES, 0, 6);
        gl.enable(gl.CULL_FACE);
        gl.useProgram(swProg); gl.uniformMatrix4fv(gl.getUniformLocation(swProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(swProg, 'uCamPos'), cx, cy, cz);
        gl.bindVertexArray(swVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, buildings);
        gl.useProgram(bldgProg); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, winTex); gl.uniform1i(gl.getUniformLocation(bldgProg, 'uWinTex'), 0);
        gl.uniformMatrix4fv(gl.getUniformLocation(bldgProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(bldgProg, 'uCamPos'), cx, cy, cz);
        gl.bindVertexArray(bldgVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, buildings);
        gl.useProgram(solidProg); gl.uniformMatrix4fv(gl.getUniformLocation(solidProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(solidProg, 'uCamPos'), cx, cy, cz); gl.uniform1f(gl.getUniformLocation(solidProg, 'uTime'), t);
        gl.uniform1f(gl.getUniformLocation(solidProg, 'uMode'), 0); gl.uniform3f(gl.getUniformLocation(solidProg, 'uColor'), 0.44, 0.45, 0.46); gl.uniform3f(gl.getUniformLocation(solidProg, 'uAltColor'), 0.44, 0.45, 0.46); gl.uniform1f(gl.getUniformLocation(solidProg, 'uEmissive'), 0);
        gl.bindVertexArray(roofVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, buildings);
        gl.uniform1f(gl.getUniformLocation(solidProg, 'uMode'), 1); gl.uniform3f(gl.getUniformLocation(solidProg, 'uColor'), 0.34, 0.35, 0.36);
        gl.bindVertexArray(poleMesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, poleMesh.count, gl.UNSIGNED_SHORT, 0, lampCount);
        gl.uniform1f(gl.getUniformLocation(solidProg, 'uMode'), 2); gl.uniform3f(gl.getUniformLocation(solidProg, 'uColor'), 0.99, 0.96, 0.42); gl.uniform1f(gl.getUniformLocation(solidProg, 'uEmissive'), 1);
        gl.bindVertexArray(bulbMesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, bulbMesh.count, gl.UNSIGNED_SHORT, 0, lampCount);
        gl.uniform1f(gl.getUniformLocation(solidProg, 'uMode'), 3); gl.uniform3f(gl.getUniformLocation(solidProg, 'uColor'), 0.88, 0.89, 0.90); gl.uniform3f(gl.getUniformLocation(solidProg, 'uAltColor'), 0.72, 0.11, 0.12); gl.uniform1f(gl.getUniformLocation(solidProg, 'uEmissive'), 0);
        gl.bindVertexArray(sphMesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, sphMesh.count, gl.UNSIGNED_SHORT, 0, sphereCount);
        gl.disable(gl.CULL_FACE);
        gl.useProgram(pipeProg); gl.uniformMatrix4fv(gl.getUniformLocation(pipeProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(pipeProg, 'uCamPos'), cx, cy, cz); gl.uniform1f(gl.getUniformLocation(pipeProg, 'uTime'), t);
        gl.bindVertexArray(pipeMesh.vao); gl.drawElementsInstanced(gl.TRIANGLES, pipeMesh.count, gl.UNSIGNED_SHORT, 0, pipeCount);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE); gl.depthMask(false);
        gl.useProgram(haloProg); gl.uniformMatrix4fv(gl.getUniformLocation(haloProg, 'uVP'), false, vp); gl.uniform3f(gl.getUniformLocation(haloProg, 'uCamPos'), cx, cy, cz);
        gl.uniform3f(gl.getUniformLocation(haloProg, 'uR'), rx, 0, rz); gl.uniform3f(gl.getUniformLocation(haloProg, 'uU'), ux, uy, uz);
        gl.bindVertexArray(haloVao); gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, lampCount);
        gl.depthMask(true); gl.disable(gl.BLEND);
      },
      dispose() {
        gl.deleteTexture(winTex);
        [groundProg, swProg, bldgProg, solidProg, pipeProg, haloProg].forEach((pr) => gl.deleteProgram(pr));
        vaos.forEach((v) => gl.deleteVertexArray(v));
        bufs.forEach((b) => gl.deleteBuffer(b));
      },
    };
  }

  function clearCountdown() {
    if (state.countdownTimer !== null) {
      clearInterval(state.countdownTimer);
      state.countdownTimer = null;
    }
    $('countdownOverlay').classList.add('hidden');
  }

  function startQueue(ids, skipCountdown) {
    clearCountdown();
    if (state.activeCleanup) {
      const prev = state.activeCleanup;
      state.activeCleanup = null;
      prev();
    }
    state.lockFhd = $('chkFhd').checked;
    state.queue = ids;
    state.queueIndex = 0;
    state.results = [];
    requestLandscapeAndFullscreen();
    $('topbar').classList.add('hidden');
    $('launcher').classList.add('hidden');
    $('results').classList.add('hidden');
    $('stage').classList.remove('hidden');
    $('btnSkipTest').classList.toggle('hidden', ids.length <= 1);

    if (skipCountdown) {
      runNextInQueue();
      return;
    }

    const first = TESTS.find((x) => x.id === ids[0]);
    let left = 3;
    const overlay = $('countdownOverlay');
    const numEl = $('cdNumber');
    const titleEl = $('cdTitle');
    const subEl = $('cdSub');
    titleEl.textContent = `${first.title} · Bài 1/${ids.length} (${DURATION_SEC}s)`;
    numEl.textContent = String(left);
    subEl.textContent = `Bắt đầu chạy bài test GPU sau ${left}s…`;
    overlay.classList.remove('hidden');

    state.countdownTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) {
        clearCountdown();
        runNextInQueue();
      } else {
        numEl.textContent = String(left);
        subEl.textContent = `Bắt đầu chạy bài test GPU sau ${left}s…`;
      }
    }, 1000);
  }

  function runNextInQueue() {
    if (state.queueIndex >= state.queue.length) {
      showResults();
      return;
    }
    const id = state.queue[state.queueIndex];
    runScene(id, (res) => {
      state.results.push(res);
      state.queueIndex++;
      if (state.queueIndex < state.queue.length && res.completed) {
        runNextInQueue();
      } else {
        showResults();
      }
    });
  }

  function showResults() {
    if (state.activeCleanup) { state.activeCleanup = null; }
    exitLandscape();
    $('stage').classList.add('hidden');
    $('topbar').classList.remove('hidden');
    $('results').classList.remove('hidden');

    const total = state.results.reduce((s, r) => s + r.score, 0);
    const avg = state.results.length ? state.results.reduce((s, r) => s + r.avgFps, 0) / state.results.length : 0;
    $('resGpu').textContent = `${state.gpuName} · FPS TB: ${avg.toFixed(1)}`;
    $('resTotalScore').textContent = total.toLocaleString('vi-VN');
    $('resultsBody').innerHTML = state.results.map((r) => `
      <tr>
        <td>${r.title}</td>
        <td>${r.workload}${r.id === 'sobel' ? `<div class="muted">${r.mpPerSec.toFixed(1)} MP/s</div>` : ''}${r.id === 'terrain' || r.id === 'city' ? `<div class="muted">${formatTrianglesPerSec(r.tps)} tri/s</div>` : ''}</td>
        <td class="num">${r.avgFps.toFixed(1)}</td>
        <td class="num">${r.lowFps.toFixed(1)}</td>
        <td class="num">${r.ms.toFixed(1)} ms</td>
        <td class="num">${r.score.toLocaleString('vi-VN')}</td>
      </tr>
    `).join('');

    if (state.results.length) {
      try {
        const list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        list.unshift({
          at: new Date().toLocaleString('vi-VN'),
          gpu: state.gpuName,
          res: state.lockFhd ? '1920 × 1080' : 'Native',
          avg: avg.toFixed(1),
          total,
        });
        localStorage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, 15)));
      } catch (_) {}
    }
    renderHistory();
  }

  function renderHistory() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'); } catch (_) {}
    $('history').classList.toggle('hidden', !list.length);
    $('historyBody').innerHTML = list.map((it) => `
      <tr>
        <td>${it.at}</td>
        <td>${it.gpu}</td>
        <td>${it.res}</td>
        <td class="num">${it.avg}</td>
        <td class="num">${Number(it.total).toLocaleString('vi-VN')}</td>
      </tr>
    `).join('');
  }

  function renderCards() {
    $('testGrid').innerHTML = TESTS.map((t) => `
      <article class="card">
        <div class="card-meta">${t.tech} · 30s · 1920 × 1080</div>
        <h3>${t.title}</h3>
        <p>${t.desc}</p>
        <div class="card-specs">Mức tải: ${t.load} · Điện thoại, máy tính</div>
        <div class="card-foot">
          ${t.id === 'aquarium' ? `<span class="card-specs" style="flex:1;color:#7dd3fc;">10.000 cá 3D</span>` : ''}
          ${t.id === 'grass' ? `<span class="card-specs" style="flex:1;color:#bef264;">100.000 ngọn cỏ</span>` : ''}
          ${t.id === 'city' ? `<span class="card-specs" style="flex:1;color:#cbd5e1;">1.024 tòa nhà</span>` : ''}
          <button class="btn btn-ghost" data-run="${t.id}">Chạy bài này</button>
        </div>
      </article>
    `).join('');

    document.querySelectorAll('[data-run]').forEach((btn) => {
      btn.onclick = () => startQueue([btn.dataset.run], false);
    });
  }

  function init() {
    const gpu = detectGpu();
    state.gpuName = gpu.name;
    state.isSoftwareGl = gpu.sw;
    $('gpuInfo').textContent = `GPU: ${gpu.name} · ${gpu.api}${gpu.webgpu ? ' · WebGPU khả dụng' : ''}`;

    renderCards();
    renderHistory();

    $('btnStartAll').onclick = () => startQueue(TESTS.map((t) => t.id));
    $('btnStartAllTop').onclick = () => startQueue(TESTS.map((t) => t.id));
    $('btnRerun').onclick = () => startQueue(TESTS.map((t) => t.id));
    $('btnBackHome').onclick = () => {
      $('results').classList.add('hidden');
      $('launcher').classList.remove('hidden');
    };
    $('btnStop').onclick = () => { clearCountdown(); if (state.activeCleanup) state.activeCleanup(); };
    $('btnCancelCountdown').onclick = () => {
      clearCountdown();
      exitLandscape();
      $('stage').classList.add('hidden');
      $('topbar').classList.remove('hidden');
      $('launcher').classList.remove('hidden');
    };
    $('btnSkipTest').onclick = () => {
      if (state.activeCleanup) {
        const nextIdx = state.queueIndex + 1;
        state.activeCleanup();
        if (nextIdx < state.queue.length) {
          state.queueIndex = nextIdx;
          runNextInQueue();
        }
      }
    };
    $('btnClearHistory').onclick = () => { localStorage.removeItem(STORAGE_KEY); renderHistory(); };
    $('btnCopyResults').onclick = () => {
      const txt = state.results.map((r) => `${r.title}: ${r.avgFps.toFixed(1)} FPS (1% Low ${r.lowFps.toFixed(1)}, ${r.ms.toFixed(1)} ms${r.id === 'sobel' ? `, ${r.mpPerSec.toFixed(1)} MP/s` : ''}) — ${r.score} điểm`).join('\n');
      navigator.clipboard?.writeText(`HTML5 GPU Benchmark (${state.gpuName})\n${txt}`).catch(() => {});
    };
  }

  init();
})();
