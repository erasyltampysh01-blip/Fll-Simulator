(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- language ---------- */
  const T = {
    kk: {
      open: "Симуляторды ашу",
      eyebrow: "FLL · BIOGLOW · Симулятор",
      h1a: "Мың рет жеңіліп,",
      h1b: "<em>үйренуге</em> болатын жарыс.",
      sub: "FIRST LEGO League роботының физикалық симуляторы. Роботты құрастырыңыз, бағдарлама жазыңыз және BIOGLOW трассасын турнирге дейін жүргізіп көріңіз.",
      s1: "BIOGLOW миссиясы", s2: "ең көп ұпай", s3: "секунд бір матч", s4: "робот детальдары",
      f1t: "Үстелдегідей физика",
      f1p: "Үйкеліс, доңғалақтың тайғанауы, гироскоп ауытқуы. Модельдер нағыз LEGO детальдарындай итеріледі, ілінеді және құлайды.",
      f2t: "Конструктор",
      f2p: "Роботты LEGO детальдарынан жинаңыз. Симулятор құрылымды тексереді: салмақ, габарит және бос детальдар.",
      f3t: "Блоктар немесе код",
      f3p: "Scratch блоктары немесе JavaScript. Бір бағдарлама, бір робот, ол браузерде де, турнир жағдайында да бірдей жүреді.",
      r_eye: "Автопилот",
      r_t: "Бір батырма. Бүкіл трасса 80 секундта.",
      r_p: "Дайын маршрут BIOGLOW трассасын турнир жағдайында өтеді: тайғанау, гироскоп ауытқуы, дәл емес старт. Орташа 520-дан 303 ұпай.",
      r_note: "маршрут сызбасы",
      c1: "Үстел дайын.", c2: "<em>«Автопилотты»</em> басыңыз.",
      legal: "Тәуелсіз оқу жобасы. LEGO® және FIRST® өз иелерінің тауар белгілері."
    }
  };
  const els = $$("[data-i]");
  const ruText = els.map((el) => el.innerHTML);
  const setLang = (l) => {
    document.documentElement.lang = l === "kk" ? "kk" : "ru";
    els.forEach((el, i) => {
      el.innerHTML = l === "kk" && T.kk[el.dataset.i] ? T.kk[el.dataset.i] : ruText[i];
    });
    $$(".lang span").forEach((s) => s.classList.toggle("on", s.dataset.l === (l === "kk" ? "kk" : "ru")));
    try { localStorage.setItem("lang", l); } catch {}
  };
  $(".lang").addEventListener("click", () => setLang(document.documentElement.lang === "kk" ? "ru" : "kk"));
  try { if (localStorage.getItem("lang") === "kk") setLang("kk"); } catch {}

  /* ---------- route path (mm -> image px) ---------- */
  const P = (x, z) => [10 + ((x + 1181) / 2362) * 1784, 6 + ((z + 571.5) / 1143) * 1017];
  const pts = [
    [-680, 483], [-680, -205], [1085, -205], [760, 40], [990, 40], [990, -200],
    [550, 475], [115, 470], [-180, 425], [-495, 475], [-790, 455],
    [-690, 46], [-690, -85], [-950, -85], [-690, -445], [-950, -445],
    [-495, -468], [-255, -446], [75, -472], [100, -340], [330, -340],
  ].map(([x, z]) => P(x, z));
  const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const rp = $("#rp"), rd = $("#rd");
  rp.setAttribute("d", d);
  const len = rp.getTotalLength();
  rp.style.strokeDasharray = len;
  rp.style.strokeDashoffset = reduce ? 0 : len;

  const imgs = $$(".frame img"), items = $$(".item");
  function featSwitch(i) {
    imgs.forEach((im, k) => im.classList.toggle("on", k === i));
    items.forEach((it, k) => it.classList.toggle("on", k === i));
    $("#fc").textContent = "0" + (i + 1);
  }

  /* ---------- no-motion fallback ---------- */
  if (reduce || !window.gsap) {
    $(".intro").remove();
    $$("[data-n]").forEach((b) => (b.textContent = b.dataset.n));
    const f = rp.getPointAtLength(len);
    rd.setAttribute("cx", f.x); rd.setAttribute("cy", f.y);
    featSwitch(0);
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  /* ---------- smooth scroll ---------- */
  const lenis = new Lenis({ lerp: 0.085, wheelMultiplier: 0.9 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  $$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); lenis.scrollTo(a.getAttribute("href")); }));

  /* ---------- nav hide on scroll down ---------- */
  const nav = $(".nav");
  let lastY = 0;
  lenis.on("scroll", ({ scroll }) => {
    nav.classList.toggle("hide", scroll > lastY && scroll > 200);
    lastY = scroll;
  });

  /* ---------- intro ---------- */
  gsap.set(".ln > span", { yPercent: 110 });
  gsap.set([".eyebrow", ".hero__sub", ".hero .pill"], { opacity: 0, y: 18 });
  gsap.set(".hero__img img", { scale: 1.18 });
  gsap.set(".hero__img", { clipPath: "inset(14% 6% 0% 6% round 28px)" });
  gsap.set(".nav", { opacity: 0 });
  const tl = gsap.timeline();
  tl.to(".intro__bar i", { scaleX: 1, duration: 1.0, ease: "power2.inOut" })
    .to(".intro", { yPercent: -100, duration: 0.9, ease: "power4.inOut" })
    .to(".nav", { opacity: 1, duration: 0.6 }, "-=0.3")
    .to(".hero .ln > span", { yPercent: 0, duration: 1.2, ease: "power4.out", stagger: 0.12 }, "-=0.5")
    .to([".eyebrow", ".hero__sub", ".hero .pill"], { opacity: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.08 }, "-=0.9")
    .to(".hero__img", { clipPath: "inset(0% 0% 0% 0% round 0px)", duration: 1.6, ease: "power4.out" }, "-=1.0")
    .to(".hero__img img", { scale: 1, duration: 2.0, ease: "power3.out" }, "<");
  tl.eventCallback("onComplete", () => $(".intro")?.remove());

  /* parallax on hero image */
  gsap.to(".hero__img img", {
    yPercent: 8, ease: "none",
    scrollTrigger: { trigger: ".hero__img", start: "top bottom", end: "bottom top", scrub: true },
  });

  /* ---------- stats count-up ---------- */
  $$("[data-n]").forEach((b) => {
    const n = +b.dataset.n, o = { v: 0 };
    ScrollTrigger.create({
      trigger: b, start: "top 88%", once: true,
      onEnter: () => gsap.to(o, { v: n, duration: 1.8, ease: "power3.out", onUpdate: () => (b.textContent = Math.round(o.v)) }),
    });
  });
  gsap.from(".stat", { opacity: 0, y: 30, duration: 1, ease: "power3.out", stagger: 0.1, scrollTrigger: { trigger: ".stats", start: "top 85%" } });

  /* ---------- features ---------- */
  featSwitch(0);
  items.forEach((it, i) =>
    ScrollTrigger.create({ trigger: it, start: "top 62%", end: "bottom 62%", onToggle: (s) => s.isActive && featSwitch(i) })
  );

  /* ---------- route draw ---------- */
  const proxy = { p: 0 };
  gsap.to(proxy, {
    p: 1, ease: "none",
    scrollTrigger: { trigger: ".route__map", start: "top 75%", end: "bottom 35%", scrub: 0.6 },
    onUpdate: () => {
      rp.style.strokeDashoffset = len * (1 - proxy.p);
      const pt = rp.getPointAtLength(len * proxy.p);
      rd.setAttribute("cx", pt.x); rd.setAttribute("cy", pt.y);
    },
  });
  gsap.from(".route__head > *", { opacity: 0, y: 28, duration: 1, ease: "power3.out", stagger: 0.1, scrollTrigger: { trigger: ".route__head", start: "top 80%" } });

  /* ---------- cta ---------- */
  gsap.from(".cta .ln > span", { yPercent: 110, duration: 1.2, ease: "power4.out", stagger: 0.12, scrollTrigger: { trigger: ".cta", start: "top 65%" } });
  gsap.from(".cta .pill", { opacity: 0, y: 24, duration: 1, ease: "power3.out", scrollTrigger: { trigger: ".cta", start: "top 55%" } });

  /* ---------- magnetic buttons ---------- */
  if (matchMedia("(hover:hover)").matches)
    $$(".magnetic").forEach((b) => {
      const qx = gsap.quickTo(b, "x", { duration: 0.5, ease: "power3" });
      const qy = gsap.quickTo(b, "y", { duration: 0.5, ease: "power3" });
      b.addEventListener("pointermove", (e) => {
        const r = b.getBoundingClientRect();
        qx((e.clientX - (r.left + r.width / 2)) * 0.25);
        qy((e.clientY - (r.top + r.height / 2)) * 0.25);
      });
      b.addEventListener("pointerleave", () => { qx(0); qy(0); });
    });
})();
