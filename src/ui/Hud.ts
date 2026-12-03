import { getLang, onLangChange, setLang, t, type StringKey } from "../i18n";
import { CAMERA_MODES, type CameraMode } from "./CameraRig";
import { icon } from "./icons";
import type { Robot } from "../robot/Robot";

export type AppMode = "sim" | "editor";

export interface HudActions {
  onMode(mode: AppMode): void;
  mode(): AppMode;
  onReset(): void;
  onToggleCollisions(): void;
  collisionsOn(): boolean;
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
  private status!: HTMLElement;
  private hintShown = true;
  private lastCam: CameraMode | null = null;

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
      <div class="spacer"></div>
      <div class="group sim-only" role="radiogroup">
        ${CAMERA_MODES.map(
          (m) => `<button class="tb icon" data-cam="${m}" data-tip="${t(`cam_${m}` as StringKey)}" aria-label="${t(`cam_${m}` as StringKey)}">${icon(camIcons[m])}</button>`,
        ).join("")}
      </div>
      <button class="tb sim-only" data-act="match" data-tip="${t("mt_toggle")}">${icon("flag")}<span class="label">${t("mt_title")}</span></button>
      <button class="tb sim-only" data-act="program" data-tip="${t("pg_toggle")}">${icon("code")}<span class="label">${t("pg_title")}</span></button>
      <button class="tb icon sim-only" data-act="clean" data-tip="${t("ui_clean")} (H)" aria-label="${t("ui_clean")}">${icon("eye")}</button>
      <button class="tb sim-only" data-act="reset">${icon("reset")}<span class="label">${t("reset")}</span><kbd>R</kbd></button>
      <span class="vsep sim-only"></span>
      <div class="group" data-tip="${t("lang")}">
        <button class="tb" data-lang="ru">РУС</button>
        <button class="tb" data-lang="kk">ҚАЗ</button>
      </div>
      <button class="tb icon sim-only" data-act="collisions" data-tip="${t("collisions")}" aria-label="${t("collisions")}">${icon("collisions")}</button>
      <button class="tb icon tip-end sim-only" data-act="help" data-tip="${t("help")}" aria-label="${t("help")}">${icon("help")}</button>
    `;

    const cell = (key: string, label: StringKey) =>
      `<div class="cell"><div class="k">${t(label)}</div><div class="v" data-v="${key}">–</div></div>`;
    this.telemetry.innerHTML = `
      ${cell("speed", "speed")}${cell("gyro", "gyro")}${cell("encL", "encL")}${cell("encR", "encR")}${cell("pos", "pos")}
      <div class="status" data-v="status"><span class="dot"></span><span data-v="statusText"></span></div>
    `;

    this.hint.innerHTML = `
      <span><kbd>W</kbd><kbd>S</kbd> ${t("h_drive")}</span>
      <span><kbd>A</kbd><kbd>D</kbd> ${t("h_turn")}</span>
      <span><kbd>Shift</kbd> ${t("h_slow")}</span>
      <span><kbd>Q</kbd><kbd>E</kbd> ${t("h_arm")}</span>
      <span><kbd>R</kbd> ${t("reset").toLowerCase()}</span>
      <span><kbd>C</kbd> ${t("h_cam")}</span>
      <span><kbd>P</kbd> ${t("h_collisions")}</span>
      <span><kbd>1</kbd><kbd>2</kbd> ${t("h_panels")}</span>
      <span><kbd>H</kbd> ${t("h_clean")}</span>
    `;

    this.v = {};
    this.telemetry.querySelectorAll<HTMLElement>("[data-v]").forEach((el) => (this.v[el.dataset.v!] = el));
    this.status = this.v.status;
    this.lastCam = null;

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
    this.bar.querySelector('[data-act="reset"]')!.addEventListener("click", () => this.actions.onReset());
    this.bar.querySelector('[data-act="help"]')!.addEventListener("click", () => this.setHint(!this.hintShown));
    this.bar.querySelector('[data-act="collisions"]')!.addEventListener("click", () => this.actions.onToggleCollisions());
    this.bar.querySelector('[data-act="program"]')!.addEventListener("click", () => this.actions.onToggleProgram());
    this.bar.querySelector('[data-act="match"]')!.addEventListener("click", () => this.actions.onToggleMatch());
    this.bar.querySelector('[data-act="clean"]')!.addEventListener("click", () => this.actions.onToggleClean());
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
    this.bar.querySelector('[data-act="help"]')?.classList.toggle("on", show);
  }

  update(robot: Robot) {
    const d = robot.drive;
    const r = robot.cfg.wheelDiameter / 2;
    const v = ((d.left.speed + d.right.speed) / 2) * (Math.PI / 180) * r;
    this.v.speed.innerHTML = `${(v * 100).toFixed(1)}<small>${t("unitSpeed")}</small>`;
    this.v.gyro.textContent = `${d.heading.toFixed(1)}°`;
    this.v.encL.textContent = `${Math.round(d.left.angle)}°`;
    this.v.encR.textContent = `${Math.round(d.right.angle)}°`;
    this.v.pos.textContent = `${(d.pose.x * 1000).toFixed(0)} · ${(-d.pose.z * 1000).toFixed(0)}`;

    const slipping = robot.isSlipping;
    this.status.classList.toggle("warn", slipping);
    this.v.statusText.textContent = slipping ? t("slipping") : t("ok");

    this.bar.querySelector('[data-act="collisions"]')?.classList.toggle("on", this.actions.collisionsOn());
    this.bar.querySelector('[data-act="program"]')?.classList.toggle("on", this.actions.programOn());
    this.bar.querySelector('[data-act="match"]')?.classList.toggle("on", this.actions.matchOn());
    this.bar.querySelector('[data-act="clean"]')?.classList.toggle("on", this.actions.cleanOn());
    const cam = this.actions.cameraMode();
    if (cam !== this.lastCam) {
      this.lastCam = cam;
      this.bar.querySelectorAll<HTMLElement>("[data-cam]").forEach((b) => b.classList.toggle("on", b.dataset.cam === cam));
    }
  }
}
