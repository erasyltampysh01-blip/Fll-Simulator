import { getLang, onLangChange, t } from "../i18n";
import { icon } from "./icons";
import {
  CONDITION_PRESETS,
  type ConditionPreset,
  type GraphicsQuality,
  type SimConditions,
} from "../physics/conditions";
import { SEASONS, type SeasonDef } from "../missions/season";
import type { Match, WallAlign } from "../missions/Match";
import type { Pose } from "../robot/DriveSim";

export interface LabPanelActions {
  season(): SeasonDef;
  onSeason(seasonId: string): void;
  onUploadMat(file: File): Promise<void>;
  onSaveProject(): void;
  onOpenProject(file: File): Promise<void>;
  onConditions(cond: SimConditions): void;
  onRunPhysicsCheck(): Promise<{ passed: number; total: number; failed: string[] }>;
  onToggleXRay?: () => void;
  xrayOn?: () => boolean;
}

const seasonName = (s: { ru: string; kk: string }) => (getLang() === "kk" ? s.kk : s.ru);

/**
 * Competition Lab & Field Settings panel:
 * - Season switcher & custom mat upload (.png/.jpg/.webp)
 * - Full FLL project bundle export/import (.fll.json)
 * - Physical realism conditions (battery voltage, mat grip, slip, gyro drift, launch jitter)
 * - Exact launch pose jig controls inside home (X, Y, angle + wall alignment presets)
 * - Simulation speed (0.5x..4x) & Graphics optimization mode (High / Fast)
 * - Built-in physics self-test runner
 */
export class LabPanel {
  readonly root = document.createElement("div");
  visible = false;
  private physicsStatus = "";
  private physicsBusy = false;

  constructor(
    stage: HTMLElement,
    private cond: SimConditions,
    private readonly match: Match,
    private readonly actions: LabPanelActions,
  ) {
    this.root.id = "lab";
    this.root.className = "hidden";
    stage.appendChild(this.root);
    onLangChange(() => this.render());
    this.render();
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.root.classList.toggle("hidden", !on);
    if (on) this.render();
  }

  toggle() {
    this.setVisible(!this.visible);
  }

  sync(cond: SimConditions) {
    this.cond = { ...cond };
    if (this.visible) this.render();
  }

  refresh() {
    if (this.visible) this.render();
  }

  private updateCond(patch: Partial<SimConditions>, keepPreset = false) {
    this.cond = { ...this.cond, ...patch, ...(keepPreset ? {} : { preset: "custom" as ConditionPreset }) };
    this.actions.onConditions({ ...this.cond });
    this.syncPresetButtons();
  }

  private syncPresetButtons() {
    this.root.querySelectorAll<HTMLElement>("[data-preset]").forEach((b) =>
      b.classList.toggle("on", b.dataset.preset === this.cond.preset),
    );
  }

  private render() {
    const c = this.cond;
    const pose = this.match.startPose();
    const curSeason = this.actions.season();
    const deg = Math.round(((-pose.theta * 180) / Math.PI) * 10) / 10;

    this.root.innerHTML = `
      <div class="lab-head">
        <span class="ed-title">${t("lab_title")}</span>
        <button class="panel-x" data-lab-close title="${t("ui_close")} (3)" aria-label="${t("ui_close")}">${icon("close")}</button>
      </div>
      <div class="lab-body">
        <section>
          <div class="lab-sec">${t("lab_field")}</div>
          <div class="lab-row">
            <select class="lab-select" data-season aria-label="${t("lab_season")}">
              ${SEASONS.map((s) => `<option value="${s.id}"${s.id === curSeason.id ? " selected" : ""}>${seasonName(s)}</option>`).join("")}
            </select>
            <button class="ed-btn" data-act="mat" title="${t("lab_matTip")}">${icon("open")}<span>${t("lab_mat")}</span></button>
            <input type="file" data-file="mat" accept="image/png,image/jpeg,image/webp" hidden>
          </div>
          <div class="lab-row two">
            <button class="ed-btn" data-act="saveProj">${icon("save")}<span>${t("lab_saveProj")}</span></button>
            <button class="ed-btn" data-act="openProj">${icon("open")}<span>${t("lab_openProj")}</span></button>
            <input type="file" data-file="proj" accept=".json,.fll.json,application/json" hidden>
          </div>
        </section>

        <section>
          <div class="lab-sec">${t("lab_realism")}</div>
          <div class="group lab-presets">
            <button class="tb${c.preset === "ideal" ? " on" : ""}" data-preset="ideal">${t("lab_pIdeal")}</button>
            <button class="tb${c.preset === "tournament" ? " on" : ""}" data-preset="tournament">${t("lab_pTourney")}</button>
            <button class="tb${c.preset === "stress" ? " on" : ""}" data-preset="stress">${t("lab_pStress")}</button>
          </div>
          ${this.slider("battery", t("lab_battery"), c.batteryPercent, 50, 100, 1, `${Math.round(c.batteryPercent)}%`)}
          ${this.slider("grip", t("lab_grip"), Math.round(c.matGrip * 100), 60, 110, 1, `${Math.round(c.matGrip * 100)}%`)}
          ${this.slider("slip", t("lab_slip"), c.slipPercent, 0, 4, 0.1, `${c.slipPercent.toFixed(1)}%`)}
          ${this.slider("gyro", t("lab_gyro"), c.gyroDriftDegPerSec, 0, 0.15, 0.01, `${c.gyroDriftDegPerSec.toFixed(2)}°/с`)}
          ${this.slider("jitterMm", t("lab_jitterMm"), c.launchJitterMm, 0, 6, 0.5, `±${c.launchJitterMm.toFixed(1)} мм`)}
          ${this.slider("jitterDeg", t("lab_jitterDeg"), c.launchJitterDeg, 0, 3, 0.2, `±${c.launchJitterDeg.toFixed(1)}°`)}
          ${this.slider("backlash", "Люфт редуктора", c.motorBacklashDeg, 0, 8, 0.5, `${c.motorBacklashDeg.toFixed(1)}°`)}
          ${this.slider("undulation", "Волна мата", c.matUndulationMm, 0, 1.0, 0.1, `${c.matUndulationMm.toFixed(1)} мм`)}
          ${this.slider("ambient", "Освещение арены", Math.round(c.ambientLight * 100), 0, 100, 5, `${Math.round(c.ambientLight * 100)}%`)}
          <div class="lab-inline">
            <span class="mt-label">Seed (PRNG)</span>
            <input type="number" class="lab-select" style="width:96px" data-seed value="${c.seed}">
          </div>
          <div class="lab-row two">
            <button class="tb${c.realisticSensors ? " on" : ""}" data-flag="realisticSensors">Физика датчиков</button>
            <button class="tb${c.dualLockBreakaway ? " on" : ""}" data-flag="dualLockBreakaway">Отрыв Dual Lock</button>
          </div>
          <div class="lab-row two">
            <button class="tb${c.enableAudio ? " on" : ""}" data-flag="enableAudio">Звук физики</button>
            <button class="tb${this.actions.xrayOn?.() ? " on" : ""}" data-act="xray">X-Ray силы (V)</button>
          </div>
        </section>

        <section>
          <div class="lab-sec">${t("lab_launch")}</div>
          <div class="ed-xyz lab-pose">
            <label><span>X</span><input type="number" step="5" data-pose="x" value="${Math.round(pose.x * 1000)}"></label>
            <label><span>Y</span><input type="number" step="5" data-pose="y" value="${Math.round(-pose.z * 1000)}"></label>
            <label><span>°</span><input type="number" step="5" data-pose="deg" value="${deg}"></label>
          </div>
          <div class="lab-row three">
            <button class="ed-btn" data-align="south">${t("lab_aSouth")}</button>
            <button class="ed-btn" data-align="side">${t("lab_aSide")}</button>
            <button class="ed-btn" data-align="center">${t("lab_aCenter")}</button>
          </div>
        </section>

        <section>
          <div class="lab-sec">${t("lab_perf")}</div>
          <div class="lab-inline">
            <span class="mt-label">${t("lab_speed")}</span>
            <div class="group">
              ${[0.5, 1, 2, 4].map((s) => `<button class="tb${c.simSpeed === s ? " on" : ""}" data-speed="${s}">${s}×</button>`).join("")}
            </div>
          </div>
          <div class="lab-inline">
            <span class="mt-label">${t("lab_gfx")}</span>
            <div class="group">
              <button class="tb${c.quality === "high" ? " on" : ""}" data-gfx="high">${t("lab_gfxHigh")}</button>
              <button class="tb${c.quality === "fast" ? " on" : ""}" data-gfx="fast">${t("lab_gfxFast")}</button>
            </div>
          </div>
          <div class="lab-check">
            <button class="ed-btn" data-act="physCheck" ${this.physicsBusy ? "disabled" : ""}>${this.physicsBusy ? t("lab_checking") : t("lab_physCheck")}</button>
            ${this.physicsStatus ? `<span class="lab-check-res">${this.physicsStatus}</span>` : ""}
          </div>
        </section>
      </div>
    `;

    this.root.querySelector("[data-lab-close]")!.addEventListener("click", () => this.setVisible(false));
    this.root.querySelector<HTMLSelectElement>("[data-season]")!.addEventListener("change", (e) => {
      this.actions.onSeason((e.target as HTMLSelectElement).value);
      this.render();
    });

    const matInput = this.root.querySelector<HTMLInputElement>('[data-file="mat"]')!;
    this.root.querySelector('[data-act="mat"]')!.addEventListener("click", () => matInput.click());
    matInput.addEventListener("change", () => {
      const f = matInput.files?.[0];
      matInput.value = "";
      if (f) void this.actions.onUploadMat(f);
    });

    const projInput = this.root.querySelector<HTMLInputElement>('[data-file="proj"]')!;
    this.root.querySelector('[data-act="saveProj"]')!.addEventListener("click", () => this.actions.onSaveProject());
    this.root.querySelector('[data-act="openProj"]')!.addEventListener("click", () => projInput.click());
    projInput.addEventListener("change", () => {
      const f = projInput.files?.[0];
      projInput.value = "";
      if (f) void this.actions.onOpenProject(f).then(() => this.render());
    });

    this.root.querySelectorAll<HTMLElement>("[data-preset]").forEach((b) =>
      b.addEventListener("click", () => {
        const p = b.dataset.preset as Exclude<ConditionPreset, "custom">;
        this.cond = { ...this.cond, ...CONDITION_PRESETS[p] };
        this.actions.onConditions({ ...this.cond });
        this.render();
      }),
    );

    const bindSlider = (key: string, fn: (v: number) => void, fmt: (v: number) => string) => {
      const input = this.root.querySelector<HTMLInputElement>(`[data-sl="${key}"]`);
      const out = this.root.querySelector<HTMLElement>(`[data-slv="${key}"]`);
      if (!input || !out) return;
      input.addEventListener("input", () => {
        const v = Number(input.value);
        out.textContent = fmt(v);
        fn(v);
      });
    };
    bindSlider("battery", (v) => this.updateCond({ batteryPercent: v }), (v) => `${Math.round(v)}%`);
    bindSlider("grip", (v) => this.updateCond({ matGrip: v / 100 }), (v) => `${Math.round(v)}%`);
    bindSlider("slip", (v) => this.updateCond({ slipPercent: v }), (v) => `${v.toFixed(1)}%`);
    bindSlider("gyro", (v) => this.updateCond({ gyroDriftDegPerSec: v }), (v) => `${v.toFixed(2)}°/с`);
    bindSlider("jitterMm", (v) => this.updateCond({ launchJitterMm: v }), (v) => `±${v.toFixed(1)} мм`);
    bindSlider("jitterDeg", (v) => this.updateCond({ launchJitterDeg: v }), (v) => `±${v.toFixed(1)}°`);
    bindSlider("backlash", (v) => this.updateCond({ motorBacklashDeg: v }), (v) => `${v.toFixed(1)}°`);
    bindSlider("undulation", (v) => this.updateCond({ matUndulationMm: v }), (v) => `${v.toFixed(1)} мм`);
    bindSlider("ambient", (v) => this.updateCond({ ambientLight: v / 100 }), (v) => `${Math.round(v)}%`);

    this.root.querySelector<HTMLInputElement>("[data-seed]")?.addEventListener("change", (e) => {
      const v = Math.floor(Number((e.target as HTMLInputElement).value));
      if (Number.isFinite(v) && v >= 1) this.updateCond({ seed: v }, true);
    });
    this.root.querySelectorAll<HTMLElement>("[data-flag]").forEach((b) =>
      b.addEventListener("click", () => {
        const key = b.dataset.flag as "realisticSensors" | "dualLockBreakaway" | "enableAudio";
        this.updateCond({ [key]: !this.cond[key] }, key === "enableAudio");
        this.render();
      }),
    );
    this.root.querySelector('[data-act="xray"]')?.addEventListener("click", () => {
      this.actions.onToggleXRay?.();
      this.render();
    });

    const applyPoseInputs = () => {
      const xMm = Number(this.root.querySelector<HTMLInputElement>('[data-pose="x"]')?.value ?? 0);
      const yMm = Number(this.root.querySelector<HTMLInputElement>('[data-pose="y"]')?.value ?? 0);
      const d = Number(this.root.querySelector<HTMLInputElement>('[data-pose="deg"]')?.value ?? 0);
      if (!Number.isFinite(xMm) || !Number.isFinite(yMm) || !Number.isFinite(d)) return;
      const next: Pose = {
        x: Math.max(-1.12, Math.min(1.12, xMm / 1000)),
        z: Math.max(-0.52, Math.min(0.52, -yMm / 1000)),
        theta: (-d * Math.PI) / 180,
      };
      this.match.setCustomPose(next);
    };
    this.root.querySelectorAll<HTMLInputElement>("[data-pose]").forEach((inp) => {
      inp.addEventListener("change", applyPoseInputs);
    });

    this.root.querySelectorAll<HTMLElement>("[data-align]").forEach((b) =>
      b.addEventListener("click", () => {
        this.match.alignInHome(b.dataset.align as WallAlign);
        this.render();
      }),
    );

    this.root.querySelectorAll<HTMLElement>("[data-speed]").forEach((b) =>
      b.addEventListener("click", () => {
        this.updateCond({ simSpeed: Number(b.dataset.speed) }, true);
        this.render();
      }),
    );

    this.root.querySelectorAll<HTMLElement>("[data-gfx]").forEach((b) =>
      b.addEventListener("click", () => {
        this.updateCond({ quality: b.dataset.gfx as GraphicsQuality }, true);
        this.render();
      }),
    );

    this.root.querySelector('[data-act="physCheck"]')?.addEventListener("click", async () => {
      if (this.physicsBusy) return;
      this.physicsBusy = true;
      this.physicsStatus = "";
      this.render();
      try {
        const res = await this.actions.onRunPhysicsCheck();
        this.physicsStatus =
          res.failed.length === 0
            ? `✓ ${res.passed}/${res.total} OK`
            : `⚠ ${res.passed}/${res.total} (${res.failed.length})`;
      } catch (e) {
        this.physicsStatus = `✕ ${(e as Error).message}`;
      } finally {
        this.physicsBusy = false;
        this.render();
      }
    });

    this.root.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
  }

  private slider(key: string, label: string, val: number, min: number, max: number, step: number, display: string) {
    return `<div class="lab-sl">
      <div class="lab-sl-top"><span>${label}</span><b data-slv="${key}">${display}</b></div>
      <input type="range" data-sl="${key}" min="${min}" max="${max}" step="${step}" value="${val}">
    </div>`;
  }
}
