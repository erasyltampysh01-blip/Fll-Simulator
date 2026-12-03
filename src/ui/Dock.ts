import { onLangChange, t } from "../i18n";
import { icon } from "./icons";
import type { Match } from "../missions/Match";
import type { MatchPanel } from "./MatchPanel";
import type { ProgramPanel } from "./ProgramPanel";
import type { ProgramRunner } from "../program/ProgramRunner";

const STORAGE_KEY = "ui.panels.v1";

type PanelName = "match" | "program";

/**
 * Opens and closes the side panels of the field. A closed panel leaves a small tab
 * at its edge: the match one keeps showing the clock and score, the program one
 * can run and stop without covering the field.
 */
export class Dock {
  private open: Record<PanelName, boolean> = load();
  /** What was open before "hide everything", while everything is hidden. */
  private beforeClean: Record<PanelName, boolean> | null = null;
  private readonly left = document.createElement("div");
  private readonly right = document.createElement("div");
  private lastTick = 0;
  private lastState = "";

  constructor(
    private readonly app: HTMLElement,
    stage: HTMLElement,
    private readonly match: Match,
    private readonly matchPanel: MatchPanel,
    private readonly program: ProgramPanel,
    private readonly runner: ProgramRunner,
  ) {
    this.left.className = "dock dock-left sim-only";
    this.right.className = "dock dock-right sim-only";
    stage.append(this.left, this.right);
    stage.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-panel-open],[data-panel-close],[data-dock-run]");
      if (!el) return;
      if (el.dataset.panelOpen) this.set(el.dataset.panelOpen as PanelName, true);
      else if (el.dataset.panelClose) this.set(el.dataset.panelClose as PanelName, false);
      else if (this.runner.running) this.runner.stop();
      else this.program.run();
      el.blur();
    });
    onLangChange(() => this.render());
    this.apply();
    this.render();
  }

  isOpen(name: PanelName) {
    return this.open[name];
  }

  get clean() {
    return this.beforeClean !== null;
  }

  toggle(name: PanelName) {
    this.set(name, !this.open[name]);
  }

  set(name: PanelName, on: boolean) {
    this.beforeClean = null;
    this.open[name] = on;
    this.save();
    this.apply();
  }

  /** Hide every panel to see the whole field; again to bring them back. */
  toggleClean() {
    if (this.beforeClean) {
      this.open = this.beforeClean;
      this.beforeClean = null;
    } else {
      this.beforeClean = { ...this.open };
      this.open = { match: false, program: false };
    }
    this.apply();
  }

  private apply() {
    this.matchPanel.setVisible(this.open.match);
    this.program.setVisible(this.open.program);
    this.left.classList.toggle("off", this.open.match);
    this.right.classList.toggle("off", this.open.program);
    this.app.classList.toggle("clean", this.clean);
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.open));
    } catch {
      /* storage blocked */
    }
  }

  private render() {
    this.left.innerHTML = `<button class="dock-tab" data-panel-open="match" title="${t("mt_toggle")} (1)">${icon("flag")}<span>${t("mt_title")}</span><b data-clock></b></button>`;
    this.right.innerHTML = `<button class="dock-tab dock-run" data-dock-run></button>
      <button class="dock-tab" data-panel-open="program" title="${t("pg_toggle")} (2)">${icon("code")}<span>${t("pg_title")}</span></button>`;
    this.lastTick = 0;
    this.frame();
  }

  /** A few times a second: the clock on the match tab, run/stop on the program tab. */
  frame() {
    const now = performance.now();
    if (now - this.lastTick < 200) return;
    this.lastTick = now;
    // A failed program must not fail silently behind a closed panel.
    if (this.runner.state !== this.lastState) {
      this.lastState = this.runner.state;
      if (this.lastState === "error") this.set("program", true);
    }
    const clockEl = this.left.querySelector<HTMLElement>("[data-clock]")!;
    let text = "";
    if (!this.open.match && this.match.state !== "practice") {
      const s = Math.max(0, Math.ceil(this.match.timeLeft));
      const total = this.match.result ?? this.match.score();
      text = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      if (this.match.season.missions.length) text += ` · ${total.total}`;
    }
    if (clockEl.textContent !== text) clockEl.textContent = text;
    const run = this.right.querySelector<HTMLButtonElement>("[data-dock-run]")!;
    const state = this.runner.running ? "stop" : "play";
    if (run.dataset.state !== state) {
      run.dataset.state = state;
      run.innerHTML = icon(state);
      run.title = t(state === "stop" ? "pg_stop" : "pg_run");
      run.classList.toggle("on", state === "stop");
    }
  }
}

/** Panels start closed, so the first thing seen is the field. */
function load(): Record<PanelName, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return { match: v.match === true, program: v.program === true };
  } catch {
    return { match: false, program: false };
  }
}
