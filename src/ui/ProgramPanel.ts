import { getLang, onLangChange, t, tf, type StringKey } from "../i18n";
import { icon } from "./icons";
import type { ProgramRunner } from "../program/ProgramRunner";
import type { RobotSensors } from "../robot/Sensors";
import type { Robot } from "../robot/Robot";
import { PORTS, type Port } from "../editor/design";

const STORAGE_KEY = "hubPrograms.v1";
const OLD_KEY = "robotProgram.v1";
const WIDTH_KEY = "programPanelWidth";
/** Program slots on the hub, like the SPIKE hub's. */
const SLOTS = 5;

const EXAMPLES: { key: StringKey; code: string }[] = [
  {
    key: "pg_ex_basic",
    code: `// Программа на хабе. Запуск — ▶ или Ctrl+Enter, стоп — Esc.
// Расстояния в мм, углы в градусах (плюс — по часовой), время в мс.

drive.settings({ speed: 300, turnRate: 150 })

await drive.straight(300)   // вперёд 30 см
await drive.turn(90)        // направо 90°
await drive.straight(150)
await drive.turn(-90)       // налево 90°
await drive.straight(-100)  // назад 10 см

print("Гироскоп:", hub.yaw(), "°  Пройдено:", drive.distance(), "мм")
`,
  },
  {
    key: "pg_ex_arm",
    code: `// Мотор навесного оборудования в порту C (см. «Хаб» сверху).
// Плюс — по часовой, если смотреть на выход мотора.

await motor.runForDegrees(C, 90, 400)    // поднять руку
await drive.straight(200)
await motor.runForDegrees(C, -90, 400)   // опустить
print("Рука:", motor.position(C), "°")

// Ещё: motor.run(C, 300) … motor.stop(C)
//       await motor.runToPosition(C, 0, 500)
//       await motor.runForTime(C, 1000, 300)
`,
  },
  {
    key: "pg_ex_square",
    code: `// Квадрат: повороты по гироскопу точнее, чем по энкодерам.
drive.settings({ speed: 250, turnRate: 120, useGyro: true })
hub.resetYaw()

for (let i = 0; i < 4; i++) {
  await drive.straight(250)
  await drive.turn(90)
  print("Сторона", i + 1, "курс", hub.yaw())
}
`,
  },
  {
    key: "pg_ex_line",
    code: `// Езда по краю чёрной линии. Датчик цвета впереди, смотрит вниз, порт E.
const sensor = colorSensor(E)

// Маршрут для временного коврика: выезжаем из базы к левой линии.
drive.settings({ useGyro: true })
await drive.turn(-90)
await drive.straight(340)
await drive.turn(90)
drive.drive(120)
await waitUntil(() => sensor.reflection() < 50)   // нашли линию
await drive.straight(30)
await drive.turn(-90)

const t0 = time()
while (time() - t0 < 2000) {
  const error = sensor.reflection() - 50   // край: между чёрным и белым
  drive.drive(100, error * 1.5)
  await wait(10)
}
drive.stop()
`,
  },
  {
    key: "pg_ex_wall",
    code: `// Ехать, пока до препятствия не останется 10 см. Датчик расстояния — порт F.
const eyes = distanceSensor(F)
drive.drive(200)
await waitUntil(() => {
  const d = eyes.distance()
  return d > 0 && d < 100
})
drive.stop()
print("Препятствие:", eyes.distance(), "мм")
`,
  },
];

/** Command reference: code, then a description per language. */
const REFERENCE: [string, string, string][] = [
  ["A … F", "порты хаба", "хаб порттары"],
  ["await motor.runForDegrees(C, deg, speed)", "повернуть мотор на deg° (скорость °/с)", "моторды deg° бұру"],
  ["await motor.runToPosition(C, pos, speed)", "в положение pos°", "pos° күйіне"],
  ["await motor.runForTime(C, ms, speed)", "крутить ms миллисекунд", "ms миллисекунд айналдыру"],
  ["motor.run(C, speed) · motor.stop(C)", "крутить / остановить и держать", "айналдыру / тоқтату"],
  ["motor.position(C) · motor.resetPosition(C)", "энкодер, °", "энкодер, °"],
  ["await drive.straight(mm)", "вперёд (минус — назад)", "алға (минус — артқа)"],
  ["await drive.turn(deg)", "поворот на месте, + по часовой", "орнында бұрылу, + сағат тілімен"],
  ["await drive.curve(r, deg)", "дуга радиусом r мм", "r мм радиусты доға"],
  ["drive.drive(speed, turnRate) · drive.stop()", "ехать без остановки / стоп", "тоқтамай жүру / тоқтау"],
  ["drive.settings({speed, turnRate, useGyro})", "мм/с, °/с, держать курс гироскопом", "мм/с, °/с, гироскоп"],
  ["drive.distance() · hub.yaw() · hub.resetYaw()", "пройдено, мм · курс, °", "жол, мм · бағыт, °"],
  ["colorSensor(E).reflection() · .color()", "яркость 0–100 · \"black\", \"white\", \"red\"…", "жарықтық 0–100 · түс"],
  ["distanceSensor(F).distance()", "мм, −1 если ничего нет", "мм, ештеңе болмаса −1"],
  ["forceSensor(D).pressed()", "нажат ли датчик силы", "күш датчигі басылған ба"],
  ["await wait(ms) · await waitUntil(() => …)", "пауза · ждать условия", "үзіліс · шартты күту"],
  ["time() · print(...)", "время с запуска, мс · вывод", "уақыт, мс · шығару"],
];

export interface HubProgramStore {
  current: number;
  slots: string[];
}

export interface BatchTestReport {
  runs: number;
  finished: number;
  avgTime: number;
  spreadMm: number;
  spreadYaw: number;
  minScore?: number;
  maxScore?: number;
  avgScore?: number;
}

export interface ProgramPanelActions {
  onRun(code: string): void;
  onStop(): void;
  onBatchTest?: (code: string, runs: number) => Promise<BatchTestReport>;
}

/** Side panel on the field: the hub (ports, program slots), the code, run/stop and output. */
export class ProgramPanel {
  readonly root = document.createElement("div");
  private code!: HTMLTextAreaElement;
  private gutter!: HTMLElement;
  private logEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private portsEl!: HTMLElement;
  private runBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;
  private batchBtn!: HTMLButtonElement;
  private store: HubProgramStore;
  private batchRunning = false;
  private lastLogLen = -1;
  private lastLog: unknown = null;
  private lastPorts = 0;
  private portsKey = "";
  visible = true;

  constructor(
    stage: HTMLElement,
    private readonly runner: ProgramRunner,
    private readonly sensors: RobotSensors,
    private readonly robot: () => Robot,
    private readonly actions: ProgramPanelActions,
  ) {
    this.root.id = "program";
    stage.appendChild(this.root);
    this.store = load();
    const w = Number(localStorage.getItem(WIDTH_KEY));
    if (w >= 280 && w <= 900) this.root.style.width = `${w}px`;
    this.render();
    onLangChange(() => this.render());
    runner.onChange = () => this.refresh();
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.root.classList.toggle("hidden", !on);
  }

  /** Export all hub slots for project save. */
  exportStore(): HubProgramStore {
    return { current: this.store.current, slots: [...this.store.slots] };
  }

  /** Restore hub slots from a project or .hub.json file. */
  importStore(next: HubProgramStore) {
    const slots = Array.from({ length: SLOTS }, (_, i) => String(next.slots?.[i] ?? ""));
    this.store = { current: Math.min(SLOTS - 1, Math.max(0, Number(next.current) || 0)), slots };
    this.save();
    this.render();
  }

  /** Load a single .js file into the active slot. */
  importCode(code: string) {
    this.store.slots[this.store.current] = code;
    this.save();
    this.render();
  }

  private get source() {
    return this.store.slots[this.store.current] ?? "";
  }

  private save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.store));
    } catch {
      /* storage blocked */
    }
  }

  private render() {
    const scroll = this.root.querySelector("textarea")?.scrollTop ?? 0;
    this.root.innerHTML = `
      <div class="prog-resize" title="${t("pg_resize")}"></div>
      <div class="prog-head">
        <span class="ed-title">${t("pg_hub")}</span>
        <div class="prog-slots" role="tablist" aria-label="${t("pg_slots")}">
          ${this.store.slots
            .map(
              (c, i) =>
                `<button class="prog-slot${i === this.store.current ? " on" : ""}${c.trim() ? " full" : ""}" data-slot="${i}" title="${t("pg_slot")} ${i + 1}${c.trim() ? ": " + escapeHtml(title(c)) : ""}">${i + 1}</button>`,
            )
            .join("")}
        </div>
        <select class="prog-ex" aria-label="${t("pg_examples")}">
          <option value="">${t("pg_examples")}…</option>
          ${EXAMPLES.map((e, i) => `<option value="${i}">${t(e.key)}</option>`).join("")}
        </select>
        <button class="panel-x" data-prog-act="import" title="${t("pg_import")}" aria-label="${t("pg_import")}">${icon("open")}</button>
        <button class="panel-x" data-prog-act="export" title="${t("pg_export")}" aria-label="${t("pg_export")}">${icon("save")}</button>
        <input type="file" data-prog-file accept=".js,.ts,.txt,.json,.hub.json" hidden>
        <button class="panel-x" data-panel-close="program" title="${t("ui_close")} (2)" aria-label="${t("ui_close")}">${icon("close")}</button>
      </div>
      <div class="prog-ports" title="${t("pg_portsTip")}"></div>
      <div class="prog-code">
        <pre class="prog-gutter" aria-hidden="true"></pre>
        <textarea spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off" aria-label="${t("pg_title")}"></textarea>
      </div>
      <div class="prog-bar">
        <button class="prog-run">${icon("play")}<span>${t("pg_run")}</span><kbd>Ctrl+Enter</kbd></button>
        <button class="prog-stop ed-btn" data-tip="${t("pg_stop")} (Esc)" aria-label="${t("pg_stop")}">${icon("stop")}</button>
        <button class="prog-batch ed-btn" data-tip="${t("pg_batchTip")}" ${this.batchRunning ? "disabled" : ""}>${icon("batch")}<span>${this.batchRunning ? t("pg_batchRunning") : t("pg_batch")}</span></button>
        <span class="prog-status"></span>
      </div>
      <div class="prog-log" aria-live="polite"></div>
      <details class="prog-ref">
        <summary>${t("pg_ref")}</summary>
        <div class="prog-ref-list">
          ${REFERENCE.map(([c, ru, kk]) => `<code>${escapeHtml(c)}</code><span>${getLang() === "kk" ? kk : ru}</span>`).join("")}
        </div>
      </details>
    `;
    this.code = this.root.querySelector("textarea")!;
    this.gutter = this.root.querySelector(".prog-gutter")!;
    this.logEl = this.root.querySelector(".prog-log")!;
    this.statusEl = this.root.querySelector(".prog-status")!;
    this.portsEl = this.root.querySelector(".prog-ports")!;
    this.runBtn = this.root.querySelector(".prog-run")!;
    this.stopBtn = this.root.querySelector(".prog-stop")!;
    this.batchBtn = this.root.querySelector(".prog-batch")!;
    this.code.value = this.source;
    this.code.scrollTop = scroll;
    this.updateGutter();

    this.code.addEventListener("input", () => {
      this.store.slots[this.store.current] = this.code.value;
      this.save();
      this.updateGutter();
      this.root.querySelector(`[data-slot="${this.store.current}"]`)?.classList.toggle("full", !!this.code.value.trim());
    });
    this.code.addEventListener("scroll", () => (this.gutter.scrollTop = this.code.scrollTop));
    this.code.addEventListener("keydown", (e) => this.onKey(e));
    this.runBtn.addEventListener("click", () => this.run());
    this.stopBtn.addEventListener("click", () => this.actions.onStop());
    this.batchBtn.addEventListener("click", () => void this.runBatch());
    const progFile = this.root.querySelector<HTMLInputElement>("[data-prog-file]")!;
    this.root.querySelector('[data-prog-act="import"]')!.addEventListener("click", () => progFile.click());
    progFile.addEventListener("change", async () => {
      const f = progFile.files?.[0];
      progFile.value = "";
      if (!f) return;
      const text = await f.text();
      if (f.name.endsWith(".json")) {
        try {
          const parsed = JSON.parse(text) as Partial<HubProgramStore>;
          if (Array.isArray(parsed.slots)) {
            this.importStore({ current: parsed.current ?? 0, slots: parsed.slots });
            return;
          }
        } catch {
          /* fall through to plain text */
        }
      }
      this.importCode(text);
    });
    this.root.querySelector('[data-prog-act="export"]')!.addEventListener("click", () => {
      const blob = new Blob([JSON.stringify(this.exportStore(), null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `programs.hub.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    this.root.querySelectorAll<HTMLElement>("[data-slot]").forEach((b) =>
      b.addEventListener("click", () => {
        this.store.current = Number(b.dataset.slot);
        this.save();
        this.render();
      }),
    );
    const ex = this.root.querySelector<HTMLSelectElement>(".prog-ex")!;
    ex.addEventListener("change", () => {
      const e = EXAMPLES[Number(ex.value)];
      ex.value = "";
      if (!e) return;
      this.code.value = e.code;
      this.code.dispatchEvent(new Event("input"));
      this.code.focus();
    });
    this.portsEl.addEventListener("click", (e) => {
      const cell = (e.target as HTMLElement).closest<HTMLElement>("[data-port]");
      if (!cell) return;
      // Insert the port letter where the cursor is.
      this.code.focus();
      this.code.setRangeText(cell.dataset.port!, this.code.selectionStart, this.code.selectionEnd, "end");
      this.code.dispatchEvent(new Event("input"));
    });
    this.root.querySelector<HTMLElement>(".prog-resize")!.addEventListener("pointerdown", (e) => this.startResize(e));
    this.root.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    this.lastLogLen = -1;
    this.lastLog = null;
    this.lastPorts = 0;
    this.portsKey = "";
    this.refresh();
  }

  /** Drag the left edge to make the panel wider or narrower. */
  private startResize(e: PointerEvent) {
    e.preventDefault();
    const handle = e.target as HTMLElement;
    handle.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = this.root.getBoundingClientRect().width;
    const move = (ev: PointerEvent) => {
      const w = Math.max(280, Math.min(900, startW + (startX - ev.clientX)));
      this.root.style.width = `${w}px`;
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      localStorage.setItem(WIDTH_KEY, String(Math.round(this.root.getBoundingClientRect().width)));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
  }

  run() {
    this.actions.onRun(this.code.value);
  }

  private async runBatch() {
    if (this.batchRunning || !this.actions.onBatchTest) return;
    this.batchRunning = true;
    this.batchBtn.disabled = true;
    this.batchBtn.querySelector("span")!.textContent = t("pg_batchRunning");
    try {
      const rep = await this.actions.onBatchTest(this.code.value, 5);
      const scorePart =
        rep.avgScore !== undefined
          ? ` · ${rep.minScore}–${rep.maxScore} (ср. ${rep.avgScore.toFixed(0)})`
          : "";
      const summary = `${rep.finished}/${rep.runs} OK · ${rep.avgTime.toFixed(2)} s · ±${Math.round(rep.spreadMm)} мм · ±${rep.spreadYaw.toFixed(1)}°${scorePart}`;
      const div = document.createElement("div");
      div.className = rep.finished === rep.runs ? "info batch-ok" : "err";
      div.innerHTML = `<span>5×</span>${escapeHtml(summary)}`;
      this.logEl.appendChild(div);
      this.logEl.scrollTop = this.logEl.scrollHeight;
    } catch (e) {
      const div = document.createElement("div");
      div.className = "err";
      div.innerHTML = `<span>5×</span>${escapeHtml((e as Error).message)}`;
      this.logEl.appendChild(div);
    } finally {
      this.batchRunning = false;
      this.batchBtn.disabled = false;
      const span = this.batchBtn.querySelector("span");
      if (span) span.textContent = t("pg_batch");
    }
  }

  private onKey(e: KeyboardEvent) {
    const ta = this.code;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      this.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      this.actions.onStop();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const s = ta.selectionStart;
      ta.setRangeText("  ", s, ta.selectionEnd, "end");
      ta.dispatchEvent(new Event("input"));
    } else if (e.key === "Enter") {
      // Keep the indentation of the current line.
      e.preventDefault();
      const s = ta.selectionStart;
      const lineStart = ta.value.lastIndexOf("\n", s - 1) + 1;
      const indent = /^[ \t]*/.exec(ta.value.slice(lineStart, s))![0];
      const extra = /[{(\[]\s*$/.test(ta.value.slice(lineStart, s)) ? "  " : "";
      ta.setRangeText("\n" + indent + extra, s, ta.selectionEnd, "end");
      ta.dispatchEvent(new Event("input"));
    } else if (e.key === "/" && (e.ctrlKey || e.metaKey)) {
      // Comment / uncomment the selected lines.
      e.preventDefault();
      const v = ta.value;
      const a = v.lastIndexOf("\n", ta.selectionStart - 1) + 1;
      let b = v.indexOf("\n", ta.selectionEnd);
      if (b < 0) b = v.length;
      const lines = v.slice(a, b).split("\n");
      const all = lines.every((l) => /^\s*\/\//.test(l) || !l.trim());
      const out = lines.map((l) => (all ? l.replace(/^(\s*)\/\/ ?/, "$1") : l.trim() ? "// " + l : l)).join("\n");
      ta.setRangeText(out, a, b, "select");
      ta.dispatchEvent(new Event("input"));
    }
  }

  private updateGutter() {
    const n = this.code.value.split("\n").length;
    let s = "";
    for (let i = 1; i <= n; i++) s += i + "\n";
    this.gutter.textContent = s;
    this.gutter.scrollTop = this.code.scrollTop;
  }

  /** Status, buttons and output. */
  refresh() {
    const st = this.runner.state;
    const label: Record<typeof st, StringKey> = {
      idle: "pg_idle",
      running: "pg_running",
      done: "pg_done",
      stopped: "pg_stopped",
      error: "pg_error",
    };
    this.statusEl.className = `prog-status ${st}`;
    this.statusEl.textContent = t(label[st]) + (st === "idle" ? "" : ` · ${this.runner.time.toFixed(2)} s`);
    this.runBtn.classList.toggle("on", st === "running");
    this.stopBtn.disabled = st !== "running";
    this.root.classList.toggle("running", st === "running");

    const log = this.runner.log;
    if (log === this.lastLog && log.length === this.lastLogLen) return;
    this.lastLog = log;
    this.lastLogLen = log.length;
    this.logEl.innerHTML = log
      .map((l) => `<div class="${l.kind}"><span>${l.t.toFixed(2)}</span>${escapeHtml(l.kind === "err" ? this.errorText(l.text) : l.text)}</div>`)
      .join("");
    this.logEl.scrollTop = this.logEl.scrollHeight;
  }

  private errorText(code: string): string {
    if (code === "loop") return t("pg_loop");
    if (code === "nohub") return t("pg_noHub");
    const sensor = /^sensor:(\w+):(\d+)$/.exec(code);
    if (sensor) return tf("pg_noSensor", { kind: t(`pg_k_${sensor[1]}` as StringKey), n: sensor[2] });
    const port = /^port:(\w*):(\w+)$/.exec(code);
    if (port) {
      if (port[2] === "bad") return tf("pg_badPort", { port: port[1] });
      return tf("pg_noDevice", { port: port[1], what: t(`pg_d_${port[2]}` as StringKey) });
    }
    const line = /^line:(\d+):(.*)$/s.exec(code);
    if (line) return `${tf("pg_line", { n: line[1] })}: ${line[2]}`;
    return code;
  }

  /** Called every frame: running time and the hub ports' live values (a few times a second). */
  frame() {
    if (!this.visible) return;
    if (this.runner.running) this.statusEl.textContent = `${t("pg_running")} · ${this.runner.time.toFixed(2)} s`;
    const now = performance.now();
    if (now - this.lastPorts < 100) return;
    this.lastPorts = now;
    const robot = this.robot();
    const ports = robot.ports;
    // Rebuild the cells only when what is plugged in changes.
    const key = PORTS.map((p) => JSON.stringify(ports[p] ?? null)).join("|") + getLang();
    if (key !== this.portsKey) {
      this.portsKey = key;
      this.portsEl.innerHTML = PORTS.map((p) => {
        const d = ports[p];
        let name = t("pg_empty");
        let full = "";
        let kind = "none";
        if (d?.type === "motor") {
          kind = "motor";
          name = "drive" in d ? t(d.drive === "left" ? "pg_wheelL" : "pg_wheelR") : t("pg_armRole");
          full = `${t(d.motor === "large" ? "pg_mLarge" : d.motor === "medium" ? "pg_mMedium" : "pg_mSmall")} · ${name}`;
        } else if (d?.type === "sensor") {
          kind = d.kind;
          name = t(`pg_s_${d.kind}` as StringKey);
          full = name;
        }
        return `<div class="prog-port ${kind}" data-port="${p}" title="${full}"><b>${p}</b><span class="n">${name}</span><span class="v" data-v="${p}"></span></div>`;
      }).join("");
    }
    for (const p of PORTS) {
      const el = this.portsEl.querySelector<HTMLElement>(`[data-v="${p}"]`);
      if (el) el.innerHTML = this.portValue(robot, p);
    }
  }

  private portValue(robot: Robot, port: Port): string {
    const d = robot.ports[port];
    if (!d) return "";
    try {
      if (d.type === "motor") {
        const m = robot.hubMotor(port);
        return m ? `${Math.round(m.angle())}°` : "";
      }
      const mount = this.sensors.atPort(port);
      if (!mount) return "";
      if (d.kind === "color") {
        const c = this.sensors.color(mount);
        return `<i class="sw" style="background:rgb(${c.rgb.join(",")})"></i>${c.reflection}`;
      }
      if (d.kind === "distance") {
        const v = this.sensors.distance(mount);
        return v < 0 ? "—" : `${v} мм`;
      }
      return this.sensors.pressed(mount) ? t("pg_pressed") : t("pg_free");
    } catch {
      return "?";
    }
  }
}

function load(): HubProgramStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const s = JSON.parse(raw) as HubProgramStore;
      if (Array.isArray(s.slots)) {
        const slots = Array.from({ length: SLOTS }, (_, i) => String(s.slots[i] ?? ""));
        return { current: Math.min(SLOTS - 1, Math.max(0, Number(s.current) || 0)), slots };
      }
    }
  } catch {
    /* fall through */
  }
  const slots = Array.from({ length: SLOTS }, () => "");
  slots[0] = localStorage.getItem(OLD_KEY) ?? EXAMPLES[0].code;
  slots[1] = EXAMPLES[1].code;
  return { current: 0, slots };
}

/** A slot's name: its first comment line. */
function title(code: string) {
  const first = code.split("\n").find((l) => l.trim());
  return (first ?? "").replace(/^\s*\/\/\s*/, "").slice(0, 48);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
