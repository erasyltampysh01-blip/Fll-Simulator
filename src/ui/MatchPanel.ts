import { getLang, onLangChange, t } from "../i18n";
import { icon } from "./icons";
import type { Match } from "../missions/Match";
import type { ScoreSheet } from "../missions/Scorer";

export interface MatchPanelActions {
  /** Back to free practice: the field is reset. */
  onPractice(): void;
}

const name = (o: { ru: string; kk: string }) => (getLang() === "kk" ? o.kk : o.ru);

/** Left panel: match timer and controls, the missions with live scoring, and the result. */
export class MatchPanel {
  readonly root = document.createElement("div");
  private readonly overlay = document.createElement("div");
  private lastScore = 0;
  private lastNotice = 0;
  private sheet: ScoreSheet | null = null;
  visible = true;
  /** Missions whose scoring items are unfolded. */
  private readonly unfolded = new Set<string>();

  constructor(
    stage: HTMLElement,
    private readonly match: Match,
    private readonly actions: MatchPanelActions,
  ) {
    this.root.id = "match";
    this.overlay.id = "match-result";
    stage.append(this.root, this.overlay);
    match.onChange = () => this.render();
    this.root.addEventListener("click", (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-mission]")?.dataset.mission;
      if (!id) return;
      if (!this.unfolded.delete(id)) this.unfolded.add(id);
      const list = this.root.querySelector<HTMLElement>("[data-missions]");
      if (list && this.sheet) list.innerHTML = this.missionsHtml(this.sheet);
    });
    onLangChange(() => this.render());
    this.render();
  }

  setVisible(on: boolean) {
    this.visible = on;
    this.root.classList.toggle("hidden", !on);
  }

  private render() {
    const m = this.match;
    const st = m.state;
    this.sheet = m.result ?? this.safeScore();
    const sheet = this.sheet;
    this.root.className = `state-${st}${m.season.missions.length ? "" : " unscored"}`;
    this.root.classList.toggle("hidden", !this.visible);
    const tokens = Array.from({ length: m.season.precisionTokens }, (_, i) => `<i class="${i < m.tokens ? "on" : ""}"></i>`).join("");
    this.root.innerHTML = `
      <div class="mt-head">
        <span class="ed-title">${st === "practice" ? t("mt_practice") : t("mt_title")}</span>
        <span class="mt-season">${name(m.season)}</span>
        <button class="panel-x" data-panel-close="match" title="${t("ui_close")} (1)" aria-label="${t("ui_close")}">${icon("close")}</button>
      </div>
      <div class="mt-clock">
        <div class="mt-time" data-time>${clock(m.timeLeft)}</div>
        <div class="mt-score"><b data-total>${sheet?.total ?? 0}</b><span>/ ${sheet?.max ?? 0}</span></div>
      </div>
      <div class="mt-progress"><div class="mt-progress-fill" data-progress style="width:${sheet?.max ? Math.min(100, Math.round((sheet.total / sheet.max) * 100)) : 0}%"></div></div>
      <div class="mt-row">
        <span class="mt-label">${t("mt_tokens")}</span><span class="mt-tokens">${tokens}</span>
      </div>
      <div class="mt-row">
        <span class="mt-label">${t("mt_side")}</span>
        <div class="group">
          <button class="tb${m.side === "left" ? " on" : ""}" data-side="left" ${st === "running" ? "disabled" : ""}>${t("mt_left")}</button>
          <button class="tb${m.side === "right" ? " on" : ""}" data-side="right" ${st === "running" ? "disabled" : ""}>${t("mt_right")}</button>
        </div>
      </div>
      <div class="mt-actions">
        ${
          st === "running"
            ? `<button class="ed-btn" data-act="home">${t("mt_home")} <kbd>R</kbd></button>
               <button class="ed-btn danger" data-act="finish">${icon("stop")}${t("mt_finish")}</button>`
            : `<button class="mt-start" data-act="start">${icon("play")}${t("mt_start")}</button>
               ${st === "ended" ? `<button class="ed-btn" data-act="practice">${t("mt_practice")}</button>` : ""}`
        }
      </div>
      <div class="mt-note" data-note>${this.noteText()}</div>
      <div class="mt-missions" data-missions>${this.missionsHtml(sheet)}</div>
    `;
    this.root.querySelectorAll<HTMLElement>("[data-side]").forEach((b) => b.addEventListener("click", () => m.setSide(b.dataset.side as "left" | "right")));
    this.root.querySelector('[data-act="start"]')?.addEventListener("click", () => m.start());
    this.root.querySelector('[data-act="finish"]')?.addEventListener("click", () => m.finish());
    this.root.querySelector('[data-act="home"]')?.addEventListener("click", () => m.returnHome());
    this.root.querySelector('[data-act="practice"]')?.addEventListener("click", () => {
      m.practice();
      this.actions.onPractice();
    });
    this.root.querySelectorAll("button").forEach((b) => b.addEventListener("mouseup", () => b.blur()));
    this.renderResult();
  }

  private safeScore(): ScoreSheet | null {
    try {
      return this.match.score();
    } catch {
      return null;
    }
  }

  private noteText() {
    const n = this.match.notice;
    if (n && performance.now() - n.at < 4000) return `<span class="warn">${t(n.key)}</span>`;
    if (this.match.state === "running") return t("mt_rules");
    if (this.match.state === "practice") return t("mt_practiceHint");
    return "";
  }

  private missionsHtml(sheet: ScoreSheet | null) {
    if (!sheet) return "";
    const rows = sheet.missions.map((r) => {
      const items = r.items
        // Groups: show the item that counts, or the first one.
        .filter((i, k, all) => !i.item.group || i.points > 0 || (!all.some((o) => o.item.group === i.item.group && o.points > 0) && all.findIndex((o) => o.item.group === i.item.group) === k))
        .map((i) => `<li class="${i.points > 0 ? "met" : ""}"><span>${name(i.item)}</span><b>${i.points > 0 ? "+" + i.points : i.item.points}</b></li>`)
        .join("");
      const open = this.unfolded.has(r.mission.id);
      const noEqBadge = r.mission.noEquipment
        ? `<span class="mt-noeq${r.blockedByEquipment ? " hit" : ""}" title="${r.blockedByEquipment ? t("mt_noEquipHit") : t("mt_noEquip")}">🚫</span>`
        : "";
      const offBadge = r.mission.modelled === false ? `<span class="mt-off" title="${t("mt_notModelled")}">⚙</span>` : "";
      const warnRow = r.mission.modelled === false
        ? `<li class="warn-row"><span>${t("mt_notModelled")}</span><b>0</b></li>`
        : r.blockedByEquipment
        ? `<li class="warn-row"><span>${t("mt_noEquipHit")}</span><b>0</b></li>`
        : r.disqualified
          ? `<li class="warn-row"><span>${t("mt_disq")}</span><b>0</b></li>`
          : "";
      const warnCls = r.mission.modelled === false ? " off" : r.blockedByEquipment || r.disqualified ? " blocked" : "";
      return `<div class="mt-mission${r.points > 0 ? " got" : ""}${warnCls}${open ? " open" : ""}">
        <div class="mt-mhead" data-mission="${r.mission.id}"><span class="mt-id">${r.mission.id}</span><span class="mt-mname">${name(r.mission)}</span>${offBadge}${noEqBadge}<b>${r.points}<small>/${r.max}</small></b></div>
        ${open ? `<ul>${warnRow}${items}</ul>` : ""}
      </div>`;
    });
    rows.push(`<div class="mt-mission${sheet.precision.points > 0 ? " got" : ""}">
      <div class="mt-mhead"><span class="mt-id">★</span><span class="mt-mname">${t("mt_precision")} · ${sheet.precision.tokens}</span><b>${sheet.precision.points}<small>/${sheet.precision.max}</small></b></div>
    </div>`);
    return rows.join("");
  }

  private renderResult() {
    const m = this.match;
    const r = m.result;
    const show = m.state === "ended" && !!r && m.season.missions.length > 0;
    this.overlay.classList.toggle("show", show);
    if (!show || !r) {
      this.overlay.innerHTML = "";
      return;
    }
    const rows = r.missions
      .filter((x) => x.points > 0)
      .map((x) => `<li><span>${x.mission.id} · ${name(x.mission)}</span><b>${x.points}</b></li>`)
      .join("");
    this.overlay.innerHTML = `
      <div class="mr-card">
        <div class="ed-title">${t("mt_result")}</div>
        <div class="mr-total">${r.total}<span>/ ${r.max}</span></div>
        <ul class="mr-list">
          ${rows || `<li class="none">${t("mt_nothing")}</li>`}
          <li><span>★ ${t("mt_precision")} · ${r.precision.tokens}</span><b>${r.precision.points}</b></li>
        </ul>
        <div class="mr-actions">
          <button class="mt-start" data-act="again">${icon("play")}${t("mt_again")}</button>
          <button class="ed-btn" data-act="close">${t("mt_look")}</button>
        </div>
      </div>`;
    this.overlay.querySelector('[data-act="again"]')!.addEventListener("click", () => m.start());
    this.overlay.querySelector('[data-act="close"]')!.addEventListener("click", () => this.overlay.classList.remove("show"));
  }

  /** Every frame: the clock, and the live score a few times a second. */
  frame() {
    if (!this.visible) return;
    const m = this.match;
    const time = this.root.querySelector<HTMLElement>("[data-time]");
    if (time) {
      time.textContent = clock(m.timeLeft);
      time.classList.toggle("low", m.state === "running" && m.timeLeft < 30);
    }
    const now = performance.now();
    if (m.notice && m.notice.at !== this.lastNotice) {
      this.lastNotice = m.notice.at;
      const note = this.root.querySelector<HTMLElement>("[data-note]");
      if (note) note.innerHTML = this.noteText();
      setTimeout(() => {
        const n = this.root.querySelector<HTMLElement>("[data-note]");
        if (n) n.innerHTML = this.noteText();
      }, 4100);
    }
    if (m.state === "ended" || now - this.lastScore < 250) return;
    this.lastScore = now;
    const sheet = this.safeScore();
    if (!sheet) return;
    this.sheet = sheet;
    const total = this.root.querySelector<HTMLElement>("[data-total]");
    if (total) total.textContent = String(sheet.total);
    const bar = this.root.querySelector<HTMLElement>("[data-progress]");
    if (bar) bar.style.width = `${sheet.max ? Math.min(100, Math.round((sheet.total / sheet.max) * 100)) : 0}%`;
    const list = this.root.querySelector<HTMLElement>("[data-missions]");
    const html = this.missionsHtml(sheet);
    if (list && list.dataset.html !== html) {
      list.innerHTML = html;
      list.dataset.html = html;
    }
  }
}

function clock(seconds: number) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
