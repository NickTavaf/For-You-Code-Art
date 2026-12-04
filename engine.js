/* ASCII 3D engine — projects points into a character grid with a z-buffer,
   then renders glyphs with a cheap bloom pass. Shared by every piece. */
(function (global) {
  'use strict';
  const TAU = Math.PI * 2;
  const FONT = '"SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

  const fract = (x) => x - Math.floor(x);
  const hash = (n) => fract(Math.sin(n * 12.9898 + 78.233) * 43758.5453);
  const hash2 = (x, y) => fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453);
  function noise2(x, y) {
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy), b = hash2(ix + 1, iy), c = hash2(ix, iy + 1), d = hash2(ix + 1, iy + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }
  const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
  const lerp = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { x = clamp((x - a) / (b - a)); return x * x * (3 - 2 * x); };
  const ease = {
    inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
    out: (t) => 1 - Math.pow(1 - t, 3),
    in: (t) => t * t * t,
  };

  function AsciiEngine(o) {
    o = Object.assign({ rows: 110, bloom: 0.7, bg: '#000', name: 'code-art', loop: 0,
      text: '', stride: 7, ramp: '.,:;-=+*#%@', edges: false, edgeDepth: 0.15, edgeGap: 0.03, edgeBoost: 1.3, edgeLift: null, edgeChars: true, fillHoles: false, fillGap: 0.06 }, o || {});
    const params = new URLSearchParams(location.search);
    const vertical = params.has('vertical');
    if (params.has('noedges')) o.edges = false;
    const embed = params.has('embed');
    if (embed) o.rows = Math.round(o.rows * 0.75);

    const canvas = document.createElement('canvas');
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d', { alpha: false });
    const mk = () => { const c = document.createElement('canvas'); return { c, x: c.getContext('2d') }; };
    const gA = mk(), gB = mk();

    const cam = { yaw: 0, pitch: 0, dist: 4, scale: 0.3, cx: 0.5, cy: 0.5 };
    const fx = { asm: 1, dis: 0, cx: 0, cy: 0, cz: 0, spread: 1, zs: 1, rise: 1.5, drift: 1.2,
      dust: [255, 190, 90] };
    const api = { cam, fx, canvas, t: 0, px: 0, py: 0, pz: 0, rx: 0, ry: 0, rz: 0 };

    let W, H, dpr, cw, chh, cols, rows, N, depth, R, G, B, C, EC, ID, vignette;
    const charCache = [];
    const colCache = new Array(32768);
    const charStr = (c) => charCache[c] || (charCache[c] = String.fromCharCode(c));
    const colStr = (k) => colCache[k] || (colCache[k] =
      'rgb(' + (((k >> 10) << 3) | 4) + ',' + ((((k >> 5) & 31) << 3) | 4) + ',' + (((k & 31) << 3) | 4) + ')');
    const rampCodes = Array.from(o.ramp, (ch) => ch.charCodeAt(0));
    // text sets: glyph code 0 reads from o.text, codes 1..8 read from o.texts[0..7]
    const textSets = [o.text].concat(o.texts || []).map((str) => Array.from(str, (ch) => ch.charCodeAt(0)));

    function resize() {
      dpr = Math.min(2, window.devicePixelRatio || 1);
      H = innerHeight; W = vertical ? Math.round(H * 9 / 16) : innerWidth;
      if (vertical && W > innerWidth) { W = innerWidth; H = Math.round(W * 16 / 9); }
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      chh = Math.max(6, H / o.rows); cw = chh * 0.6;
      cols = Math.ceil(W / cw); rows = Math.ceil(H / chh); N = cols * rows;
      depth = new Float32Array(N);
      R = new Uint8ClampedArray(N); G = new Uint8ClampedArray(N); B = new Uint8ClampedArray(N);
      C = new Uint16Array(N); EC = new Uint16Array(N); ID = new Uint32Array(N);
      gA.c.width = Math.max(1, Math.round(W / 4)); gA.c.height = Math.max(1, Math.round(H / 4));
      gB.c.width = Math.max(1, Math.round(W / 14)); gB.c.height = Math.max(1, Math.round(H / 14));
      const m = Math.max(W, H);
      vignette = ctx.createRadialGradient(W / 2, H / 2, m * 0.3, W / 2, H / 2, m * 0.78);
      vignette.addColorStop(0, 'rgba(0,0,0,0)'); vignette.addColorStop(1, 'rgba(0,0,0,0.7)');
      Object.assign(api, { W, H, cols, rows, cw, ch: chh });
    }
    addEventListener('resize', resize);
    resize();

    let cy_, sy_, cp, sp, fs, ctr = 0, lyaw = NaN, lpitch = NaN, lsc = NaN, ldist = NaN, lmin = NaN;
    const glows = [];
    // camera trig is cached, and refreshed whenever the camera changes (even mid-frame)
    function sync() {
      lyaw = cam.yaw; lpitch = cam.pitch; lsc = cam.scale; ldist = cam.dist; lmin = Math.min(W, H);
      cy_ = Math.cos(cam.yaw); sy_ = Math.sin(cam.yaw);
      cp = Math.cos(cam.pitch); sp = Math.sin(cam.pitch);
      fs = lmin * cam.scale * cam.dist;
    }
    const camDirty = () => cam.yaw !== lyaw || cam.pitch !== lpitch || cam.scale !== lsc || cam.dist !== ldist;
    api.begin = function () {
      depth.fill(1e9); ctr = 0; glows.length = 0;
      sync();
    };
    // rotate a world vector into camera space (camera looks down +z, so facing = rz < 0)
    api.rot = function (x, y, z) {
      if (camDirty()) sync();
      const x1 = x * cy_ - z * sy_, z1 = x * sy_ + z * cy_;
      api.rx = x1; api.ry = y * cp - z1 * sp; api.rz = y * sp + z1 * cp;
    };
    api.project = function (x, y, z) {
      if (camDirty()) sync();
      const x1 = x * cy_ - z * sy_, z1 = x * sy_ + z * cy_;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const zc = z2 + cam.dist;
      if (zc < 0.05) return false;
      const f = fs / zc;
      api.px = W * cam.cx + x1 * f; api.py = H * cam.cy - y2 * f; api.pz = zc;
      return true;
    };
    api.plotPx = function (sx, sy, d, r, g, b, ch) {
      if (sx < 0 || sy < 0) return;
      const c = (sx / cw) | 0, rr = (sy / chh) | 0;
      if (c >= cols || rr >= rows) return;
      const i = rr * cols + c;
      if (d >= depth[i]) return;
      depth[i] = d; R[i] = r; G[i] = g; B[i] = b; C[i] = ch || 0; ID[i] = api.id;
    };
    api.plot = function (x, y, z, r, g, b, ch) {
      if (api.project(x, y, z)) api.plotPx(api.px, api.py, api.pz, r, g, b, ch);
    };
    // light source: tints the glyphs around it (like each bulb colouring its nearest needles)
    api.glow = function (x, y, z, r, g, b, rad) {
      if (!api.project(x, y, z)) return;
      api.glowPx(api.px, api.py, api.pz, r, g, b, rad * fs / api.pz);
    };
    api.glowPx = function (px, py, pz, r, g, b, rp) { glows.push(px, py, pz, r, g, b, rp); };
    function applyGlows() {
      for (let k = 0; k < glows.length; k += 7) {
        const px = glows[k], py = glows[k + 1], pz = glows[k + 2], r = glows[k + 3], g = glows[k + 4], b = glows[k + 5], rp = glows[k + 6];
        const ci = (px / cw) | 0, ri = (py / chh) | 0;
        if (ci < 0 || ri < 0 || ci >= cols || ri >= rows) continue;
        if (depth[ri * cols + ci] < pz - 0.04) continue;          // the light itself is hidden: no glow
        const c0 = Math.max(0, ((px - rp) / cw) | 0), c1 = Math.min(cols - 1, ((px + rp) / cw) | 0);
        const r0 = Math.max(0, ((py - rp) / chh) | 0), r1 = Math.min(rows - 1, ((py + rp) / chh) | 0);
        for (let rr = r0; rr <= r1; rr++) for (let c = c0; c <= c1; c++) {
          const i = rr * cols + c;
          if (Math.abs(depth[i] - pz) > 0.12) continue;   // only light near neighbours in 3D, not things in front/behind
          const dx = (c + 0.5) * cw - px, dy = (rr + 0.5) * chh - py;
          let f = 1 - Math.sqrt(dx * dx + dy * dy) / rp;
          if (f <= 0) continue;
          f *= f;
          R[i] += r * f; G[i] += g * f; B[i] += b * f;
        }
      }
    }
    api.ramp = function (l) {
      const n = rampCodes.length;
      return rampCodes[l <= 0 ? 0 : l >= 1 ? n - 1 : (l * n) | 0];
    };
    api.code = (s) => s.charCodeAt(0);
    api.id = 0;          // part id for edge tracing: set before drawing each petal/leaf (0 = depth edges only)
    api.FIXED = 0x4000;   // OR into a glyph code to keep it out of edge tracing (eyes, sparkles…)

    /* Edge tracing (the "outline" pass of polished ASCII renderers): a Sobel filter over which cells
       are filled and in front, then cells on a silhouette or occlusion boundary get a character that
       follows the edge — | / - \ _ — instead of a brightness character. */
    /* Hole filling: surfaces are point-sampled, so a near surface can leave single empty (or far) cells
       through which whatever is behind it peeks. A cell whose two opposite neighbours both belong to one
       nearer surface is a hole in that surface: it takes that surface's content, so a flower in front
       properly covers the one behind it. */
    const PAIRS = [[-1, 0], [0, -1], [-1, -1], [1, -1]];
    function fillHoles() {
      const gap = o.fillGap;
      for (let pass = 0; pass < 2; pass++) {
        const d0 = depth.slice(), R0 = R.slice(), G0 = G.slice(), B0 = B.slice(), C0 = C.slice(), I0 = ID.slice();
        for (let r = 1; r < rows - 1; r++) for (let c = 1; c < cols - 1; c++) {
          const i = r * cols + c, d = d0[i];
          for (const [dx, dy] of PAIRS) {
            const ja = i + dy * cols + dx, jb = i - dy * cols - dx, da = d0[ja], db = d0[jb];
            if (da >= 1e7 || db >= 1e7 || da > d - gap || db > d - gap || Math.abs(da - db) > gap * 1.3) continue;
            if ((C0[ja] & 0x4000) || (C0[jb] & 0x4000)) continue;   // only real surfaces, not lines/sparkles
            const j = da < db ? ja : jb;
            depth[i] = (da + db) / 2; R[i] = (R0[ja] + R0[jb]) / 2; G[i] = (G0[ja] + G0[jb]) / 2; B[i] = (B0[ja] + B0[jb]) / 2;
            C[i] = C0[j]; ID[i] = I0[j];
            break;
          }
        }
      }
    }

    const EDGE_CH = { up: 95, down: 45, side: 124, slash: 47, back: 92 };   // _ - | / \
    function traceEdges() {
      EC.fill(0);
      const thr = o.edgeDepth;
      for (let r = 1; r < rows - 1; r++) {
        for (let c = 1; c < cols - 1; c++) {
          const i = r * cols + c, d = depth[i];
          if (d >= 1e9 || (C[i] & 0x4000)) continue;
          const lim = d + thr, id = ID[i], gap = o.edgeGap;
          // a neighbour counts as "this surface" if it's the same part and not far behind, or anything in front.
          // Parts (petals, leaves…) carry an id, so touching parts still get an outline between them.
          const f = (j) => (id && ID[j] !== id ? (depth[j] < d + gap ? 1 : 0) : (depth[j] < lim ? 1 : 0));
          const a = f(i - cols - 1), b = f(i - cols), e = f(i - cols + 1);
          const l = f(i - 1), rr = f(i + 1);
          const g = f(i + cols - 1), h = f(i + cols), k = f(i + cols + 1);
          const gx = (e + 2 * rr + k) - (a + 2 * l + g);      // points toward filled
          const gy = (g + 2 * h + k) - (a + 2 * b + e);
          if (Math.abs(gx) + Math.abs(gy) < 3) continue;
          let ang = Math.atan2(gy / chh, gx / cw) * 57.2958;  // screen-space angle, y down
          if (ang < 0) ang += 360;
          let ch;
          if (ang < 22.5 || ang >= 337.5 || (ang >= 157.5 && ang < 202.5)) ch = EDGE_CH.side;
          else if (ang < 67.5) ch = EDGE_CH.slash;          // filled down-right: top-left edge
          else if (ang < 112.5) ch = EDGE_CH.up;            // filled below: top edge
          else if (ang < 157.5) ch = EDGE_CH.back;
          else if (ang < 247.5) ch = EDGE_CH.slash;
          else if (ang < 292.5) ch = EDGE_CH.down;          // filled above: bottom edge
          else ch = EDGE_CH.back;
          EC[i] = ch;
        }
      }
    }

    // emit = plot + the shared "gather from dust" / "dissolve to dust" transitions
    api.emit = function (x, y, z, r, g, b, ch) {
      const i = ++ctr;
      const A = fx.asm, D = fx.dis;
      if (A < 1 || D > 0) {
        const h1 = hash(i * 1.13), h2 = hash(i * 2.71 + 5.1), h3 = hash(i * 3.97 + 9.7), h4 = hash(i * 0.71 + 3.3);
        if (A < 1) {
          const a = ease.inOut(clamp(A * 1.7 - h4 * 0.7));
          if (a < 1) {
            if (h2 > 0.1 + a * 0.9) return;
            const m = 1 - a, sw = m * 2.2;
            let sx = (h1 - 0.5) * 2 * fx.spread, sz = (h3 - 0.5) * 2 * fx.spread * fx.zs;
            const cs = Math.cos(sw), sn = Math.sin(sw);
            const qx = sx * cs - sz * sn; sz = sx * sn + sz * cs; sx = qx;
            x = x * a + (fx.cx + sx) * m;
            y = y * a + (fx.cy + (h2 - 0.5) * 2 * fx.spread) * m;
            z = z * a + (fx.cz + sz) * m;
            r = lerp(r, fx.dust[0], m); g = lerp(g, fx.dust[1], m); b = lerp(b, fx.dust[2], m);
          }
        }
        if (D > 0) {
          const d = clamp(D * 1.6 - h4 * 0.6);
          if (d > 0) {
            if (d >= 1 || h2 < d * 0.6) return;
            x += ((h1 - 0.5) * fx.drift + (x - fx.cx) * 0.5) * d;
            y += d * d * fx.rise * (0.4 + h2);
            z += ((h3 - 0.5) * fx.drift + (z - fx.cz) * 0.5) * d * fx.zs;
            const f = 1 - d;
            r = lerp(fx.dust[0], r, f) * f; g = lerp(fx.dust[1], g, f) * f; b = lerp(fx.dust[2], b, f) * f;
          }
        }
      }
      api.plot(x, y, z, r, g, b, ch);
    };

    // debug: the glyph grid as text (mode 'l' = luminance map instead of glyphs)
    api.dump = function (mode, C0, R0, C1, R1) {
      let out = '', r0 = rows, r1 = 0, c0 = cols, c1 = 0;
      for (let i = 0; i < N; i++) if (depth[i] < 1e9) { const r = (i / cols) | 0, c = i % cols; r0 = Math.min(r0, r); r1 = Math.max(r1, r); c0 = Math.min(c0, c); c1 = Math.max(c1, c); }
      if (C0 !== undefined) { c0 = Math.max(0, C0); r0 = Math.max(0, R0); c1 = Math.min(cols - 1, C1); r1 = Math.min(rows - 1, R1); }
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * cols + c;
          if (depth[i] >= 1e9) { out += ' '; continue; }
          if (mode === 'l') { const l = (R[i] * 0.3 + G[i] * 0.59 + B[i] * 0.11) / 255; out += ' .:-=+*#%@'[Math.min(9, (l * 10) | 0)]; continue; }
          let code = (o.edges && EC[i]) || (C[i] & 0x3FFF);
          if (code < 9) { const ts = textSets[code]; code = ts && ts.length ? ts[(c + r * o.stride) % ts.length] : 46; }
          out += String.fromCharCode(code);
        }
        out += '\n';
      }
      return out;
    };
    // render a scene into the grid without showing it, and return its finished cells
    // [{c, r, d, R, G, B, ch}] (edges, glows and text resolved): used for morphing between scenes
    api.opt = o;
    api.snapshot = function (draw) {
      api.begin(); draw();
      if (o.fillHoles) fillHoles();
      applyGlows();
      if (o.edges) traceEdges();
      const out = [], eb = o.edgeBoost;
      for (let i = 0; i < N; i++) {
        if (depth[i] >= 1e9) continue;
        const r = (i / cols) | 0, c = i - r * cols, ec = o.edges ? EC[i] : 0;
        let rr = R[i], gg = G[i], bb = B[i];
        if (ec) { rr = Math.min(255, rr * eb); gg = Math.min(255, gg * eb); bb = Math.min(255, bb * eb); }
        if (rr + gg + bb < 8) continue;
        let code = (ec && o.edgeChars) || (C[i] & 0x3FFF);
        if (code < 9) { const ts = textSets[code]; code = ts && ts.length ? ts[(c + r * o.stride) % ts.length] : 46; }
        out.push({ c, r, d: depth[i], R: rr, G: gg, B: bb, ch: code });
      }
      api.begin();
      return out;
    };
    api.end = function () {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
      ctx.fillStyle = o.bg; ctx.fillRect(0, 0, W, H);
      if (o.fillHoles) fillHoles();
      applyGlows();
      if (o.edges) traceEdges();
      const eb = o.edgeBoost, el = o.edgeLift;
      ctx.font = chh.toFixed(2) + 'px ' + FONT; ctx.textBaseline = 'top';
      let last = -1;
      for (let r = 0; r < rows; r++) {
        const y = r * chh;
        let i = r * cols;
        for (let c = 0; c < cols; c++, i++) {
          if (depth[i] >= 1e9) continue;
          const ec = o.edges ? EC[i] : 0;
          let rr = R[i], gg = G[i], bb = B[i];
          if (ec) {
            rr = Math.min(255, rr * eb); gg = Math.min(255, gg * eb); bb = Math.min(255, bb * eb);
            if (el) { rr = Math.min(255, rr + el[0]); gg = Math.min(255, gg + el[1]); bb = Math.min(255, bb + el[2]); }   // e.g. a moonlit outline on black fur
          }
          const k = ((rr >> 3) << 10) | ((gg >> 3) << 5) | (bb >> 3);
          if (k === 0) continue;
          if (k !== last) { ctx.fillStyle = colStr(k); last = k; }
          let code = (ec && o.edgeChars) || (C[i] & 0x3FFF);   // edgeChars:false = keep glyphs, just light the rim
          if (code < 9) { const ts = textSets[code]; code = ts && ts.length ? ts[(c + r * o.stride) % ts.length] : 46; }
          ctx.fillText(charStr(code), c * cw, y);
        }
      }
      if (o.bloom > 0) {
        const a = gA.x, b = gB.x;
        a.globalCompositeOperation = 'copy'; a.imageSmoothingEnabled = true; a.imageSmoothingQuality = 'high';
        a.drawImage(canvas, 0, 0, gA.c.width, gA.c.height);
        b.globalCompositeOperation = 'copy'; b.imageSmoothingEnabled = true; b.imageSmoothingQuality = 'high';
        b.drawImage(gA.c, 0, 0, gB.c.width, gB.c.height);
        ctx.globalCompositeOperation = 'lighter'; ctx.imageSmoothingEnabled = true;
        ctx.globalAlpha = o.bloom * 0.5; ctx.drawImage(gA.c, 0, 0, W, H);
        ctx.globalAlpha = o.bloom * 0.85; ctx.drawImage(gB.c, 0, 0, W, H);
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
      ctx.fillStyle = vignette; ctx.fillRect(0, 0, W, H);
    };

    // ---------- HUD, controls, recording ----------
    let hud = null, hudTimer = 0;
    function flash(msg, ms) {
      if (!hud) return;
      hud.querySelector('.msg').textContent = msg || '';
      showHud(ms || 2500);
    }
    function showHud(ms) {
      if (!hud || hud.dataset.off === '1') return;
      hud.classList.add('on'); clearTimeout(hudTimer);
      hudTimer = setTimeout(() => hud.classList.remove('on'), ms || 2500);
    }
    if (!embed && o.hud !== false) {
      hud = document.createElement('div');
      hud.className = 'hud';
      hud.innerHTML = '<span class="name"></span>' +
        '<span class="keys">space pause &middot; r replay &middot; v record loop &middot; f fullscreen &middot; h hide</span>' +
        '<span class="msg"></span>';
      hud.querySelector('.name').textContent = o.name;
      document.body.appendChild(hud);
      addEventListener('mousemove', () => showHud());
      showHud(3500);
    }

    api.run = function (frame) {
      let last = performance.now(), paused = params.has('pause'), t = parseFloat(params.get('t') || '0'), rec = null, chunks = [];
      api.seek = (v, pause) => { t = v; if (pause !== undefined) paused = pause; };
      const speed = parseFloat(params.get('speed') || '1');
      function startRec() {
        const types = ['video/mp4;codecs=avc1.640028', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
        const mime = window.MediaRecorder && types.find((m) => MediaRecorder.isTypeSupported(m));
        if (!mime) { flash('recording is not supported in this browser'); return; }
        rec = new MediaRecorder(canvas.captureStream(60), { mimeType: mime, videoBitsPerSecond: 16e6 });
        chunks = [];
        rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
        rec.onstop = () => {
          const blob = new Blob(chunks, { type: mime });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = o.name + (mime.includes('mp4') ? '.mp4' : '.webm');
          a.click();
          flash('saved ' + a.download, 4000);
          rec = null;
        };
        t = 0; paused = false; rec.start();
        flash('● recording one loop…', 1500);
      }
      addEventListener('keydown', (e) => {
        const k = e.key.toLowerCase();
        if (k === ' ') { paused = !paused; e.preventDefault(); }
        else if (k === 'r') t = 0;
        else if (k === 'h' && hud) { hud.dataset.off = hud.dataset.off === '1' ? '0' : '1'; hud.classList.remove('on'); }
        else if (k === 'f') { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); }
        else if (k === 'v') { if (rec) rec.stop(); else if (o.loop) startRec(); }
      });
      function tick(now) {
        const dt = Math.min(0.05, (now - last) / 1000); last = now;
        if (!paused) t += dt * speed;
        if (o.loop && t >= o.loop) { t -= o.loop - (o.loopStart || 0); if (rec) rec.stop(); }   // loopStart: an intro that plays once
        api.t = t;
        api.begin(); frame(t, paused ? 0 : dt * speed); api.end();
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    };
    return api;
  }

  global.ASCII = { AsciiEngine, hash, hash2, noise2, clamp, lerp, smooth, ease, TAU };
})(window);
