/* Reliance Fuel: frame-sequence scrub, band copy, parallax, reveals.
   Scrub runs only on wide, fine-pointer screens without reduced motion.
   Everything else keeps the static poster and the readable copy stack. */
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.remove("no-js");
  root.classList.add("js");

  var FRAME_COUNT = 480;          // assets/frames/f0001.jpg .. f0480.jpg (20 s at 24 fps)
  var FRAME_PATH = "assets/frames/f";
  var LERP = 0.12;                // dt-normalized easing toward the scroll target
  var BAND_RAMP = 0.05;           // fraction of progress used for each fade edge
  var CONCURRENCY = 6;

  var reduceMQ = window.matchMedia("(prefers-reduced-motion: reduce)");
  var scrubMQ = window.matchMedia("(min-width: 900px) and (pointer: fine)");
  var reduceMotion = function () { return reduceMQ.matches; };
  var wantsScrub = function () { return scrubMQ.matches && !reduceMQ.matches; };

  var hero = document.querySelector(".hero");
  var canvas = document.querySelector(".hero__canvas");
  var ctx = canvas && canvas.getContext ? canvas.getContext("2d") : null;
  var bands = Array.prototype.slice.call(document.querySelectorAll(".hero .band"));
  var parallaxEls = Array.prototype.slice.call(document.querySelectorAll("[data-speed]"));
  var depthEls = Array.prototype.slice.call(document.querySelectorAll("[data-depth]"));
  var nav = document.querySelector(".nav");

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  /* Band alpha: 0 outside, eased ramps at both edges, full plateau between. */
  function bandAlpha(p, a, b) {
    var inRamp = clamp((p - a) / BAND_RAMP, 0, 1);
    var outRamp = clamp((b - p) / BAND_RAMP, 0, 1);
    var t = Math.min(inRamp, outRamp);
    return t * t * (3 - 2 * t);
  }

  /* ---------- Scrub state ---------- */
  var scrub = {
    started: false,
    images: new Array(FRAME_COUNT),
    loadedUpTo: 0,
    target: 0,
    current: 0,
    lastDrawn: -1,
    lastBandA: [],
    dpr: 1,
    cssW: 0,
    cssH: 0,
    raf: null,
    lastTime: 0,
    progress: 0
  };

  function frameSrc(i) {
    var n = String(i + 1);
    while (n.length < 4) n = "0" + n;
    return FRAME_PATH + n + ".jpg";
  }

  function resizeCanvas() {
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    scrub.dpr = Math.min(window.devicePixelRatio || 1, 2);
    scrub.cssW = rect.width;
    scrub.cssH = rect.height;
    canvas.width = Math.round(rect.width * scrub.dpr);
    canvas.height = Math.round(rect.height * scrub.dpr);
    scrub.lastDrawn = -1; // force a redraw at the new size
    draw(Math.round(scrub.current), true);
  }

  /* Load frames in order with limited concurrency. The first frame unlocks the canvas. */
  function loadFrames() {
    var next = 0;
    var active = 0;

    function pump() {
      while (active < CONCURRENCY && next < FRAME_COUNT) {
        (function (i) {
          active++;
          var img = new Image();
          img.decoding = "async";
          img.onload = img.onerror = function () {
            active--;
            if (i === 0 && img.complete && img.naturalWidth) onFirstFrame();
            pump();
          };
          img.src = frameSrc(i);
          scrub.images[i] = img;
        })(next);
        next++;
      }
      if (active === 0 && next >= FRAME_COUNT) scrub.loadedUpTo = FRAME_COUNT;
    }
    pump();
  }

  function onFirstFrame() {
    hero.classList.add("is-ready");
    scrub.lastDrawn = -1;
    draw(Math.round(scrub.current), true);
  }

  /* Draw the requested frame with cover fit. Walk back to the nearest decoded frame if needed. */
  function draw(index, force) {
    if (!ctx || !scrub.cssW) return;
    if (!force && index === scrub.lastDrawn) return;

    var i = index;
    var img = scrub.images[i];
    while (i > 0 && (!img || !img.complete || !img.naturalWidth)) {
      i--;
      img = scrub.images[i];
    }
    if (!img || !img.complete || !img.naturalWidth) return;

    var cw = canvas.width, ch = canvas.height;
    var iw = img.naturalWidth, ih = img.naturalHeight;
    var s = Math.max(cw / iw, ch / ih);
    var dw = iw * s, dh = ih * s;
    var dx = (cw - dw) / 2, dy = (ch - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
    scrub.lastDrawn = index;
  }

  function heroProgress() {
    var rect = hero.getBoundingClientRect();
    var total = hero.offsetHeight - window.innerHeight;
    if (total <= 0) return 0;
    return clamp(-rect.top / total, 0, 1);
  }

  function updateBands(p) {
    for (var k = 0; k < bands.length; k++) {
      var el = bands[k];
      var a = parseFloat(el.getAttribute("data-a"));
      var b = parseFloat(el.getAttribute("data-b"));
      var alpha = bandAlpha(p, a, b);
      // delta-gated DOM write
      if (scrub.lastBandA[k] === undefined || Math.abs(scrub.lastBandA[k] - alpha) > 0.003) {
        scrub.lastBandA[k] = alpha;
        el.style.setProperty("--a", alpha.toFixed(3));
      }
    }
  }

  function tick(now) {
    scrub.raf = null;
    var dt = scrub.lastTime ? Math.min(now - scrub.lastTime, 64) : 16.67;
    scrub.lastTime = now;

    scrub.progress = heroProgress();
    scrub.target = scrub.progress * (FRAME_COUNT - 1);
    var alpha = 1 - Math.pow(1 - LERP, dt / 16.67);
    scrub.current += (scrub.target - scrub.current) * alpha;

    var idx = clamp(Math.round(scrub.current), 0, FRAME_COUNT - 1);
    draw(idx, false);
    updateBands(scrub.progress);

    if (Math.abs(scrub.target - scrub.current) > 0.02) {
      scrub.raf = requestAnimationFrame(tick);
    } else {
      scrub.current = scrub.target;
      scrub.lastTime = 0; // rest: next scroll starts a fresh clock
    }
  }

  function requestScrubFrame() {
    if (!scrub.started || scrub.raf) return;
    scrub.raf = requestAnimationFrame(tick);
  }

  function startScrub() {
    if (scrub.started) return;
    scrub.started = true;
    resizeCanvas();
    loadFrames();
    scrub.lastBandA = [];
    requestScrubFrame();
  }

  function stopScrub() {
    if (scrub.raf) cancelAnimationFrame(scrub.raf);
    scrub.raf = null;
    scrub.lastBandA = [];
    if (hero) hero.classList.remove("is-ready");
    // Clear band state so the static stack reads cleanly
    bands.forEach(function (el) { el.style.removeProperty("--a"); });
  }

  /* ---------- Parallax and depth (transform only) ---------- */
  var parallaxRaf = null;
  function applyParallax() {
    parallaxRaf = null;
    if (reduceMotion()) return;
    var vh = window.innerHeight;
    var mid = vh / 2;
    parallaxEls.forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) return;
      var off = (r.top + r.height / 2) - mid;
      var sp = parseFloat(el.getAttribute("data-speed")) || 0;
      el.style.transform = "translate3d(0," + (off * sp).toFixed(1) + "px,0)";
    });
    depthEls.forEach(function (el) {
      var r = el.getBoundingClientRect();
      if (r.bottom < -200 || r.top > vh + 200) return;
      var off = (r.top + r.height / 2) - mid;
      var d = parseFloat(el.getAttribute("data-depth")) || 0;
      el.style.transform = "translate3d(0," + (off * d * 0.12).toFixed(1) + "px,0)";
    });
  }

  function onScroll() {
    if (nav) nav.classList.toggle("is-solid", window.scrollY > 80);
    if (!parallaxRaf) parallaxRaf = requestAnimationFrame(applyParallax);
    requestScrubFrame();
  }

  /* ---------- Reveals ---------- */
  function setupReveals() {
    var items = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window) || reduceMotion()) {
      items.forEach(function (el) { el.classList.add("is-in"); });
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) {
          e.target.classList.add("is-in");
          io.unobserve(e.target);
        }
      });
    }, { rootMargin: "0px 0px -12% 0px", threshold: 0.01 });
    items.forEach(function (el) { io.observe(el); });
  }

  /* ---------- Mode switching (live, from change listeners) ---------- */
  function applyMode() {
    var scrubOn = wantsScrub();
    root.classList.toggle("is-scrub", scrubOn);
    root.classList.toggle("is-static", !scrubOn);
    if (scrubOn) {
      if (canvas) canvas.style.display = "block";
      startScrub();
      onScroll();
    } else {
      stopScrub();
      if (scrub.started) {
        // keep started flag so re-entering scrub restarts cleanly
        scrub.started = false;
      }
      root.classList.remove("is-ready");
      applyParallax();
    }
    if (reduceMotion()) {
      bands.forEach(function (el) { el.style.removeProperty("--a"); });
    }
  }

  function onMQChange() { applyMode(); }
  [reduceMQ, scrubMQ].forEach(function (mq) {
    if (mq.addEventListener) mq.addEventListener("change", onMQChange);
    else if (mq.addListener) mq.addListener(onMQChange);
  });

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", function () {
    if (scrub.started) resizeCanvas();
    applyParallax();
    requestScrubFrame();
  }, { passive: true });

  // Pause when the tab is hidden: stop the loop, resume on return.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (scrub.raf) cancelAnimationFrame(scrub.raf);
      scrub.raf = null;
    } else {
      scrub.lastTime = 0;
      requestScrubFrame();
    }
  });

  setupReveals();
  applyMode();
  onScroll();
})();
