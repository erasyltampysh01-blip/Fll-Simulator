(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- language (RU in HTML, KK here) ---------- */
  const KK = {
    util_note: "Тәуелсіз оқу жобасы. FIRST® және LEGO®-мен байланысы жоқ.",
    ft_src: "Бастапқы код",
    n0: "Жоба туралы", n1: "Мүмкіндіктер", n2: "Автопилот", n3: "Код", n_faq: "Сұрақтар",
    open: "Симуляторды ашу",
    h_eye: "FIRST LEGO League · BIOGLOW",
    h1: "Мың рет жеңіліп үйренуге болатын жарыс.",
    sub: "Роботтың физикалық симуляторы. Роботты құрастырыңыз, бағдарлама жазыңыз және BIOGLOW трассасын турнирге дейін жүргізіп көріңіз.",
    more: "Көбірек білу", live: "Тірі симулятор · 60 FPS",
    s1: "BIOGLOW миссиясы", s2: "ең көп ұпай", s3: "секунд бір матчқа", s4: "роботтың детальдары",
    ab_eye: "Жоба туралы", ab_t: "Турнирге дайындайтын симулятор.",
    man: "Турнир екі жарым минут береді. Симулятор мыңдаған әрекет береді: арзанға қателесіңіз, әлсіз жерді табыңыз, ал үстелде робот сіз көргендей жүреді.",
    ft1t: "Браузерде", ft2t: "Scratch және JavaScript", ft4t: "Ашық код",
    au_eye: "Кімге арналған", au_t: "Турнирге дайындалып жүргендерге.",
    au1t: "Командалар", au1p: "Нағыз үстелге кезек күтпей, матчты қалағаныңызша жаттықтырыңыз.",
    au2t: "Жаттықтырушылар", au2p: "Робот ұпайды қайда жоғалтып жатқанын көріп, себебін экранда түсіндіріңіз.",
    au3t: "Мектептер мен үйірмелер", au3p: "Бәрі браузерде жұмыс істейді: сілтемені ашу жеткілікті.",
    f_eye: "Мүмкіндіктер", f_t: "Турнирге дейін керектің бәрі.",
    f1_k: "Физика", f1t: "Үстелдегідей",
    f1p: "Үйкеліс, доңғалақтың тайғанауы, гироскоп ауытқуы. Модельдер нағыз детальдардай итеріледі және ілінеді.",
    f2_k: "Трасса", f2t: "Бүкіл BIOGLOW трассасы",
    f2p: "15 миссия, дәлдік жетондары және 2:30 таймер. Робот ұпайды қайда және неге жоғалтқаны көрінеді.",
    f3_k: "Бағдарлама", f3t: "Блоктар немесе код",
    f3p: "Scratch блоктары немесе JavaScript. Бір бағдарлама, бір робот және 73 детальді конструктор: конструкцияны өзгертіп, бірден тексеріңіз.",
    ro_eye: "Автопилот", ro_t: "Бір батырма. Бүкіл трасса.",
    ro_p: "Дайын маршрут BIOGLOW трассасын турнир жағдайында өтеді: тайғанау, гироскоп ауытқуы, дәл емес старт.",
    m1: "уақыт", m2: "ұпай · орташа", ro_note: "маршрут сызбасы",
    k_eye: "Нағыз код", k_t: "Автопилот — қарапайым JavaScript.",
    k_p: "BIOGLOW маршрутынан үзінді: бағытты ұстап түзу жүру. Жолдар қысқартылған, қалғаны өзгертусіз.",
    p_eye: "Қалай жұмыс істейді", p_t: "Үш қадам.",
    p1t: "Роботты құрастырыңыз", p1p: "73 детальді конструктор: конструкцияны өзгертіп, бірден тексеріңіз.",
    p2t: "Бағдарлама жазыңыз", p2p: "Scratch блоктары немесе JavaScript. Іске қосыңыз да, робот қалай жүретінін қараңыз.",
    p3t: "«Автопилотты» басыңыз", p3p: "Дайын маршрут BIOGLOW-ты 80–100 секундта өтеді.",
    p_note: "Физика шамамен алынған және нағыз үстелдегі жаттығуды алмастырмайды.",
    fq_eye: "Сұрақтар", fq_t: "Жиі қойылатын сұрақтар.",
    q1: "Pulsar деген не?", a1: "FIRST LEGO League роботының браузердегі физикалық симуляторы: конструктор, бағдарлама және BIOGLOW трассасы.",
    q2: "Бірдеңе орнату керек пе?", a2: "Жоқ. Симулятор сілтеме арқылы браузерде ашылады.",
    q3: "Бағдарламаны немен жазамын?", a3: "Бағдарламаны Scratch блоктарынан жинауға немесе JavaScript-пен жазуға болады.",
    q4: "Физика қаншалықты дәл?", a4: "Модель үйкелісті, доңғалақтың тайғанауын және гироскоп ауытқуын ескереді, бірақ ол шамамен алынған. Турнирге дейін бағдарламаны нағыз үстелде міндетті түрде тексеріңіз.",
    q5: "Бұл FIRST немесе LEGO-ның ресми өнімі ме?", a5: "Жоқ. Бұл тәуелсіз оқу жобасы. LEGO® және FIRST® өз иелерінің тауар белгілері.",
    q6: "Бастапқы код қайда?", a6: "Симулятордың коды ашық: <a href='https://github.com/erasyltampysh01-blip/Fll-Simulator' target='_blank' rel='noopener'>GitHub репозиториі</a>.",
    c0: "Іске қосуға дайын", c1: "Үстел дайын. «Автопилотты» басыңыз.",
    n_demo: "Демо", d_try: "Осында байқап көру",
    d_eye: "Тірі симулятор", d_t: "Бұл сурет емес. Бұл нағыз симулятор.",
    d_p: "Дәл осы жерде іске қосыңыз: толық нұсқадағыдай робот, BIOGLOW трассасы және автопилот.",
    d_full: "Толық экранға ↗", d_run: "Симуляторды осы жерде іске қосу", d_hint: "Нағыз нұсқа жүктеледі, шамамен 10–20 секунд",
    d_t1: "«Автопилотты» басыңыз, робот трассаны өзі өтеді", d_t2: "Камераны тінтуірмен айналдырыңыз", d_t3: "Бағдарлама мен робот конструкциясын өзгертіңіз",
    ft_tag: "FIRST LEGO League роботының физикалық симуляторы: конструктор, бағдарлама және BIOGLOW трассасы.",
    ft_prod: "Өнім", ft_res: "Ресурстар",
    legal: "Тәуелсіз оқу жобасы. LEGO® және FIRST® өз иелерінің тауар белгілері.",
  };
  const els = $$("[data-i]");
  const ruHTML = els.map((el) => el.innerHTML);
  const renderLang = (l) => {
    document.documentElement.lang = l;
    els.forEach((el, i) => (el.innerHTML = l === "kk" && KK[el.dataset.i] ? KK[el.dataset.i] : ruHTML[i]));
    $$(".lang span").forEach((s) => s.classList.toggle("on", s.dataset.l === l));
    try { localStorage.setItem("lang5", l); } catch {}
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
  const doSplit = () => $$(".split").forEach((e) => walk(e, splitChars));

  let stored = "ru";
  try { stored = localStorage.getItem("lang5") === "kk" ? "kk" : "ru"; } catch {}
  if (stored === "kk") renderLang("kk");
  doSplit();
  $(".lang").addEventListener("click", () => {
    renderLang(document.documentElement.lang === "kk" ? "ru" : "kk");
    doSplit();
    if (window.ScrollTrigger) ScrollTrigger.refresh();
  });

  /* ---------- live simulator embed ---------- */
  const simBtn = $("#simPlay");
  simBtn.addEventListener("click", () => {
    const box = $("#simBox");
    box.classList.add("is-loading");
    const f = document.createElement("iframe");
    f.src = "https://pulsar-fll-sim.vercel.app";
    f.title = "Pulsar FLL Simulator";
    f.allow = "fullscreen; autoplay; clipboard-write";
    f.allowFullscreen = true;
    f.addEventListener("load", () => { $(".frame__poster", box)?.remove(); simBtn.remove(); box.classList.remove("is-loading"); });
    box.appendChild(f);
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
    setRoute(1);
    $(".intro")?.remove();
    $$(".hero__bg").forEach((v) => v.play?.().catch(() => {}));
    return;
  }

  gsap.registerPlugin(ScrollTrigger);

  /* ---------- smooth scroll ---------- */
  const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.95 });
  lenis.on("scroll", ScrollTrigger.update);
  gsap.ticker.add((t) => lenis.raf(t * 1000));
  gsap.ticker.lagSmoothing(0);
  $$('a[href^="#"]').forEach((a) => a.addEventListener("click", (e) => {
    const h = a.getAttribute("href");
    if (h.length < 2) return;
    e.preventDefault();
    lenis.scrollTo(h === "#top" ? 0 : h, { duration: 1.5, offset: h === "#top" ? 0 : -70 });
  }));
  const bar = $(".progress i");
  lenis.on("scroll", ({ scroll, limit }) => { bar.style.transform = `scaleX(${limit ? scroll / limit : 0})`; });

  /* ---------- intro + hero ---------- */
  const heroChars = $$(".hero__title .c");
  gsap.set(heroChars, { yPercent: 115 });
  gsap.set([".hero .kicker", ".hero__sub", ".hero__cta", ".hero__live"], { opacity: 0, y: 24 });
  gsap.set(".hero__bg", { scale: 1.12 });
  const tl = gsap.timeline();
  tl.to(".intro__bar i", { scaleX: 1, duration: 0.9, ease: "power2.inOut" })
    .to(".intro", { yPercent: -100, duration: 0.85, ease: "power4.inOut" }, "+=0.1")
    .to(".hero__bg", { scale: 1, duration: 2, ease: "power3.out" }, "-=0.5")
    .to(".hero .kicker", { opacity: 1, y: 0, duration: 0.8, ease: "power3.out" }, "-=1.5")
    .to(heroChars, { yPercent: 0, duration: 1.1, ease: "power4.out", stagger: 0.014 }, "-=1.3")
    .to([".hero__sub", ".hero__cta", ".hero__live"], { opacity: 1, y: 0, duration: 0.9, ease: "power3.out", stagger: 0.1 }, "-=0.9");
  tl.eventCallback("onComplete", () => { $(".intro")?.remove(); ScrollTrigger.refresh(); });

  gsap.to(".hero__bg", { yPercent: 10, ease: "none", scrollTrigger: { trigger: ".hero", start: "top top", end: "bottom top", scrub: true } });

  /* ---------- videos play only while visible ---------- */
  $$("video").forEach((v) => new IntersectionObserver(([e]) => (e.isIntersecting ? v.play().catch(() => {}) : v.pause()), { threshold: 0.15 }).observe(v));

  /* ---------- stats ---------- */
  $$("[data-n]").forEach((b) => {
    const n = +b.dataset.n, o = { v: 0 };
    ScrollTrigger.create({ trigger: b, start: "top 92%", once: true, onEnter: () => gsap.to(o, { v: n, duration: 2, ease: "power3.out", onUpdate: () => (b.textContent = Math.round(o.v)) }) });
  });

  /* ---------- reveals ---------- */
  const up = (sel, trig, o = {}) => $$(sel).length && gsap.from(sel, { opacity: 0, y: 40, duration: 0.9, ease: "power3.out", stagger: 0.1, scrollTrigger: { trigger: trig, start: "top 84%" }, ...o });
  gsap.from(".demo__top > *", { opacity: 0, y: 36, duration: 0.9, stagger: 0.1, ease: "power3.out", scrollTrigger: { trigger: ".demo", start: "top 75%" } });
  gsap.from(".frame", { y: 90, scale: 0.94, opacity: 0, duration: 1.3, ease: "power4.out", scrollTrigger: { trigger: ".frame", start: "top 90%" } });
  up(".about__l > *", ".about__grid");
  up(".about__r > *", ".about__grid");
  $$(".sec-head").forEach((h) => gsap.from(h.children, { opacity: 0, y: 30, duration: 0.8, stagger: 0.1, ease: "power3.out", scrollTrigger: { trigger: h, start: "top 86%" } }));
  up(".card", ".aud__grid", { y: 60, stagger: 0.12 });
  $$(".row").forEach((r) => {
    gsap.from($(".row__txt", r).children, { opacity: 0, y: 36, duration: 0.9, stagger: 0.09, ease: "power3.out", scrollTrigger: { trigger: r, start: "top 78%" } });
    gsap.from($(".row__media", r), { clipPath: "inset(0 0 100% 0)", duration: 1.2, ease: "power4.out", scrollTrigger: { trigger: r, start: "top 78%" } });
    gsap.fromTo($(".row__media", r).firstElementChild, { yPercent: -6, scale: 1.1 }, { yPercent: 6, scale: 1.1, ease: "none", scrollTrigger: { trigger: r, start: "top bottom", end: "bottom top", scrub: true } });
  });

  /* ---------- route: pinned, scrubbed ---------- */
  setRoute(0);
  ScrollTrigger.create({
    trigger: ".route__stage", start: "top top", end: "+=220%", pin: true, scrub: 0.6, anticipatePin: 1,
    onUpdate: (s) => setRoute(Math.min(1, Math.max(0, (s.progress - 0.04) / 0.9))),
  });

  /* ---------- code, steps, faq, cta, footer ---------- */
  gsap.from(".java .ln", { opacity: 0, x: -24, duration: 0.7, ease: "power3.out", stagger: 0.08, scrollTrigger: { trigger: ".java", start: "top 80%" } });
  up(".code__side > *", ".code__box");
  up(".steps__list li", ".steps__list", { y: 50, stagger: 0.15 });
  up(".faq__head > *", ".faq");
  up(".faq__item", ".faq__list", { y: 24, stagger: 0.07 });

  const ctaChars = $$(".cta .split .c");
  gsap.set(ctaChars, { yPercent: 115 });
  gsap.to(ctaChars, { yPercent: 0, duration: 1.2, ease: "power4.out", stagger: 0.018, scrollTrigger: { trigger: ".cta", start: "top 65%" } });
  gsap.from([".cta .kicker", ".cta .btn"], { opacity: 0, y: 24, duration: 0.9, stagger: 0.2, ease: "power3.out", scrollTrigger: { trigger: ".cta", start: "top 62%" } });
  up(".foot__grid > *", ".foot", { y: 30 });

  addEventListener("load", () => ScrollTrigger.refresh());
})();
