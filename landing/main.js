(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover:hover) and (pointer:fine)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- language ---------- */
  const KK = {
    open: "Симуляторды ашу", cur: "Ашу",
    n1: "Мүмкіндіктер", n2: "Автопилот", n3: "Бастау",
    eyebrow: "FLL · BIOGLOW · Симулятор",
    h1: "Мың рет <em>жеңіліп</em> үйренуге болатын жарыс.",
    sub: "FIRST LEGO League роботының физикалық симуляторы. Роботты құрастырыңыз, бағдарлама жазыңыз және BIOGLOW трассасын турнирге дейін жүргізіп көріңіз.",
    scroll: "Төмен", live: "Тірі симулятор · 60 FPS",
    s1: "BIOGLOW миссиясы", s2: "ең көп ұпай", s3: "секунд бір матч", s4: "робот детальдары",
    man: "Турнир екі жарым минут береді. Симулятор мыңдаған әрекет береді: арзанға қателесіңіз, әлсіз жерді табыңыз, ал үстелде робот сіз көргендей жүреді.",
    f1t: "Үстелдегідей физика",
    f1p: "Үйкеліс, доңғалақтың тайғанауы, гироскоп ауытқуы. Модельдер нағыз LEGO детальдарындай итеріледі, ілінеді және құлайды.",
    f2t: "Бүкіл BIOGLOW трассасы",
    f2p: "15 миссия, дәлдік жетондары және 2:30 таймер. Робот ұпайды қайда және неге жоғалтқаны көрінеді.",
    f3t: "Блоктар немесе код",
    f3p: "Scratch блоктары немесе JavaScript. Бір бағдарлама, бір робот, ол браузерде де, турнир жағдайында да бірдей жүреді.",
    r_eye: "Автопилот",
    r_t: "Бір батырма. Бүкіл трасса 80 секундта.",
    r_p: "Дайын маршрут BIOGLOW трассасын турнир жағдайында өтеді: тайғанау, гироскоп ауытқуы, дәл емес старт.",
    m1: "уақыт", m2: "ұпай · орташа", r_note: "маршрут сызбасы",
    c0: "Іске қосуға дайын",
    c1: "Үстел дайын. <em>«Автопилотты»</em> басыңыз.",
    legal: "Тәуелсіз оқу жобасы. LEGO® және FIRST® өз иелерінің тауар белгілері.",
  };
  const els = $$("[data-i]");
  const ruHTML = els.map((el) => el.innerHTML);
  const renderLang = (l) => {
    document.documentElement.lang = l;
    els.forEach((el, i) => (el.innerHTML = l === "kk" && KK[el.dataset.i] ? KK[el.dataset.i] : ruHTML[i]));
    $$(".lang span").forEach((s) => s.classList.toggle("on", s.dataset.l === l));
    try { localStorage.setItem("lang", l); } catch {}
  };

  /* ---------- text splitting ---------- */
  const splitTextNodes = (node) => {
    [...node.childNodes].forEach((ch) => {
      if (ch.nodeType === 3) {
        const frag = document.createDocumentFragment();
        ch.textContent.split(/(\s+)/).forEach((tok) => {
          if (!tok) return;
          if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(" ")); return; }
          const w = document.createElement("span");
          w.className = "w";
          [...tok].forEach((c) => { const s = document.createElement("span"); s.className = "c"; s.textContent = c; w.appendChild(s); });
          frag.appendChild(w);
        });
        ch.replaceWith(frag);
      } else if (ch.nodeType === 1) splitTextNodes(ch);
    });
  };
  const splitWords = (node) => {
    [...node.childNodes].forEach((ch) => {
      if (ch.nodeType === 3) {
        const frag = document.createDocumentFragment();
        ch.textContent.split(/(\s+)/).forEach((tok) => {
          if (!tok) return;
          if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(" ")); return; }
          const s = document.createElement("span"); s.className = "wd"; s.textContent = tok; frag.appendChild(s);
        });
        ch.replaceWith(frag);
      } else if (ch.nodeType === 1) splitWords(ch);
    });
  };
  const doSplit = () => {
    $$(".split").forEach((el) => splitTextNodes(el));
    $$(".words").forEach((el) => splitWords(el));
  };

  let stored = "ru";
  try { stored = localStorage.getItem("lang") === "kk" ? "kk" : "ru"; } catch {}
  if (stored === "kk") renderLang("kk");
  doSplit();

  /* ---------- route path (mm -> image px) ---------- */
  const P = (x, z) => [10 + ((x + 1181) / 2362) * 1784, 6 + ((z + 571.5) / 1143) * 1017];
  const pts = [
    [-680, 483], [-680, -205], [1085, -205], [760, 40], [990, 40], [990, -200], [1000, 430],
    [550, 475], [115, 470], [-180, 425], [-495, 475], [-790, 455],
    [-690, 46], [-690, -85], [-950, -85], [-690, -445], [-950, -445],
    [-495, -468], [-255, -446], [75, -472], [100, -340], [330, -340],
  ].map(([x, z]) => P(x, z));
  const rp = $("#rp"), rd = $("#rd");
  rp.setAttribute("d", pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" "));
  const len = rp.getTotalLength();
  rp.style.strokeDasharray = len;
  const setRoute = (p) => {
    rp.style.strokeDashoffset = len * (1 - p);
    const pt = rp.getPointAtLength(len * p);
    rd.setAttribute("cx", pt.x); rd.setAttribute("cy", pt.y);
    $("#mt").textContent = Math.round(p * 80);
    $("#ms").textContent = Math.round(p * 303);
  };

  /* ---------- features switch ---------- */
  const imgs = $$(".frame > *"), items = $$(".item");
  let cur = 0;
  const featSwitch = (i, first) => {
    if (!first && i !== cur) {
      imgs.forEach((im) => im.classList.remove("was"));
      imgs[cur].classList.remove("on");
      imgs[cur].classList.add("was");
    }
    imgs[i].classList.add("on");
    items.forEach((it, k) => it.classList.toggle("on", k === i));
    $("#fc").textContent = "0" + (i + 1);
    cur = i;
  };
  featSwitch(0, true);

  /* ---------- language toggle (re-splits text) ---------- */
  $(".lang").addEventListener("click", () => {
    renderLang(document.documentElement.lang === "kk" ? "ru" : "kk");
    doSplit();
    if (window.ScrollTrigger) { initWords(); ScrollTrigger.refresh(); }
  });

  /* ---------- no-motion fallback ---------- */
  if (reduce || !window.gsap) {
    $(".intro")?.remove();
    $$("[data-n]").forEach((b) => (b.textContent = b.dataset.n));
    $$(".wd").forEach((w) => (w.style.opacity = 1));
    setRoute(1);
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  /* ---------- smooth scroll ---------- */
  const lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  $$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); lenis.scrollTo(a.getAttribute("href"), { duration: 1.6 }); }));

  /* nav hide, progress bar, marquee velocity */
  const nav = $(".nav"), bar = $(".progress i");
  let lastY = 0;
  const marq = $(".marquee__row");
  const marqTween = gsap.to(marq, { xPercent: -50, duration: 45, ease: "none", repeat: -1 });
  lenis.on("scroll", ({ scroll, velocity, limit }) => {
    nav.classList.toggle("hide", scroll > lastY && scroll > 240);
    lastY = scroll;
    bar.style.transform = `scaleX(${limit ? scroll / limit : 0})`;
    marqTween.timeScale(1 + Math.min(Math.abs(velocity) * 0.25, 7) * (velocity < 0 ? -1 : 1));
    gsap.to(marq, { skewX: Math.max(-8, Math.min(8, -velocity * 0.35)), duration: 0.6, overwrite: "auto" });
  });

  /* ---------- intro + hero ---------- */
  const heroChars = $$(".hero__title .c");
  gsap.set(heroChars, { yPercent: 115, rotate: 5 });
  gsap.set([".hero .eyebrow", ".hero__sub", ".hero__cta"], { opacity: 0, y: 22 });
  gsap.set(".hero__img", { clipPath: "inset(18% 12% 0% 12% round 24px)", opacity: 0.001 });
  gsap.set(".hero__img video", { scale: 1.25 });
  gsap.set(".nav", { opacity: 0 });
  const counter = $(".intro__num b"), co = { v: 0 };
  const tl = gsap.timeline();
  tl.to(co, { v: 100, duration: 1.3, ease: "power2.inOut", onUpdate: () => (counter.textContent = Math.round(co.v)) })
    .to(".intro__bar i", { scaleX: 1, duration: 1.3, ease: "power2.inOut" }, 0)
    .to(".intro > *", { opacity: 0, y: -16, duration: 0.4, stagger: 0.04 })
    .to(".intro", { yPercent: -100, duration: 1.0, ease: "power4.inOut" })
    .to(".nav", { opacity: 1, duration: 0.8 }, "-=0.4")
    .to(".hero .eyebrow", { opacity: 1, y: 0, duration: 0.9, ease: "power3.out" }, "-=0.7")
    .to(heroChars, { yPercent: 0, rotate: 0, duration: 1.25, ease: "power4.out", stagger: { each: 0.018, from: "start" } }, "-=0.7")
    .to([".hero__sub", ".hero__cta"], { opacity: 1, y: 0, duration: 1, ease: "power3.out", stagger: 0.1 }, "-=0.9")
    .to(".hero__img", { opacity: 1, clipPath: "inset(0% 0% 0% 0% round 24px)", duration: 1.8, ease: "power4.out" }, "-=1.1")
    .to(".hero__img video", { scale: 1, duration: 2.2, ease: "power3.out" }, "<");
  tl.eventCallback("onComplete", () => { $(".intro")?.remove(); ScrollTrigger.refresh(); });

  /* hero: scroll parallax + pointer tilt */
  gsap.to(".hero__img video", { yPercent: 7, ease: "none", scrollTrigger: { trigger: ".hero__stage", start: "top bottom", end: "bottom top", scrub: true } });
  if (fine) {
    const stage = $(".hero__stage"), card = $(".hero__img");
    const rx = gsap.quickTo(card, "rotationX", { duration: 0.9, ease: "power3" });
    const ry = gsap.quickTo(card, "rotationY", { duration: 0.9, ease: "power3" });
    stage.addEventListener("pointermove", (e) => {
      const r = stage.getBoundingClientRect();
      ry(((e.clientX - r.left) / r.width - 0.5) * 7);
      rx(-((e.clientY - r.top) / r.height - 0.5) * 5);
    });
    stage.addEventListener("pointerleave", () => { rx(0); ry(0); });
  }

  /* ---------- videos: play only while visible ---------- */
  $$("video").forEach((v) => {
    new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()), { threshold: 0.15 }).observe(v);
  });

  /* ---------- stats ---------- */
  $$("[data-n]").forEach((b) => {
    const n = +b.dataset.n, o = { v: 0 };
    ScrollTrigger.create({
      trigger: b, start: "top 90%", once: true,
      onEnter: () => gsap.to(o, { v: n, duration: 2, ease: "power3.out", onUpdate: () => (b.textContent = Math.round(o.v)) }),
    });
  });
  gsap.from(".stat", { opacity: 0, y: 36, duration: 1.1, ease: "power3.out", stagger: 0.1, scrollTrigger: { trigger: ".stats", start: "top 88%" } });

  /* ---------- manifesto: words light up with scroll ---------- */
  let wordsST;
  function initWords() {
    wordsST?.scrollTrigger?.kill(); wordsST?.kill();
    wordsST = gsap.fromTo(".manifesto .wd", { opacity: 0.16 }, {
      opacity: 1, ease: "none", stagger: 0.12,
      scrollTrigger: { trigger: ".manifesto", start: "top 72%", end: "bottom 62%", scrub: 0.5 },
    });
  }
  initWords();

  /* ---------- features ---------- */
  items.forEach((it, i) =>
    ScrollTrigger.create({ trigger: it, start: "top 62%", end: "bottom 62%", onToggle: (s) => s.isActive && featSwitch(i) })
  );

  /* ---------- route: pinned, scrubbed ---------- */
  setRoute(0);
  const routeChars = $$(".route .split .c");
  gsap.set(routeChars, { yPercent: 115 });
  gsap.to(routeChars, { yPercent: 0, duration: 1.1, ease: "power4.out", stagger: 0.012, scrollTrigger: { trigger: ".route", start: "top 70%" } });
  ScrollTrigger.create({
    trigger: ".route__stage", start: "top top", end: "+=230%", pin: true, scrub: 0.6, anticipatePin: 1,
    onUpdate: (s) => setRoute(Math.min(1, Math.max(0, (s.progress - 0.04) / 0.9))),
  });

  /* ---------- cta + footer ---------- */
  const ctaChars = $$(".cta .split .c");
  gsap.set(ctaChars, { yPercent: 115, rotate: 4 });
  gsap.to(ctaChars, { yPercent: 0, rotate: 0, duration: 1.3, ease: "power4.out", stagger: 0.016, scrollTrigger: { trigger: ".cta", start: "top 62%" } });
  gsap.from([".cta .eyebrow", ".cta .pill"], { opacity: 0, y: 26, duration: 1, ease: "power3.out", stagger: 0.25, scrollTrigger: { trigger: ".cta", start: "top 58%" } });
  gsap.from(".foot__word", { yPercent: 35, opacity: 0, ease: "none", scrollTrigger: { trigger: ".foot", start: "top bottom", end: "top 40%", scrub: true } });

  /* ---------- cursor + magnetic ---------- */
  if (fine) {
    const cur = $(".cur"), dot = $(".cur__dot"), ring = $(".cur__ring");
    const dx = gsap.quickTo(dot, "x", { duration: 0.12, ease: "power3" }), dy = gsap.quickTo(dot, "y", { duration: 0.12, ease: "power3" });
    const rx = gsap.quickTo(ring, "x", { duration: 0.55, ease: "power3" }), ry = gsap.quickTo(ring, "y", { duration: 0.55, ease: "power3" });
    addEventListener("pointermove", (e) => { dx(e.clientX); dy(e.clientY); rx(e.clientX); ry(e.clientY); });
    document.addEventListener("pointerover", (e) => {
      const t = e.target.closest("a,button");
      cur.classList.toggle("hot", !!t && t.classList.contains("pill"));
      cur.classList.toggle("link", !!t && !t.classList.contains("pill"));
    });
    $$(".magnetic").forEach((b) => {
      const qx = gsap.quickTo(b, "x", { duration: 0.5, ease: "power3" });
      const qy = gsap.quickTo(b, "y", { duration: 0.5, ease: "power3" });
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        qx((e.clientX - (r.left + r.width / 2)) * 0.28);
        qy((e.clientY - (r.top + r.height / 2)) * 0.28);
      });
      b.addEventListener("pointerleave", () => { qx(0); qy(0); });
    });
  }
})();
