import { getLang, onLangChange, t, tf, type StringKey } from "../i18n";
import { icon } from "./icons";
import type { ProgramRunner } from "../program/ProgramRunner";
import type { RobotSensors } from "../robot/Sensors";
import type { SensorKind } from "../robot/config";

const STORAGE_KEY = "robotProgram.v1";

const EXAMPLES: { key: StringKey; code: string }[] = [
  {
    key: "pg_ex_basic",
    code: `// Программа робота. Запуск — кнопка ▶ или Ctrl+Enter, стоп — Esc.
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
    code: `// Езда по краю чёрной линии (нужен датчик цвета впереди, смотрящий вниз).
// Маршрут для временного коврика: выезжаем из базы, находим левую
// вертикальную линию и едем по ней вверх.
drive.settings({ useGyro: true })
await drive.turn(-90)          // носом на север
await drive.straight(340)      // выше рамки базы
await drive.turn(90)           // на восток
drive.drive(120)
await waitUntil(() => color.reflection() < 50)   // нашли линию
await drive.straight(30)
await drive.turn(-90)          // вдоль линии

const middle = 50   // край линии: между чёрным (~5) и белым (~95)
const kp = 1.5
const t0 = time()
while (time() - t0 < 2000) {
  const error = color.reflection() - middle
  drive.drive(100, error * kp)   // скорость мм/с, поворот °/с
  await wait(10)
}
drive.stop()
`,
  },
  {
    key: "pg_ex_wall",
    code: `// Ехать, пока до препятствия не останется 10 см (нужен датчик расстояния).
drive.drive(200)
await waitUntil(() => {
  const d = distance.distance()
  return d > 0 && d < 100
})
drive.stop()
print("Препятствие:", distance.distance(), "мм")
`,
  },
];

/** Command reference: code, then a description per language. */
const REFERENCE: [string, string, string][] = [
  ["await drive.straight(mm)", "вперёд (минус — назад)", "алға (минус — артқа)"],
  ["await drive.turn(deg)", "поворот на месте, + по часовой", "орнында бұрылу, + сағат тілімен"],
  ["await drive.curve(r, deg)", "дуга радиусом r мм", "r мм радиусты доға"],
  ["drive.drive(speed, turnRate)", "ехать без остановки", "тоқтамай жүру"],
  ["drive.stop()", "остановиться", "тоқтау"],
  ["drive.settings({speed, turnRate, useGyro})", "скорость мм/с, поворот °/с, держать курс гироскопом", "жылдамдық мм/с, бұрылу °/с, гироскоп"],
  ["drive.distance() · drive.reset()", "пройдено, мм", "жүрген жол, мм"],
  ["hub.yaw() · hub.resetYaw()", "курс, °", "бағыт, °"],
  ["motorL.angle() · motorR.angle()", "энкодеры, °", "энкодерлер, °"],
  ["color.reflection() · color.color()", "яркость 0–100 · \"black\", \"white\", \"red\"…", "жарықтық 0–100 · түс"],
  ["distance.distance()", "мм, −1 если ничего нет", "мм, ештеңе болмаса −1"],
  ["force.pressed()", "нажат ли датчик силы", "күш датчигі басылған ба"],
  ["await wait(ms)", "пауза", "үзіліс"],
  ["await waitUntil(() => условие)", "ждать, пока условие не станет верным", "шарт орындалғанша күту"],
  ["time() · print(...)", "время с запуска, мс · вывод", "уақыт, мс · шығару"],
  ["color2, distance2, force2", "второй датчик того же типа", "сол типті екінші датчик"],
];

export interface ProgramPanelActions {
  onRun(code: string): void;
  onStop(): void;
}

/** Side panel on the field: the program editor, run/stop, output and live sensor values. */
export class ProgramPanel {
  readonly root = document.createElement("div");
  private code!: HTMLTextAreaElement;
  private gutter!: HTMLElement;
  private logEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private sensorsEl!: HTMLElement;
  private runBtn!: HTMLButtonElement;
  private stopBtn!: HTMLButtonElement;
  private source: string;
  private lastLogLen = -1;
  private lastLog: unknown = null;
  private lastSensors = 0;
  visible = true;

  constructor(
    stage: HTMLElement,
    private readonly runner: ProgramRunner,
    private readonly sensors: RobotSensors,
    private readonly actions: ProgramPanelActions,
  ) {
    this.root.id = "program";
    this.root.className = "panel";
    stage.appendChild(this.root);
    this.source = localStorage.getItem(STORAGE_KEY) ?? EXAMPLES[0].code;
    this.render();
    onLangChange(() => this.render());
    runner.onChange = () => this.refresh();
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.root.classList.toggle("hidden", !on);
  }

  private render() {
    const errLine = this.root.querySelector(".prog-code")?.scrollTop ?? 0;
    this.root.innerHTML = `
      <div class="prog-head">
        <span class="ed-title">${t("pg_title")}</span>
        <select class="prog-ex" aria-label="${t("pg_examples")}">
          <option value="">${t("pg_examples")}…</option>
          ${EXAMPLES.map((e, i) => `<option value="${i}">${t(e.key)}</option>`).join("")}
        </select>
      </div>
      <div class="prog-code">
        <pre class="prog-gutter" aria-hidden="true"></pre>
        <textarea spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off"></textarea>
      </div>
      <div class="prog-bar">
        <button class="prog-run">${icon("play")}<span>${t("pg_run")}</span><kbd>Ctrl+Enter</kbd></button>
        <button class="prog-stop ed-btn" data-tip="${t("pg_stop")} (Esc)">${icon("stop")}</button>
        <span class="prog-status"></span>
      </div>
      <div class="prog-sensors"></div>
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
    this.sensorsEl = this.root.querySelector(".prog-sensors")!;
    this.runBtn = this.root.querySelector(".prog-run")!;
    this.stopBtn = this.root.querySelector(".prog-stop")!;
    this.code.value = this.source;
    this.code.scrollTop = errLine;
    this.updateGutter();

    this.code.addEventListener("input", () => {
      this.source = this.code.value;
      localStorage.setItem(STORAGE_KEY, this.source);
      this.updateGutter();
    });
    this.code.addEventListener("scroll", () => (this.gutter.scrollTop = this.code.scrollTop));
    this.code.addEventListener("keydown", (e) => this.onKey(e));
    this.runBtn.addEventListener("click", () => this.run());
    this.stopBtn.addEventListener("click", () => this.actions.onStop());
    const ex = this.root.querySelector<HTMLSelectElement>(".prog-ex")!;
    ex.addEventListener("change", () => {
      const e = EXAMPLES[Number(ex.value)];
      ex.value = "";
      if (!e) return;
      this.code.value = e.code;
      this.code.dispatchEvent(new Event("input"));
      this.code.focus();
    });
    this.lastLogLen = -1;
    this.lastLog = null;
    this.lastSensors = 0;
    this.refresh();
  }

  run() {
    this.actions.onRun(this.code.value);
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
    const sensor = /^sensor:(\w+):(\d+)$/.exec(code);
    if (sensor) return tf("pg_noSensor", { kind: t(`pg_k_${sensor[1]}` as StringKey), n: sensor[2] });
    const line = /^line:(\d+):(.*)$/s.exec(code);
    if (line) return `${tf("pg_line", { n: line[1] })}: ${line[2]}`;
    return code;
  }

  /** Called every frame: running time and live sensor values (a few times a second). */
  frame() {
    if (!this.visible) return;
    if (this.runner.running) this.statusEl.textContent = `${t("pg_running")} · ${this.runner.time.toFixed(2)} s`;
    const now = performance.now();
    if (now - this.lastSensors < 120) return;
    this.lastSensors = now;
    const rows: string[] = [];
    const kinds: SensorKind[] = ["color", "distance", "force"];
    for (const kind of kinds) {
      const n = this.sensors.count(kind);
      for (let i = 0; i < n; i++) {
        const name = `${kind}${i ? i + 1 : ""}`;
        let value = "";
        try {
          if (kind === "color") {
            const c = this.sensors.color(i);
            value = `<i class="sw" style="background:rgb(${c.rgb.join(",")})"></i>${c.reflection} · ${c.color}`;
          } else if (kind === "distance") {
            const d = this.sensors.distance(i);
            value = d < 0 ? "—" : `${d} мм`;
          } else {
            value = this.sensors.pressed(i) ? t("pg_pressed") : t("pg_free");
          }
        } catch {
          value = "?";
        }
        rows.push(`<div><code>${name}</code><b>${value}</b></div>`);
      }
    }
    this.sensorsEl.innerHTML = rows.length ? rows.join("") : `<span class="none">${t("pg_noSensors")}</span>`;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
