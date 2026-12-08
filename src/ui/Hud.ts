import { getLang, onLangChange, setLang, t, type StringKey } from "../i18n";
import { CAMERA_MODES, type CameraMode } from "./CameraRig";
import { icon } from "./icons";
import type { Robot } from "../robot/Robot";

export type AppMode = "sim" | "editor";

export interface HudActions {
  onMode(mode: AppMode): void;
  mode(): AppMode;
  seasonId(): string;
  onSeason(id: string): void;
  onAutopilot(): void;
  autopilotRunning(): boolean;
  onReset(): void;
  onToggleCollisions(): void;
  collisionsOn(): boolean;
  onToggleXRay(): void;
  xrayOn(): boolean;
  onToggleTrail(): void;
  trailOn(): boolean;
  onToggleRuler(): void;
  rulerOn(): boolean;
  onToggleLab(): void;
  labOn(): boolean;
  onCamera(mode: CameraMode): void;
  onToggleProgram(): void;
  onToggleMatch(): void;
  onToggleClean(): void;
  cleanOn(): boolean;
  matchOn(): boolean;
  programOn(): boolean;
  cameraMode(): CameraMode;
}

/** Top bar, telemetry strip and the keyboard hint. */
export class Hud {
  private v: Record<string, HTMLElement> = {};
  private btns: Record<string, HTMLElement | null> = {};
  private camBtns: HTMLElement[] = [];
  private status!: HTMLElement;
  private hintShown = true;
  private lastCam: CameraMode | null = null;
  private fpsFrames = 0;
  private fpsAt = performance.now();

  constructor(
    private bar: HTMLElement,
    private telemetry: HTMLElement,
    private hint: HTMLElement,
    private actions: HudActions,
  ) {
    this.render();
    onLangChange(() => this.render());
    // The hint goes away once the user starts driving; "?" brings it back.
    window.addEventListener("keydown", (e) => {
      if (/^(Key[WASD]|Arrow)/.test(e.code)) setTimeout(() => this.setHint(false), 1500);
    });
  }

  private render() {
    const camIcons = { orbit: "orbit", top: "top", follow: "follow" } as const;
    const lang = getLang();
    const curSeason = this.actions.seasonId();
    const autoOn = this.actions.autopilotRunning();
    this.bar.innerHTML = `
      <div class="brand">
        ${icon("mark", "i mark")}
        <span class="name">${t("appName")}</span>
        <span class="sep"></span>
        <span class="ctx">${t(this.actions.mode() === "editor" ? "ctx_editor" : "context")}</span>
      </div>
      <div class="group modes" role="radiogroup">
        <button class="tb${this.actions.mode() === "sim" ? " on" : ""}" data-mode="sim">${icon("field")}<span class="label">${t("mode_sim")}</span></button>
        <button class="tb${this.actions.mode() === "editor" ? " on" : ""}" data-mode="editor">${icon("build")}<span class="label">${t("mode_editor")}</span></button>
      </div>
      <div class="group seasons sim-only" role="radiogroup" data-tip="${lang === "kk" ? "Маусымды ауыстыру" : "Переключить поле сезона"}">
        <button class="tb${curSeason === "bioglow" ? " on" : ""}" data-season="bioglow">BIOGLOW</button>
        <button class="tb${curSeason === "practice" ? " on" : ""}" data-season="practice">${lang === "kk" ? "Жаттығу" : "Тренировка"}</button>
      </div>
      <button class="tb tb-hero sim-only${autoOn ? " running" : ""}" data-act="autopilot" data-tip="${lang === "kk" ? "Толық Scratch автопилотын іске қосу" : "Запустить полный Scratch-автопилот на всю трассу"}">
        ${icon(autoOn ? "stop" : "play")}<span class="label">${autoOn ? (lang === "kk" ? "Тоқтату" : "Стоп") : (lang === "kk" ? "Автопилот" : "Автопилот")}</span>
      </button>
      <div class="spacer"></div>
      <div class="group sim-only" role="radiogroup">
        ${CAMERA_MODES.map(
          (m) => `<button class="tb icon" data-cam="${m}" data-tip="${t(`cam_${m}` as StringKey)}" aria-label="${t(`cam_${m}` as StringKey)}">${icon(camIcons[m])}</button>`,
        ).join("")}
      </div>
      <button class="tb sim-only" data-act="match" data-tip="${t("mt_toggle")} (1)">${icon("flag")}<span class="label">${t("mt_title")}</span></button>
      <button class="tb sim-only" data-act="program" data-tip="${t("pg_toggle")} (2)">${icon("code")}<span class="label">${t("pg_title")}</span></button>
      <button class="tb sim-only" data-act="lab" data-tip="${t("lab_toggle")} (3)">${icon("sliders")}<span class="label">${t("lab_title")}</span></button>
      <div class="group sim-only">
        <button class="tb icon" data-act="trail" data-tip="${t("trail_toggle")}" aria-label="${t("trail_toggle")}">${icon("trail")}</button>
        <button class="tb icon" data-act="ruler" data-tip="${t("ruler_toggle")}" aria-label="${t("ruler_toggle")}">${icon("ruler")}</button>
        <button class="tb icon" data-act="collisions" data-tip="${t("collisions")} (P)" aria-label="${t("collisions")}">${icon("collisions")}</button>
        <button class="tb icon" data-act="xray" data-tip="${lang === "kk" ? "Физика векторлары (X-Ray)" : "Векторы сил и датчики (X-Ray)"}" aria-label="X-Ray">${icon("target")}</button>
        <button class="tb icon" data-act="clean" data-tip="${t("ui_clean")} (H)" aria-label="${t("ui_clean")}">${icon("eye")}</button>
      </div>
      <button class="tb sim-only" data-act="reset">${icon("reset")}<span class="label">${t("reset")}</span><kbd>R</kbd></button>
      <span class="vsep sim-only"></span>
      <div class="group" data-tip="${t("lang")}">
        <button class="tb" data-lang="ru">РУС</button>
        <button class="tb" data-lang="kk">ҚАЗ</button>
      </div>
      <button class="tb icon tip-end sim-only" data-act="help" data-tip="${t("help")}" aria-label="${t("help")}">${icon("help")}</button>
    `;

    const cell = (key: string, label: StringKey, unit?: string) =>
      `<div class="cell"><div class="k">${t(label)}</div><div class="v"><span data-v="${key}">–</span>${unit ? `<small>${unit}</small>` : ""}</div></div>`;
    this.telemetry.innerHTML = `
      ${cell("speed", "speed", t("unitSpeed"))}${cell("gyro", "gyro")}${cell("encL", "encL")}${cell("encR", "encR")}${cell("pos", "pos")}<div class="cell"><div class="k">${lang === "kk" ? "АКБ" : "АКБ"}</div><div class="v"><span data-v="batt">8.4</span><small>V</small></div></div>${cell("fps", "fps")}
      <div class="status" data-v="status"><span class="dot"></span><span data-v="statusText"></span></div>
    `;

    this.hint.innerHTML = `
      <span><kbd>W</kbd><kbd>S</kbd> ${t("h_drive")}</span>
      <span><kbd>A</kbd><kbd>D</kbd> ${t("h_turn")}</span>
      <span><kbd>Shift</kbd> ${t("h_slow")}</span>
      <span><kbd>Q</kbd><kbd>E</kbd> ${t("h_arm")}</span>
      <span><kbd>R</kbd> ${t("reset").toLowerCase()}</span>
      <span><kbd>C</kbd> ${t("h_cam")}</span>
      <span><kbd>T</kbd><kbd>M</kbd> ${t("h_tools")}</span>
      <span><kbd>P</kbd> ${t("h_collisions")}</span>
      <span><kbd>1</kbd><kbd>2</kbd><kbd>3</kbd> ${t("h_panels")}</span>
      <span><kbd>H</kbd> ${t("h_clean")}</span>
    `;

    this.v = {};
    this.telemetry.querySelectorAll<HTMLElement>("[data-v]").forEach((el) => (this.v[el.dataset.v!] = el));
    this.status = this.v.status;
    this.lastCam = null;

    this.camBtns = [...this.bar.querySelectorAll<HTMLElement>("[data-cam]")];
    this.btns = {
      collisions: this.bar.querySelector('[data-act="collisions"]'),
      xray: this.bar.querySelector('[data-act="xray"]'),
      autopilot: this.bar.querySelector('[data-act="autopilot"]'),
      program: this.bar.querySelector('[data-act="program"]'),
      match: this.bar.querySelector('[data-act="match"]'),
      lab: this.bar.querySelector('[data-act="lab"]'),
      trail: this.bar.querySelector('[data-act="trail"]'),
      ruler: this.bar.querySelector('[data-act="ruler"]'),
      clean: this.bar.querySelector('[data-act="clean"]'),
      help: this.bar.querySelector('[data-act="help"]'),
    };

    this.bar.querySelectorAll<HTMLButtonElement>("[data-cam]").forEach((b) =>
      b.addEventListener("click", () => this.actions.onCamera(b.dataset.cam as CameraMode)),
    );
    this.bar.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((b) => {
      b.classList.toggle("on", b.dataset.lang === getLang());
      b.addEventListener("click", () => setLang(b.dataset.lang as "ru" | "kk"));
    });
    this.bar.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) =>
      b.addEventListener("click", () => this.actions.onMode(b.dataset.mode as AppMode)),
    );
    this.bar.querySelectorAll<HTMLButtonElement>("[data-season]").forEach((b) =>
      b.addEventListener("click", () => this.actions.onSeason(b.dataset.season!)),
    );
    this.bar.querySelector('[data-act="reset"]')!.addEventListener("click", () => this.actions.onReset());
    this.btns.autopilot?.addEventListener("click", () => this.actions.onAutopilot());
    this.btns.help?.addEventListener("click", () => this.setHint(!this.hintShown));
    this.btns.collisions?.addEventListener("click", () => this.actions.onToggleCollisions());
    this.btns.xray?.addEventListener("click", () => this.actions.onToggleXRay());
    this.btns.trail?.addEventListener("click", () => this.actions.onToggleTrail());
    this.btns.ruler?.addEventListener("click", () => this.actions.onToggleRuler());
    this.btns.lab?.addEventListener("click", () => this.actions.onToggleLab());
    this.btns.program?.addEventListener("click", () => this.actions.onToggleProgram());
    this.btns.match?.addEventListener("click", () => this.actions.onToggleMatch());
    this.btns.clean?.addEventListener("click", () => this.actions.onToggleClean());
    // Keep keyboard driving working after clicking a toolbar button.
    this.bar.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    this.setHint(this.hintShown);
  }

  /** Redraw the bar (mode changed). */
  refresh() {
    this.render();
  }

  private setHint(show: boolean) {
    this.hintShown = show;
    this.hint.classList.toggle("hidden", !show);
    this.btns.help?.classList.toggle("on", show);
  }

  update(robot: Robot) {
    const d = robot.drive;
    const r = robot.cfg.wheelDiameter / 2;
    const v = ((d.left.speed + d.right.speed) / 2) * (Math.PI / 180) * r;
    this.v.speed.textContent = (v * 100).toFixed(1);
    this.v.gyro.textContent = `${d.heading.toFixed(1)}°`;
    this.v.encL.textContent = `${Math.round(d.left.angle)}°`;
    this.v.encR.textContent = `${Math.round(d.right.angle)}°`;
    this.v.pos.textContent = `${(d.pose.x * 1000).toFixed(0)} · ${(-d.pose.z * 1000).toFixed(0)}`;
    if (this.v.batt) this.v.batt.textContent = d.battery.voltageV.toFixed(1);

    this.fpsFrames++;
    const now = performance.now();
    if (now - this.fpsAt >= 500) {
      const fps = Math.round((this.fpsFrames * 1000) / (now - this.fpsAt));
      this.v.fps.textContent = String(fps);
      this.fpsFrames = 0;
      this.fpsAt = now;
    }

    const slipping = robot.isSlipping;
    this.status.classList.toggle("warn", slipping);
    const statusLabel = slipping ? t("slipping") : t("ok");
    if (this.v.statusText.textContent !== statusLabel) this.v.statusText.textContent = statusLabel;

    this.btns.collisions?.classList.toggle("on", this.actions.collisionsOn());
    this.btns.xray?.classList.toggle("on", this.actions.xrayOn());
    const autoOn = this.actions.autopilotRunning();
    if (this.btns.autopilot) {
      const wasRunning = this.btns.autopilot.classList.contains("running");
      if (wasRunning !== autoOn) {
        const lang = getLang();
        this.btns.autopilot.classList.toggle("running", autoOn);
        this.btns.autopilot.innerHTML = `${icon(autoOn ? "stop" : "play")}<span class="label">${autoOn ? (lang === "kk" ? "Тоқтату" : "Стоп") : (lang === "kk" ? "Автопилот" : "Автопилот")}</span>`;
      }
    }
    this.btns.trail?.classList.toggle("on", this.actions.trailOn());
    this.btns.ruler?.classList.toggle("on", this.actions.rulerOn());
    this.btns.lab?.classList.toggle("on", this.actions.labOn());
    this.btns.program?.classList.toggle("on", this.actions.programOn());
    this.btns.match?.classList.toggle("on", this.actions.matchOn());
    this.btns.clean?.classList.toggle("on", this.actions.cleanOn());
    const cam = this.actions.cameraMode();
    if (cam !== this.lastCam) {
      this.lastCam = cam;
      this.camBtns.forEach((b) => b.classList.toggle("on", b.dataset.cam === cam));
    }
  }
}
