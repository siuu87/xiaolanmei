/*!
 * avatar-kiss · 亲亲捏脸
 * One side's chat avatar grows a jelly arm, drags the other avatar over tug by tug,
 * kisses it, then squishes its cheeks like dough. The one being dragged gets a
 * button: mash it to struggle (fill the meter and you break free), hold it to
 * say stop (the arm lets go at once). You get back how it went.
 * Zero dependencies. Touch + mouse. MIT.
 *
 * Usage:
 *   const kiss = AvatarKiss.attach({
 *     container: document.querySelector(".chat"),  // scroll container holding the rows
 *     from: ".msg.them",                           // rows of the side that reaches out
 *     to: ".msg.me",                               // rows of the side that gets dragged over
 *     avatar: ".avatar",                           // avatar element inside a row (round; img or background-image)
 *   });
 *   const r = await kiss.play();          // { struggle, dur, released: "none" | "tap" | "hold" }, or null if it didn't play
 *   const back = await kiss.awaitReturn(); // true if they tap the other avatar / you call noteSent() within the window
 *   kiss.noteSent(); kiss.nuzzle(); kiss.options; kiss.destroy();
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AvatarKiss = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const DEFAULTS = {
    from: ".msg.them",
    to: ".msg.me",
    avatar: ".avatar",
    // countdown on the button before the arm moves
    count: 3,            // beats; 0 = no countdown
    countMs: 700,        // ms per beat
    // drag over
    reachMs: 280,        // arm travels from one avatar to the other
    pullMs: 1800,        // whole drag
    tugs: 3,             // drag in this many tugs; 1 = one clean pull
    slip: 0.25,          // how much of each tug slides back (the tug-of-war feel)
    // kiss / pinch
    kissMs: 700,
    pinchMs: 1800,
    pinchHz: 2.6,        // squishes per second
    pinchAmp: 0.28,      // how flat
    // struggle
    breakAt: 7,          // meter needed to break free; each tap +1
    decay: 1.2,          // meter lost per second — tap slower than this and you never get out
    gripUp: 0.03,        // each tap makes the grip this much tighter (meter drains faster, squish gets flatter)
    addMs: 220,          // each tap extends the pinch by this much
    maxExtra: 4000,      // cap on that extension
    kick: 22,            // px the dragged avatar lunges away per tap before being hauled back
    holdMs: 500,         // hold the button this long = stop
    returnWin: 10,       // seconds awaitReturn() waits
    dim: 0.5,            // page dim while it plays
    zIndex: 1000,
    haptics: true,
    fallbackFill: "#5b6f80",   // arm colour when the avatar's average colour can't be read
    heartFill: "#F0827A",
    labels: { button: "挣扎", caption: "狂点＝闹 · 长按＝松开", countCaption: "要亲你了 · 长按＝不要" },
  };
  const NS = "http://www.w3.org/2000/svg";
  const reduced = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
  const eoc = (k) => 1 - Math.pow(1 - clamp(k, 0, 1), 3);
  const eio = (k) => { k = clamp(k, 0, 1); return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2; };
  const lerp = (a, b, k) => ({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k });
  const unit = (x, y) => { const d = Math.hypot(x, y) || 1; return { x: x / d, y: y / d }; };
  function svgEl(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
  let playing = false;   // one stage at a time, page-wide

  // tug i: surge from where the last one slid back to up to (i+1)/n, then slide back slip/n (the last tug doesn't)
  function tugProgress(k, n, slip) {
    k = clamp(k, 0, 1); if (k >= 1) return 1;
    const f = k * n, i = Math.min(Math.floor(f), n - 1), s = f - i;
    const a = i / n - (i > 0 ? slip / n : 0), b = (i + 1) / n, c = i === n - 1 ? 1 : b - slip / n;
    return s < 0.5 ? a + (b - a) * eoc(s / 0.5) : b + (c - b) * eio((s - 0.5) / 0.5);
  }

  const fillCache = new Map();
  // the arm is the avatar's average colour, lifted a little (cross-origin images taint the canvas → fallback)
  function averageFill(url, bgColor, fallback, cb) {
    if (!url) return cb(bgColor && bgColor !== "rgba(0, 0, 0, 0)" && bgColor !== "transparent" ? bgColor : fallback);
    if (fillCache.has(url)) return cb(fillCache.get(url));
    const im = new Image();
    im.onload = () => {
      let col = fallback;
      try {
        const c = document.createElement("canvas"); c.width = c.height = 16;
        const g = c.getContext("2d"); g.drawImage(im, 0, 0, 16, 16);
        const d = g.getImageData(0, 0, 16, 16).data; let r = 0, gg = 0, b = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 128) continue; r += d[i]; gg += d[i + 1]; b += d[i + 2]; n++; }
        const mix = (v) => Math.round((v / Math.max(n, 1)) * 0.72 + 255 * 0.28);
        if (n) col = `rgb(${mix(r)},${mix(gg)},${mix(b)})`;
      } catch (_) {}
      fillCache.set(url, col); cb(col);
    };
    im.onerror = () => cb(fallback);
    im.src = url;
  }

  function attach(userOpts) {
    const opts = Object.assign({}, DEFAULTS, userOpts || {});
    opts.labels = Object.assign({}, DEFAULTS.labels, (userOpts && userOpts.labels) || {});
    const container = opts.container || document.body;
    let abortPlay = null, retDone = null, nuzzleRaf = 0;
    const buzz = (p) => { if (!opts.haptics) return; try { navigator.vibrate && navigator.vibrate(p); } catch (_) {} };

    function latestAvatar(rowSel) {
      const rs = container.querySelectorAll(rowSel);
      for (let i = rs.length - 1; i >= 0; i--) {
        const a = rs[i].querySelector(opts.avatar);
        if (a && a.offsetParent !== null && getComputedStyle(a).visibility !== "hidden") return a;
      }
      return null;
    }
    function imageOf(av) {
      if (av.tagName === "IMG") return av.currentSrc || av.src || "";
      const im = av.querySelector && av.querySelector("img");
      if (im) return im.currentSrc || im.src || "";
      const m = (getComputedStyle(av).backgroundImage || "").match(/url\(["']?(.*?)["']?\)/);
      return m ? m[1] : "";
    }
    // where the avatar is on screen; if it has scrolled out of the container, stand at the nearest edge instead
    function headOf(av) {
      const rc = av.getBoundingClientRect(), r = rc.width / 2;
      const box = container === document.body ? { top: 0, bottom: window.innerHeight } : container.getBoundingClientRect();
      const lo = Math.max(box.top, 0) + r + 6, hi = Math.min(box.bottom, window.innerHeight) - r - 6;
      return { cx: rc.left + r, cy: hi > lo ? clamp(rc.top + r, lo, hi) : rc.top + r, r, url: imageOf(av), bg: getComputedStyle(av).backgroundColor };
    }
    function headEl(h) {
      const d = document.createElement("div"); d.className = "ak-head";
      d.style.cssText = `left:${h.cx - h.r}px; top:${h.cy - h.r}px; width:${h.r * 2}px; height:${h.r * 2}px;`;
      if (h.url) d.style.backgroundImage = `url("${h.url.replace(/"/g, '\\"')}")`;
      d.style.backgroundColor = h.bg;
      return d;
    }

    /* Play it once. Resolves { struggle, dur, released } — or null when it can't play
       (an avatar is missing, another one is playing, reduced motion: nobody got the chance to struggle, so nothing to report). */
    function play() {
      const fromAv = latestAvatar(opts.from), toAv = latestAvatar(opts.to);
      if (playing || !fromAv || !toAv || reduced()) return Promise.resolve(null);
      playing = true;
      return new Promise((resolve) => {
        const T = opts, m = headOf(fromAv), h = headOf(toAv);
        const M = { x: m.cx, y: m.cy }, H0 = { x: h.cx, y: h.cy };
        const sgn = H0.x >= M.x ? 1 : -1;                                       // which side the dragged one comes from
        const P = { x: M.x + sgn * (m.r + h.r * 0.82), y: M.y + m.r - h.r };    // dragged right up next to it, bottoms aligned
        const dir = unit(H0.x - M.x, H0.y - M.y), near = unit(P.x - M.x, P.y - M.y);

        const stage = document.createElement("div"); stage.className = "ak-stage";
        stage.style.zIndex = T.zIndex; stage.style.setProperty("--ak-dim", T.dim);
        const W = window.innerWidth, H = window.innerHeight;
        const svg = svgEl("svg", { class: "ak-goo", width: W, height: H, viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
        const defs = svgEl("defs", {}), f = svgEl("filter", { id: "akGoo", x: "-50%", y: "-50%", width: "200%", height: "200%", "color-interpolation-filters": "sRGB" });
        f.appendChild(svgEl("feGaussianBlur", { in: "SourceGraphic", stdDeviation: String(Math.max(4, m.r * 0.28)), result: "blur" }));
        f.appendChild(svgEl("feColorMatrix", { in: "blur", mode: "matrix", values: "1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" }));
        defs.appendChild(f); svg.appendChild(defs);
        const goo = svgEl("g", { filter: "url(#akGoo)", fill: T.fallbackFill });
        const base = svgEl("circle", { cx: M.x, cy: M.y, r: m.r * 0.9 }), neck = svgEl("path", { d: "" }), blob = svgEl("circle", { cx: M.x, cy: M.y, r: m.r * 0.4 });
        goo.appendChild(base); goo.appendChild(neck); goo.appendChild(blob); svg.appendChild(goo);
        averageFill(m.url, m.bg, T.fallbackFill, (col) => goo.setAttribute("fill", col));
        const herEl = headEl(h), meEl = headEl(m);
        const wrap = document.createElement("div"); wrap.className = "ak-btnwrap";
        const btn = document.createElement("button"); btn.className = "ak-btn"; btn.type = "button";
        const lab = document.createElement("span"); lab.textContent = T.labels.button; btn.appendChild(lab);
        const cap = document.createElement("div"); cap.className = "ak-cap"; cap.textContent = T.labels.caption;
        wrap.appendChild(btn); wrap.appendChild(cap);
        stage.appendChild(svg); stage.appendChild(herEl); stage.appendChild(meEl); stage.appendChild(wrap);
        document.body.appendChild(stage);
        // the real avatars step aside, the stage copies take over
        const hidden = [fromAv, toAv].map((av) => [av, av.style.visibility]);
        hidden.forEach(([av]) => { av.style.visibility = "hidden"; });
        let raf = requestAnimationFrame(() => stage.classList.add("on"));

        // countdown: the button counts down before the arm moves. Taps don't count yet; holding still means stop (dur = 0: called off before it began)
        const nCount = Math.max(0, Math.round(T.count));
        let phase = nCount ? "count" : "reach", t0 = performance.now(), last = t0, began = nCount ? 0 : t0, shown = -1;
        if (nCount) { btn.classList.add("counting"); cap.textContent = T.labels.countCaption; }
        let taps = 0, meter = 0, grip = 0, extra = 0, released = "none", dur = 0, kissed = false;
        const kick = { d: 0, v: 0 };                                            // a struggle: lunge toward home, hauled back by a spring
        const her = { x: H0.x, y: H0.y, vx: 0, vy: 0, sx: 1, sy: 1, rot: 0, st: 0, ang: 0, rad: 50 };
        const me = { x: 0, y: 0, rot: 0 };
        let bl = { x: M.x, y: M.y }, blR = m.r * 0.4, prev = { x: H0.x, y: H0.y }, armFrom = null;

        function paintArm() {
          const gx = bl.x - M.x - me.x, gy = bl.y - M.y - me.y, gd = Math.hypot(gx, gy);
          base.setAttribute("cx", M.x + me.x); base.setAttribute("cy", M.y + me.y);
          blob.setAttribute("cx", bl.x); blob.setAttribute("cy", bl.y); blob.setAttribute("r", Math.max(blR, 1));
          if (gd < 1) { neck.setAttribute("d", ""); return; }
          const ux = gx / gd, uy = gy / gd, nx = -uy, ny = ux, ax = M.x + me.x, ay = M.y + me.y;
          const k = Math.min(gd / 150, 1), wa = m.r * 0.5 * (1 - 0.4 * k), wb = blR * 0.7, wm = Math.min(wa, wb) * (0.6 - 0.35 * k);
          const mx = (ax + bl.x) / 2, my = (ay + bl.y) / 2;
          neck.setAttribute("d", `M${ax + nx * wa},${ay + ny * wa} Q${mx + nx * wm},${my + ny * wm} ${bl.x + nx * wb},${bl.y + ny * wb} L${bl.x - nx * wb},${bl.y - ny * wb} Q${mx - nx * wm},${my - ny * wm} ${ax - nx * wa},${ay - ny * wa} Z`);
        }
        function paint() {
          const a = her.ang * 180 / Math.PI;
          herEl.style.transform = `translate(${her.x - H0.x}px, ${her.y - H0.y}px) rotate(${a}deg) scale(${1 + her.st}, ${1 - her.st * 0.6}) rotate(${-a}deg) rotate(${her.rot}deg) scale(${her.sx}, ${her.sy})`;
          herEl.style.borderRadius = her.rad + "%";
          meEl.style.transform = `translate(${me.x}px, ${me.y}px) rotate(${me.rot}deg)`;
          paintArm();
          btn.style.setProperty("--ak-fill", clamp(meter / T.breakAt, 0, 1).toFixed(3));
        }
        function heart() {
          const d = document.createElement("div"); d.className = "ak-heart";
          d.style.left = (M.x + me.x + sgn * m.r * 0.95) + "px"; d.style.top = (M.y - m.r * 0.7) + "px";
          d.innerHTML = `<svg viewBox="0 0 24 24" width="22" height="22"><path fill="${T.heartFill}" d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
          stage.appendChild(d);
        }
        function end(kind) {
          if (phase === "release" || phase === "break" || phase === "letgo") return;
          released = kind; dur = began ? (performance.now() - began) / 1000 : 0;
          phase = kind === "tap" ? "break" : kind === "hold" ? "letgo" : "release";
          t0 = performance.now(); armFrom = { x: bl.x, y: bl.y };
          wrap.classList.add("off"); stage.classList.remove("on");
          if (kind === "tap") { her.vx = dir.x * 900; her.vy = dir.y * 900; me.x -= near.x * 9; me.rot -= 10 * sgn; buzz(30); }
          else if (kind === "hold") { her.from = { x: her.x, y: her.y }; svg.style.opacity = "0"; buzz(20); }
        }
        function tap() {
          if (phase !== "reach" && phase !== "tug" && phase !== "kiss" && phase !== "pinch") return;
          taps++; meter += 1;
          grip = Math.min(1, grip + T.gripUp);
          extra = Math.min(T.maxExtra, extra + T.addMs);
          if (phase !== "reach") kick.v += T.kick * 14;
          buzz(8);
          if (meter >= T.breakAt) end("tap");
        }
        // the button, per finger (two thumbs alternating must both count): up before the threshold = one struggle;
        // any finger held to the threshold = stop, without waiting for it to lift
        const downs = new Map();
        const clearDowns = () => { downs.forEach((t) => clearTimeout(t)); downs.clear(); btn.classList.remove("down"); };
        btn.addEventListener("pointerdown", (e) => {
          e.preventDefault(); btn.classList.add("down");
          clearTimeout(downs.get(e.pointerId));
          downs.set(e.pointerId, setTimeout(() => { clearDowns(); end("hold"); }, T.holdMs));
        });
        btn.addEventListener("pointerup", (e) => {
          if (!downs.has(e.pointerId)) return;
          clearTimeout(downs.get(e.pointerId)); downs.delete(e.pointerId);
          if (!downs.size) btn.classList.remove("down");
          tap();
        });
        btn.addEventListener("pointercancel", (e) => {
          clearTimeout(downs.get(e.pointerId)); downs.delete(e.pointerId);
          if (!downs.size) btn.classList.remove("down");
        });
        btn.addEventListener("contextmenu", (e) => e.preventDefault());

        function teardown() {
          cancelAnimationFrame(raf); clearDowns();
          stage.remove(); hidden.forEach(([av, v]) => { av.style.visibility = v; });
          playing = false; abortPlay = null;
        }
        abortPlay = () => { teardown(); resolve(null); };
        function finish() { teardown(); resolve({ struggle: taps, dur: Math.round(dur * 10) / 10, released }); }

        function frame(now) {
          const dt = Math.min((now - last) / 1000, 0.032); last = now;
          const t = now - t0;
          meter = Math.max(0, meter - T.decay * (1 + grip * 2) * dt);
          const ks = 200 * (1 + grip * 3);
          kick.v += (-ks * kick.d - 16 * kick.v) * dt; kick.d += kick.v * dt;
          const settle = 1 - Math.exp(-14 * dt);

          if (phase === "count") {
            const left = nCount - Math.floor(t / T.countMs);
            if (left <= 0) { phase = "reach"; t0 = now; began = now; lab.textContent = T.labels.button; cap.textContent = T.labels.caption; btn.classList.remove("counting", "beat"); buzz(14); }
            else if (left !== shown) { shown = left; lab.textContent = String(left); btn.classList.remove("beat"); void btn.offsetWidth; btn.classList.add("beat"); buzz(8); }
          } else if (phase === "reach") {
            const G = { x: H0.x - dir.x * h.r * 0.75, y: H0.y - dir.y * h.r * 0.75 };
            bl = lerp(M, G, eoc(t / T.reachMs));
            if (t >= T.reachMs) { phase = "tug"; t0 = now; her.sx = 0.9; buzz(10); }
          } else if (phase === "tug" || phase === "kiss" || phase === "pinch") {
            let b = P;
            if (phase === "tug") {
              b = lerp(H0, P, tugProgress(t / T.pullMs, Math.max(1, Math.round(T.tugs)), T.slip));
              const sp = Math.hypot(b.x - prev.x, b.y - prev.y) / Math.max(dt, 0.001);
              if (sp > 20) her.ang = Math.atan2(b.y - prev.y, b.x - prev.x);
              her.st += (clamp(sp / 2200, 0, 0.32) - her.st) * settle;
              const strain = clamp(sp / 1000, 0, 1);                             // leans back when it pulls hard
              me.x += (-near.x * 6 * strain - me.x) * settle; me.y += (-near.y * 6 * strain - me.y) * settle; me.rot += (-9 * sgn * strain - me.rot) * settle;
              her.sx += (1 - her.sx) * settle;
              if (t >= T.pullMs) { phase = "kiss"; t0 = now; }
            } else if (phase === "kiss") {
              const k = t / T.kissMs;
              const a = k < 0.35 ? eoc(k / 0.35) : k < 0.7 ? 1 : 1 - 0.55 * eio((k - 0.7) / 0.3);
              me.x = near.x * m.r * 0.5 * a; me.y = near.y * m.r * 0.5 * a; me.rot = 14 * sgn * a;
              her.st += (0 - her.st) * settle;
              her.sx = 1 - 0.14 * a; her.sy = 1 + 0.05 * a; her.rot = -8 * sgn * a;
              if (!kissed && k >= 0.35) { kissed = true; heart(); buzz([12, 50, 18]); }
              if (t >= T.kissMs) { phase = "pinch"; t0 = now; }
            } else {
              const A = Math.min(T.pinchAmp * (1 + grip * 1.5), 0.6) * Math.min(t / 200, 1);
              const s = Math.sin(2 * Math.PI * T.pinchHz * t / 1000);
              her.sx = 1 + A * s; her.sy = 1 - A * s * 0.8;
              her.rot = sgn * (-8 * 0.45 + 7 * Math.sin(Math.PI * T.pinchHz * t / 1000 + 1));
              her.rad = 50 - 14 * Math.abs(s);
              me.x = near.x * m.r * (0.22 + 0.05 * s); me.y = near.y * m.r * 0.22; me.rot = sgn * (6 + 3 * s);
              blR = m.r * (0.4 + 0.08 * s);
              if (t >= T.pinchMs + extra) end("none");
            }
            prev = b;
            const home = unit(H0.x - b.x, H0.y - b.y), hu = Math.hypot(H0.x - b.x, H0.y - b.y) < 2 ? dir : home;
            her.x = b.x + hu.x * kick.d; her.y = b.y + hu.y * kick.d;
            const toMe = unit(her.x - M.x, her.y - M.y);
            bl = { x: her.x - toMe.x * h.r * 0.75, y: her.y - toMe.y * h.r * 0.75 };
          } else {
            // three endings: release = done squishing, put back (spring) / break = broke free (shoots home, bouncier)
            //                letgo = stop (the arm just lets go; carried home flat, no bounce)
            if (phase === "letgo") {
              const p = lerp(her.from, H0, eio(t / 420)); her.x = p.x; her.y = p.y;
            } else {
              const K = phase === "break" ? 260 : 170, C = phase === "break" ? 9 : 13;
              her.vx += (-K * (her.x - H0.x) - C * her.vx) * dt; her.vy += (-K * (her.y - H0.y) - C * her.vy) * dt;
              her.x += her.vx * dt; her.y += her.vy * dt;
            }
            her.sx += (1 - her.sx) * settle; her.sy += (1 - her.sy) * settle; her.rot += (0 - her.rot) * settle; her.st += (0 - her.st) * settle; her.rad += (50 - her.rad) * settle;
            me.x += (0 - me.x) * settle * 0.6; me.y += (0 - me.y) * settle * 0.6; me.rot += (0 - me.rot) * settle * 0.6;
            bl = lerp(armFrom, M, eoc(t / (phase === "break" ? 120 : 220)));
            blR += (m.r * 0.3 - blR) * settle;
            const endMs = phase === "letgo" ? 520 : phase === "break" ? 1100 : 900;
            if (t >= endMs) { finish(); return; }
          }
          paint();
          raf = requestAnimationFrame(frame);
        }
        raf = requestAnimationFrame(frame);
      });
    }

    /* Did they come back? Within `sec` seconds: a tap on the other side's avatar (their own avatar nuzzles over)
       or a sent message (you call noteSent()) → true; time runs out → false. */
    function awaitReturn(sec) {
      if (retDone) retDone(false);
      return new Promise((resolve) => {
        const timer = setTimeout(() => done(false), (sec == null ? opts.returnWin : sec) * 1000);
        let hit = null;
        const onDown = (e) => {
          hit = null;
          const av = e.target.closest && e.target.closest(opts.avatar);
          if (!av || av !== latestAvatar(opts.from)) return;
          hit = { x: e.clientX, y: e.clientY, at: performance.now() };
        };
        const onUp = (e) => {
          if (!hit) return;
          const ok = performance.now() - hit.at <= 400 && Math.hypot(e.clientX - hit.x, e.clientY - hit.y) <= 8;
          hit = null;
          if (ok) { nuzzle(); done(true); }
        };
        function done(v) {
          clearTimeout(timer); retDone = null;
          container.removeEventListener("pointerdown", onDown); container.removeEventListener("pointerup", onUp);
          resolve(v);
        }
        retDone = done;
        container.addEventListener("pointerdown", onDown);
        container.addEventListener("pointerup", onUp);
      });
    }
    function noteSent() { if (retDone) retDone(true); }

    // the dragged side's avatar goes over by itself, bumps the other one, and comes home
    function nuzzle() {
      const fromAv = latestAvatar(opts.from), toAv = latestAvatar(opts.to);
      if (!fromAv || !toAv || playing || nuzzleRaf || reduced()) return false;
      const m = headOf(fromAv), h = headOf(toAv), sgn = h.cx >= m.cx ? 1 : -1;
      const dx = (m.cx + sgn * (m.r + h.r * 0.8)) - h.cx, dy = (m.cy + m.r - h.r) - h.cy;
      const keep = { translate: toAv.style.translate, zIndex: toAv.style.zIndex, position: toAv.style.position };
      if (getComputedStyle(toAv).position === "static") toAv.style.position = "relative";
      toAv.style.zIndex = "5";
      fromAv.style.setProperty("--ak-sgn", sgn);
      const t0 = performance.now(), GO = 300, STAY = 160, BACK = 340; let bumped = false;
      const tick = (now) => {
        const t = now - t0;
        const k = t < GO ? eoc(t / GO) : t < GO + STAY ? 1 : 1 - eio((t - GO - STAY) / BACK);
        toAv.style.translate = `${dx * k}px ${dy * k}px`;
        if (!bumped && t >= GO * 0.8) { bumped = true; buzz(12); fromAv.classList.add("ak-bump"); setTimeout(() => fromAv.classList.remove("ak-bump"), 500); }
        if (t < GO + STAY + BACK) nuzzleRaf = requestAnimationFrame(tick);
        else { nuzzleRaf = 0; toAv.style.translate = keep.translate; toAv.style.zIndex = keep.zIndex; toAv.style.position = keep.position; }
      };
      nuzzleRaf = requestAnimationFrame(tick);
      return true;
    }

    function destroy() {
      if (abortPlay) abortPlay();
      if (retDone) retDone(false);
    }
    return { play, awaitReturn, noteSent, nuzzle, destroy, options: opts };
  }

  // stage, button and keyframes, injected once
  if (typeof document !== "undefined" && !document.getElementById("ak-style")) {
    const s = document.createElement("style"); s.id = "ak-style";
    s.textContent = `.ak-stage{position:fixed;inset:0;touch-action:none;background:rgba(20,26,34,0);transition:background .3s ease;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none}
.ak-stage.on{background:rgba(20,26,34,var(--ak-dim,.5))}
.ak-goo{position:absolute;left:0;top:0;overflow:visible;pointer-events:none;transition:opacity .15s ease}
.ak-head{position:absolute;border-radius:50%;background-size:cover;background-position:center;background-repeat:no-repeat;will-change:transform;pointer-events:none}
.ak-heart{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;pointer-events:none;animation:akHeart .95s cubic-bezier(.2,.8,.3,1) both}
@keyframes akHeart{0%{transform:translateY(0) scale(0);opacity:0}22%{transform:translateY(-10px) scale(1.25);opacity:1}40%{transform:translateY(-18px) scale(1);opacity:1}100%{transform:translateY(-52px) scale(.9);opacity:0}}
.ak-btnwrap{position:absolute;left:0;right:0;bottom:calc(30px + env(safe-area-inset-bottom));display:flex;flex-direction:column;align-items:center;gap:8px;transition:opacity .2s ease,transform .2s ease}
.ak-btnwrap.off{opacity:0;transform:translateY(12px);pointer-events:none}
.ak-btn{position:relative;overflow:hidden;width:104px;height:104px;border-radius:50%;border:1.5px solid rgba(255,255,255,.75);background:rgba(255,255,255,.14);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);color:#fff;font:600 18px -apple-system,"PingFang SC","Helvetica Neue",sans-serif;letter-spacing:.12em;padding:0;margin:0;cursor:pointer;touch-action:none;-webkit-tap-highlight-color:transparent;transition:transform .08s ease;animation:akBtnIn .35s cubic-bezier(.34,1.56,.5,1) both}
.ak-btn::before{content:"";position:absolute;left:0;right:0;bottom:0;height:calc(var(--ak-fill,0)*100%);background:rgba(224,103,90,.72)}
.ak-btn span{position:relative}
.ak-btn.down{transform:scale(.92)}
.ak-btn.counting span{display:inline-block;font-size:40px;letter-spacing:0;font-variant-numeric:tabular-nums}
.ak-btn.beat span{animation:akBeat .32s cubic-bezier(.34,1.56,.5,1) both}
@keyframes akBeat{from{transform:scale(1.7);opacity:.2}to{transform:scale(1);opacity:1}}
@keyframes akBtnIn{from{transform:scale(0)}to{transform:scale(1)}}
.ak-cap{color:rgba(255,255,255,.9);font:12px -apple-system,"PingFang SC","Helvetica Neue",sans-serif;padding:3px 10px;border-radius:10px;background:rgba(20,26,34,.55)}
.ak-bump{animation:akBump .45s cubic-bezier(.3,.7,.4,1)}
@keyframes akBump{0%{transform:none}30%{transform:translateX(calc(var(--ak-sgn,1)*-3px)) scale(.86,.92) rotate(calc(var(--ak-sgn,1)*-6deg))}65%{transform:scale(1.07,1.03)}100%{transform:none}}`;
    document.head.appendChild(s);
  }
  return { attach, DEFAULTS };
});
