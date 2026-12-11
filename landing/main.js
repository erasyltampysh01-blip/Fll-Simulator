(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover:hover) and (pointer:fine)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- language (KK in HTML, RU here) ---------- */
  const KK = {
    open: "Симуляторды ашу", seecode: "Кодты көру",
    n1: "Мүмкіндіктер", n2: "Автопилот", n3: "Код",
    ro_eye: "Автопилот", ro_t: "Бір батырма. Бүкіл трасса.",
    ro_p: "Дайын маршрут BIOGLOW трассасын турнир жағдайында өтеді: тайғанау, гироскоп ауытқуы, дәл емес старт.",
    m1: "уақыт", m2: "ұпай · орташа", ro_note: "маршрут сызбасы",
    eyebrow: "FLL · BIOGLOW · Симулятор",
    h1: "Мың рет<br><mark>жеңіліп</mark> үйренуге<br>болатын жарыс.",
    sub: "FIRST LEGO League роботының физикалық симуляторы. Роботты құрастырыңыз, бағдарлама жазыңыз және BIOGLOW трассасын турнирге дейін жүргізіп көріңіз.",
    fa: "Автопилот · BIOGLOW", live: "Тірі симулятор · 60 FPS",
    man: "Турнир екі жарым минут береді. Симулятор мыңдаған әрекет береді: арзанға қателесіңіз, әлсіз жерді табыңыз, ал үстелде робот сіз көргендей жүреді.",
    b_eye: "Ішінде не бар", b_t: "Турнирге дейін керектің бәрі.",
    t1: "бүкіл трасса үстінен", t2: "трасса",
    t2p: "BIOGLOW миссиясы, дәлдік жетондары және 2:30 таймер.",
    t3: "физика", t3t: "Үстелдегідей",
    t3p: "Үйкеліс, доңғалақтың тайғанауы, гироскоп ауытқуы. Модельдер нағыз детальдардай итеріледі және ілінеді.",
    t4: "конструктор", t4p: "робот детальдары. Өз конструкцияңызды жинаңыз.",
    t5: "бағдарлама", t5t: "Блоктар немесе код",
    t6: "матч", t6p: "Бір матчқа 150 секунд, ең көп ұпай 520.",
    r_eye: "Экрандар", r_t: "Бір симулятор. Бес көрініс.",
    v1t: "Конструктор", v1p: "Роботты детальдардан құрастырып, жүктемені қалай ұстайтынын тексеріңіз.",
    v2t: "BIOGLOW алаңы", v2p: "15 миссия, дәлдік жетондары және турнирдегідей таймер.",
    v3t: "Бағдарлама", v3p: "Scratch блоктары немесе JavaScript, ал бағдарлама бір.",
    v4t: "Автопилот жақыннан", v4p: "Камера роботтың артынан ереді, әр тайғанау көрінеді.",
    v5t: "Бүкіл трасса", v5p: "Үстінен көрініс: робот ұпайды қайда және неге жоғалтқаны.",
    k_eye: "Нағыз код", k_t: "Автопилот — қарапайым JavaScript.",
    k_p: "BIOGLOW маршрутынан үзінді: бағытты ұстап түзу жүру. Жолдар қысқартылған, қалғаны өзгертусіз.",
    p_eye: "Қалай жұмыс істейді", p_t: "Үш қадам.",
    p1t: "Роботты құрастырыңыз", p1p: "73 детальді конструктор: конструкцияны өзгертіп, бірден тексеріңіз.",
    p2t: "Бағдарлама жазыңыз", p2p: "Scratch блоктары немесе JavaScript. Іске қосыңыз да, робот қалай жүретінін қараңыз.",
    p3t: "«Автопилотты» басыңыз", p3p: "Дайын маршрут BIOGLOW-ты 80–100 секундта өтеді.",
    p_note: "Физика шамамен алынған және нағыз үстелдегі жаттығуды алмастырмайды.",
    c0: "Іске қосуға дайын", c1: "Үстел дайын. «Автопилотты» басыңыз.",
    legal: "Тәуелсіз оқу жобасы. LEGO® және FIRST® өз иелерінің тауар белгілері.",
  };
  const els = $$("[data-i]");
  const ruHTML = els.map((el) => el.innerHTML);
  const renderLang = (l) => {
    document.documentElement.lang = l;
    els.forEach((el, i) => (el.innerHTML = l === "kk" && KK[el.dataset.i] ? KK[el.dataset.i] : ruHTML[i]));
    $$(".lang span").forEach((s) => s.classList.toggle("on", s.dataset.l === l));
    try { localStorage.setItem("lang4", l); } catch {}
  };

  /* ---------- text splitting ---------- */
  const walk = (node, fn) => [...node.childNodes].forEach((ch) => (ch.nodeType === 3 ? fn(ch) : ch.nodeType === 1 && walk(ch, fn)));
  const splitChars = (t) => {
    const frag = document.createDocumentFragment();
    t.textContent.split(/(\s+)/).forEach((tok) => {
      if (!tok) return;
      if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(" ")); return; }
      const w = document.createElement("span"); w.className = "w";
      [...tok].forEach((c) => { const s = document.createElement("span"); s.className = "c"; s.textContent = c; w.appendChild(s); });
      frag.appendChild(w);
    });
    t.replaceWith(frag);
  };
  const splitWords = (t) => {
    const frag = document.createDocumentFragment();
    t.textContent.split(/(\s+)/).forEach((tok) => {
      if (!tok) return;
      if (/^\s+$/.test(tok)) { frag.appendChild(document.createTextNode(" ")); return; }
      const s = document.createElement("span"); s.className = "wd"; s.textContent = tok; frag.appendChild(s);
    });
    t.replaceWith(frag);
  };
  const doSplit = () => { $$(".split").forEach((e) => walk(e, splitChars)); $$(".words").forEach((e) => walk(e, splitWords)); };

  let stored = "ru";
  try { stored = localStorage.getItem("lang4") === "kk" ? "kk" : "ru"; } catch {}
  if (stored === "kk") renderLang("kk");
  doSplit();

  $(".lang").addEventListener("click", () => {
    renderLang(document.documentElement.lang === "kk" ? "ru" : "kk");
    doSplit();
    if (window.initWords) { window.initWords(); ScrollTrigger.refresh(); }
  });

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
  const rlen = rp.getTotalLength();
  rp.style.strokeDasharray = rlen;
  const setRoute = (p) => {
    rp.style.strokeDashoffset = rlen * (1 - p);
    const pt = rp.getPointAtLength(rlen * p);
    rd.setAttribute("cx", pt.x); rd.setAttribute("cy", pt.y);
    $("#mt").textContent = Math.round(p * 80);
    $("#ms").textContent = Math.round(p * 303);
  };

  /* ---------- no-motion fallback ---------- */
  if (reduce || !window.gsap) {
    $$("[data-n]").forEach((b) => (b.textContent = b.dataset.n));
    $$(".wd").forEach((w) => (w.style.opacity = 1));
    setRoute(1);
    $$("video").forEach((v) => v.removeAttribute("autoplay"));
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  /* ---------- smooth scroll ---------- */
  const lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  $$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); lenis.scrollTo(a.getAttribute("href"), { duration: 1.6 }); }));

  const nav = $(".nav"), bar = $(".progress i");
  let lastY = 0;
  const ticker = $(".ticker__row");
  const tickTween = gsap.to(ticker, { xPercent: -50, duration: 38, ease: "none", repeat: -1 });
  lenis.on("scroll", ({ scroll, velocity, limit }) => {
    nav.classList.toggle("hide", scroll > lastY && scroll > 240);
    lastY = scroll;
    bar.style.transform = `scaleX(${limit ? scroll / limit : 0})`;
    tickTween.timeScale(1 + Math.min(Math.abs(velocity) * 0.3, 8) * (velocity < 0 ? -1 : 1));
  });

  /* ---------- intro + hero ---------- */
  const heroChars = $$(".hero__title .c");
  gsap.set(heroChars, { yPercent: 118, rotate: 6 });
  gsap.set([".hero .eyebrow", ".badge", ".hero__sub", ".hero__cta"], { opacity: 0, y: 20 });
  gsap.set(".hero__card", { clipPath: "inset(20% 14% 0% 14% round 34px)", opacity: 0.001 });
  gsap.set(".nav", { opacity: 0, y: -20 });
  const counter = $(".intro__num b"), co = { v: 0 };
  const tl = gsap.timeline();
  tl.to(co, { v: 100, duration: 1.1, ease: "power2.inOut", onUpdate: () => (counter.textContent = Math.round(co.v)) })
    .to(".intro__mark", { y: -20, duration: 0.5, ease: "power2.in" }, "+=0.1")
    .to(".intro", { yPercent: -100, duration: 0.95, ease: "power4.inOut" }, "-=0.2")
    .to(".nav", { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, "-=0.35")
    .to(".hero .eyebrow, .badge", { opacity: 1, y: 0, duration: 0.8, stagger: 0.08 }, "-=0.6")
    .to(heroChars, { yPercent: 0, rotate: 0, duration: 1.2, ease: "power4.out", stagger: { each: 0.016 } }, "-=0.7")
    .to([".hero__sub", ".hero__cta"], { opacity: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.1 }, "-=0.9")
    .to(".hero__card", { opacity: 1, clipPath: "inset(0% 0% 0% 0% round 34px)", duration: 1.6, ease: "power4.out" }, "-=1");
  tl.eventCallback("onComplete", () => { $(".intro")?.remove(); ScrollTrigger.refresh(); });

  gsap.to(".hero__card video", { yPercent: 6, scale: 1.08, ease: "none", scrollTrigger: { trigger: ".hero__card", start: "top bottom", end: "bottom top", scrub: true } });
  gsap.to(".float--a", { y: -50, ease: "none", scrollTrigger: { trigger: ".hero__card", start: "top bottom", end: "bottom top", scrub: 0.6 } });
  gsap.to(".float--b", { y: 40, ease: "none", scrollTrigger: { trigger: ".hero__card", start: "top bottom", end: "bottom top", scrub: 0.6 } });
  gsap.to(".hero__title", { yPercent: -8, ease: "none", scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } });

  /* ---------- videos play only while visible ---------- */
  $$("video").forEach((v) => new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()), { threshold: 0.15 }).observe(v));

  /* ---------- statement ---------- */
  let wordsST;
  window.initWords = function initWords() {
    wordsST?.scrollTrigger?.kill(); wordsST?.kill();
    wordsST = gsap.fromTo(".statement .wd", { opacity: 0.14 }, {
      opacity: 1, ease: "none", stagger: 0.12,
      scrollTrigger: { trigger: ".statement", start: "top 72%", end: "bottom 62%", scrub: 0.5 },
    });
  };
  window.initWords();

  /* ---------- section heads ---------- */
  $$(".sec-head").forEach((h) => {
    const chars = $$(".c", h);
    gsap.set(chars, { yPercent: 115 });
    gsap.to(chars, { yPercent: 0, duration: 1.1, ease: "power4.out", stagger: 0.012, scrollTrigger: { trigger: h, start: "top 82%" } });
    gsap.from($(".eyebrow", h), { opacity: 0, x: -20, duration: 0.8, scrollTrigger: { trigger: h, start: "top 86%" } });
  });

  /* ---------- bento ---------- */
  gsap.from(".tile", { opacity: 0, y: 70, scale: 0.96, duration: 1.1, ease: "power3.out", stagger: 0.09, scrollTrigger: { trigger: ".grid", start: "top 82%" } });
  $$("[data-n]").forEach((b) => {
    const n = +b.dataset.n, o = { v: 0 };
    ScrollTrigger.create({ trigger: b, start: "top 92%", once: true, onEnter: () => gsap.to(o, { v: n, duration: 2.2, ease: "power3.out", onUpdate: () => (b.textContent = Math.round(o.v)) }) });
  });

  /* ---------- route: pinned, scrubbed ---------- */
  setRoute(0);
  ScrollTrigger.create({
    trigger: ".route__stage", start: "top top", end: "+=220%", pin: true, scrub: 0.6, anticipatePin: 1,
    onUpdate: (s) => setRoute(Math.min(1, Math.max(0, (s.progress - 0.04) / 0.9))),
  });

  /* ---------- horizontal states ---------- */
  const track = $(".hs__track"), hbar = $(".hs__bar i"), cards = $$(".card");
  const dist = () => Math.max(0, track.scrollWidth - innerWidth + 2 * parseFloat(getComputedStyle(track).paddingLeft));
  gsap.set(cards, { opacity: 0.55, scale: 0.97 });
  gsap.to(track, {
    x: () => -dist(), ease: "none",
    scrollTrigger: {
      trigger: ".hs__pin", start: "top top", end: () => "+=" + (dist() + innerHeight * 0.3), pin: true, scrub: 0.6, invalidateOnRefresh: true, anticipatePin: 1,
      onUpdate: (s) => {
        hbar.style.transform = `scaleX(${s.progress})`;
        const mid = innerWidth * 0.55;
        cards.forEach((c) => {
          const r = c.getBoundingClientRect();
          const on = r.left < mid && r.right > mid * 0.7;
          gsap.to(c, { opacity: on ? 1 : 0.55, scale: on ? 1 : 0.97, duration: 0.5, overwrite: "auto" });
        });
      },
    },
  });

  /* ---------- code lines ---------- */
  gsap.from(".java .ln", { opacity: 0, x: -24, duration: 0.7, ease: "power3.out", stagger: 0.09, scrollTrigger: { trigger: ".java", start: "top 78%" } });
  gsap.from(".code__side > *", { opacity: 0, y: 30, duration: 0.9, stagger: 0.12, ease: "power3.out", scrollTrigger: { trigger: ".code__box", start: "top 78%" } });

  /* ---------- steps ---------- */
  gsap.from(".steps__list li", { opacity: 0, y: 40, duration: 1, ease: "power3.out", stagger: 0.15, scrollTrigger: { trigger: ".steps__list", start: "top 85%" } });

  /* ---------- cta ---------- */
  const ctaChars = $$(".cta .split .c");
  gsap.set(ctaChars, { yPercent: 118, rotate: 5 });
  gsap.fromTo(".cta__box", { scale: 0.9, borderRadius: 90 }, { scale: 1, borderRadius: 48, ease: "none", scrollTrigger: { trigger: ".cta", start: "top 95%", end: "top 30%", scrub: true } });
  gsap.to(ctaChars, { yPercent: 0, rotate: 0, duration: 1.3, ease: "power4.out", stagger: 0.02, scrollTrigger: { trigger: ".cta", start: "top 60%" } });
  gsap.from([".cta .eyebrow", ".cta .btn"], { opacity: 0, y: 24, duration: 1, stagger: 0.2, ease: "power3.out", scrollTrigger: { trigger: ".cta", start: "top 55%" } });

  /* ---------- cursor + magnetic ---------- */
  if (fine) {
    const cur = $(".cur");
    const qx = gsap.quickTo(cur, "x", { duration: 0.35, ease: "power3" }), qy = gsap.quickTo(cur, "y", { duration: 0.35, ease: "power3" });
    addEventListener("pointermove", (e) => { qx(e.clientX); qy(e.clientY); });
    document.addEventListener("pointerover", (e) => cur.classList.toggle("big", !!e.target.closest("a,button")));
    $$(".magnetic").forEach((b) => {
      const mx = gsap.quickTo(b, "x", { duration: 0.5, ease: "power3" }), my = gsap.quickTo(b, "y", { duration: 0.5, ease: "power3" });
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        mx((e.clientX - (r.left + r.width / 2)) * 0.3); my((e.clientY - (r.top + r.height / 2)) * 0.3);
      });
      b.addEventListener("pointerleave", () => { mx(0); my(0); });
    });
  }
})();
