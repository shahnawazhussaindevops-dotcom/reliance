/* Reliance Fuel: scroll-scrubbed hero video, layered parallax, band copy, reveals.
   Follows ffmpeg-recipes.md: the scrub MP4 has a keyframe every 8 frames (-g 8),
   is fetched as a Blob (works on hosts without Range support), and is driven by
   a dt-normalized lerp toward the scroll target. Reduced motion gets the poster
   and the stacked copy with no pinning or movement. */
(function () {
  "use strict";

  var root = document.documentElement;
  root.classList.remove("no-js");
  root.classList.add("js");

  var LERP = 0.12;          // ffmpeg-recipes / skills.md: 0.12 per 16.7 ms frame
  var SEEK_EPSILON = 0.02;  // seconds: do not seek for changes smaller than this
  var BAND_RAMP = 0.05;     // fraction of hero progress used for each fade edge

  var reduceMQ = window.matchMedia("(prefers-reduced-motion: reduce)");
  var hero = document.querySelector(".hero");
  var video = document.getElementById("hero-video");
  var copy = document.querySelector(".hero__copy");
  var bands = Array.prototype.slice.call(document.querySelectorAll(".hero .band"));
  var nav = document.querySelector(".nav");
  var parallaxEls = Array.prototype.slice.call(document.querySelectorAll("[data-speed]"));
  var depthEls = Array.prototype.slice.call(document.querySelectorAll("[data-depth]"));

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  /* Band alpha: 0 outside, eased ramps at both edges, full plateau between. */
  function bandAlpha(p, a, b) {
    // A band that starts at 0 or ends at 1 has no edge on that side, so it stays fully on there.
    var inRamp = a <= 0 ? 1 : clamp((p - a) / BAND_RAMP, 0, 1);
    var outRamp = b >= 1 ? 1 : clamp((b - p) / BAND_RAMP, 0, 1);
    var t = Math.min(inRamp, outRamp);
    return t * t * (3 - 2 * t);
  }

  var state = {
    scrubbing: false,     // true while the scrub loop should run
    videoReady: false,
    objectUrl: null,
    target: 0,
    current: 0,
    progress: 0,
    raf: null,
    lastTime: 0,
    lastBandA: [],
    lastCopyY: null,
    lastVS: null
  };

  /* ---------- Video loading (Blob first, direct src as fallback) ---------- */
  function loadVideo() {
    if (state.videoReady || !video) return;
    var src = video.getAttribute("data-src");
    var direct = function () {
      video.src = src;
      video.load();
    };
    if (!window.fetch || !window.URL || !URL.createObjectURL) {
      direct();
      return;
    }
    fetch(src)
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.blob();
      })
      .then(function (blob) {
        state.objectUrl = URL.createObjectURL(blob);
        video.src = state.objectUrl;
        video.load();
      })
      .catch(function () {
        // file:// and blocked fetches land here; the direct src still scrubs where Range is supported
        direct();
      });
  }

  function onLoadedData() {
    if (state.videoReady) return;
    state.videoReady = true;
    video.pause();
    hero.classList.add("is-ready");
    requestTick();
  }

  function onVideoError() {
    // Page must stay complete without the video: drop back to the poster and stacked copy.
    state.videoReady = false;
    root.classList.remove("is-scrub");
    root.classList.add("is-static");
    hero.classList.remove("is-ready");
    state.scrubbing = false;
  }

  /* iOS and Android decode the first frame only after a user gesture. */
  function forceDecodeOnce() {
    if (!video || !state.videoReady) return;
    var p = video.play();
    if (p && p.then) p.then(function () { video.pause(); }).catch(function () {});
  }

  /* ---------- Scrub loop ---------- */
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
      if (state.lastBandA[k] === undefined || Math.abs(state.lastBandA[k] - alpha) > 0.003) {
        state.lastBandA[k] = alpha;
        el.style.setProperty("--a", alpha.toFixed(3));
      }
    }
  }

  function updateLayers(p) {
    // Layered parallax on the hero: copy rises slower than the footage, footage scales in slightly.
    var y = Math.round(p * -90);
    if (state.lastCopyY !== y) {
      state.lastCopyY = y;
      copy.style.setProperty("--py", y + "px");
    }
    var vs = (1 + p * 0.06).toFixed(4);
    if (state.lastVS !== vs) {
      state.lastVS = vs;
      video.style.setProperty("--vs", vs);
    }
  }

  function tick(now) {
    state.raf = null;
    var dt = state.lastTime ? Math.min(now - state.lastTime, 64) : 16.67;
    state.lastTime = now;

    state.progress = heroProgress();
    var duration = video && isFinite(video.duration) ? video.duration : 0;
    state.target = duration ? state.progress * duration : 0;

    var alpha = 1 - Math.pow(1 - LERP, dt / 16.67);
    state.current += (state.target - state.current) * alpha;

    // Gated seek: never queue a seek while one is in flight, and skip tiny changes.
    if (state.videoReady && duration && !video.seeking && Math.abs(state.current - video.currentTime) > SEEK_EPSILON) {
      try { video.currentTime = state.current; } catch (e) { /* ignore until ready */ }
    }

    updateBands(state.progress);
    updateLayers(state.progress);

    if (Math.abs(state.target - state.current) > 0.005 || video.seeking) {
      state.raf = requestAnimationFrame(tick);
    } else {
      state.current = state.target;
      state.lastTime = 0; // rest: the next scroll starts a fresh clock
    }
  }

  function requestTick() {
    if (!state.scrubbing || state.raf) return;
    state.raf = requestAnimationFrame(tick);
  }

  /* ---------- Parallax (transform only) ---------- */
  var parallaxRaf = null;
  function applyParallax() {
    parallaxRaf = null;
    if (reduceMQ.matches) return;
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
    requestTick();
  }

  /* ---------- Reveals ---------- */
  function setupReveals() {
    var items = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window) || reduceMQ.matches) {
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

  /* ---------- Mode: live, follows the reduced-motion query ---------- */
  function applyMode() {
    if (reduceMQ.matches) {
      state.scrubbing = false;
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = null;
      root.classList.remove("is-scrub");
      root.classList.add("is-static");
      if (video) video.pause();
      bands.forEach(function (el) { el.style.removeProperty("--a"); });
      applyParallax();
      return;
    }
    root.classList.remove("is-static");
    root.classList.add("is-scrub");
    state.scrubbing = true;
    loadVideo();
    onScroll();
  }

  if (video) {
    video.addEventListener("loadeddata", onLoadedData);
    video.addEventListener("error", onVideoError);
  }
  var first = true;
  document.addEventListener("touchstart", function () {
    if (first) { first = false; forceDecodeOnce(); }
  }, { once: true, passive: true });

  if (reduceMQ.addEventListener) reduceMQ.addEventListener("change", applyMode);
  else if (reduceMQ.addListener) reduceMQ.addListener(applyMode);

  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", function () {
    applyParallax();
    requestTick();
  }, { passive: true });

  // Pause the loop when the tab is hidden; resume on return.
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      if (state.raf) cancelAnimationFrame(state.raf);
      state.raf = null;
    } else {
      state.lastTime = 0;
      requestTick();
    }
  });

  setupReveals();
  applyMode();
  onScroll();
})();
