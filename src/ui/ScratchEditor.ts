import { getLang, t } from "../i18n";
import {
  BLOCK_CATEGORIES,
  BLOCK_SPECS,
  cloneBlock,
  cloneProgram,
  createBlock,
  getBlockSpec,
  getCategoryColor,
  specLabel,
  type BlockCategory,
  type BlockKind,
  type BlockProgram,
  type ParamSpec,
  type ScratchBlock,
} from "../program/blocks";

export interface ScratchEditorCallbacks {
  onChange(program: BlockProgram): void;
  onRun(): void;
  onConvertToJs(): void;
}

type DragPayload =
  | { source: "palette"; kind: BlockKind }
  | { source: "workspace"; blockId: string };

const MAX_UNDO_HISTORY = 50;

/**
 * Interactive Scratch / SPIKE Prime Word Blocks IDE:
 * - Categorized color-coded palette with live cross-category search
 * - Dotted workspace with golden hat block, notched interlocking bricks & C-shaped loops
 * - Live active-block execution highlighting with auto-scroll
 * - Full Undo / Redo history (Ctrl+Z / Ctrl+Y)
 * - Block mute/skip toggle, inline pill inputs, drag-and-drop reordering & live sensor readout strip
 */
export class ScratchEditor {
  readonly root = document.createElement("div");
  private activeCat: BlockCategory = "motion";
  private searchQuery = "";
  /** Optional C-block container ID currently targeted by palette clicks ("+ сюда"). */
  private targetContainerId: string | null = null;
  private activeBlockId: string | null = null;
  private drag: DragPayload | null = null;
  private running = false;
  private program: BlockProgram;
  private undoStack: BlockProgram[] = [];
  private redoStack: BlockProgram[] = [];
  private sensorStrip: HTMLElement | null = null;

  constructor(
    initial: BlockProgram,
    private readonly cb: ScratchEditorCallbacks,
  ) {
    this.program = initial;
    this.root.className = "sc-root";
    this.root.tabIndex = -1;
    this.root.addEventListener("keydown", (e) => {
      const target = e.target as HTMLElement;
      const inInput = target.tagName === "INPUT" || target.tagName === "TEXTAREA";
      if ((e.ctrlKey || e.metaKey) && !inInput && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) this.redo();
        else this.undo();
      } else if ((e.ctrlKey || e.metaKey) && !inInput && e.key.toLowerCase() === "y") {
        e.preventDefault();
        this.redo();
      }
    });
    this.render();
  }

  setProgram(program: BlockProgram) {
    this.program = program;
    this.undoStack = [];
    this.redoStack = [];
    if (this.targetContainerId && !this.findBlock(this.program.blocks, this.targetContainerId)) {
      this.targetContainerId = null;
    }
    this.render();
  }

  getProgram(): BlockProgram {
    return this.program;
  }

  setRunning(on: boolean) {
    if (this.running === on) return;
    this.running = on;
    this.root.querySelector(".sc-hat")?.classList.toggle("running", on);
    if (!on) this.setActiveBlock(null);
  }

  /** Highlight the currently executing block without re-rendering the whole DOM. */
  setActiveBlock(blockId: string | null) {
    if (this.activeBlockId === blockId) return;
    if (this.activeBlockId) {
      this.root.querySelector(`.sc-block[data-id="${CSS.escape(this.activeBlockId)}"]`)?.classList.remove("executing");
    }
    this.activeBlockId = blockId;
    if (blockId) {
      const el = this.root.querySelector<HTMLElement>(`.sc-block[data-id="${CSS.escape(blockId)}"]`);
      if (el) {
        el.classList.add("executing");
        el.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }

  /** Update the live sensor readout badges above the Scratch workspace. */
  updateSensors(yawDeg: number, refl: number | null, distMm: number | null) {
    if (!this.sensorStrip) return;
    const yEl = this.sensorStrip.querySelector<HTMLElement>('[data-sc-s="yaw"]');
    const cEl = this.sensorStrip.querySelector<HTMLElement>('[data-sc-s="color"]');
    const dEl = this.sensorStrip.querySelector<HTMLElement>('[data-sc-s="dist"]');
    if (yEl) yEl.textContent = `${Math.round(yawDeg)}°`;
    if (cEl) cEl.textContent = refl !== null ? `${Math.round(refl)}%` : "–";
    if (dEl) dEl.textContent = distMm !== null && distMm >= 0 ? `${Math.round(distMm)} мм` : "∞";
  }

  refreshLang() {
    this.render();
  }

  private pushUndo() {
    this.undoStack.push(cloneProgram(this.program));
    if (this.undoStack.length > MAX_UNDO_HISTORY) this.undoStack.shift();
    this.redoStack.length = 0;
  }

  private undo() {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(cloneProgram(this.program));
    this.program = prev;
    this.emitChange();
    this.render();
  }

  private redo() {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(cloneProgram(this.program));
    this.program = next;
    this.emitChange();
    this.render();
  }

  private emitChange() {
    this.cb.onChange(this.program);
  }

  private render() {
    const lang = getLang();
    const workScroll = this.root.querySelector(".sc-work")?.scrollTop ?? 0;
    const palScroll = this.root.querySelector(".sc-pal-list")?.scrollTop ?? 0;
    const hadSearchFocus = document.activeElement?.classList.contains("sc-search-in") ?? false;

    this.root.innerHTML = "";

    // ---- Left Column: Search + Category pills + Palette blocks ----
    const pal = document.createElement("div");
    pal.className = "sc-pal";

    const searchWrap = document.createElement("div");
    searchWrap.className = "sc-search";
    const searchIn = document.createElement("input");
    searchIn.type = "search";
    searchIn.className = "sc-search-in";
    searchIn.placeholder = lang === "kk" ? "Блок іздеу…" : "Поиск блоков…";
    searchIn.value = this.searchQuery;
    searchIn.addEventListener("input", () => {
      this.searchQuery = searchIn.value;
      this.render();
    });
    searchWrap.appendChild(searchIn);
    pal.appendChild(searchWrap);

    const cats = document.createElement("div");
    cats.className = "sc-cats";
    for (const c of BLOCK_CATEGORIES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `sc-cat${!this.searchQuery && c.id === this.activeCat ? " on" : ""}`;
      btn.style.setProperty("--cat", c.color);
      btn.innerHTML = `<i class="sc-dot"></i><span>${lang === "kk" ? c.kk : c.ru}</span>`;
      btn.addEventListener("click", () => {
        this.searchQuery = "";
        this.activeCat = c.id;
        this.render();
      });
      cats.appendChild(btn);
    }
    pal.appendChild(cats);

    const palList = document.createElement("div");
    palList.className = "sc-pal-list";
    const q = this.searchQuery.trim().toLowerCase();
    const visibleSpecs = q
      ? BLOCK_SPECS.filter((s) => specLabel(s).toLowerCase().includes(q) || s.kind.includes(q))
      : BLOCK_SPECS.filter((s) => s.category === this.activeCat);

    for (const spec of visibleSpecs) {
      const { color, border } = getCategoryColor(spec.category);
      const item = document.createElement("div");
      item.className = `sc-pal-item${spec.isContainer ? " c-shape" : ""}${spec.kind === "mission_banner" ? " banner" : ""}`;
      item.style.setProperty("--blk", color);
      item.style.setProperty("--blk-b", border);
      item.draggable = true;
      item.title = t("sc_addTip");
      item.innerHTML = this.renderTemplatePreview(spec);
      item.addEventListener("click", () => this.appendFromPalette(spec.kind));
      item.addEventListener("dragstart", (e) => {
        this.drag = { source: "palette", kind: spec.kind };
        e.dataTransfer?.setData("text/plain", `palette:${spec.kind}`);
        if (e.dataTransfer) e.dataTransfer.effectAllowed = "copy";
        item.classList.add("dragging");
      });
      item.addEventListener("dragend", () => {
        this.drag = null;
        item.classList.remove("dragging");
        this.clearDropHighlights();
      });
      palList.appendChild(item);
    }
    if (!visibleSpecs.length) {
      const none = document.createElement("div");
      none.className = "sc-pal-empty";
      none.textContent = lang === "kk" ? "Табылмады" : "Ничего не найдено";
      palList.appendChild(none);
    }
    pal.appendChild(palList);
    this.root.appendChild(pal);

    // ---- Right Column: Live Sensor Ribbon + Scratch Workspace + Footer ----
    const workWrap = document.createElement("div");
    workWrap.className = "sc-work-wrap";

    // Live sensor telemetry bar right above the blocks
    const sensorsBar = document.createElement("div");
    sensorsBar.className = "sc-sensors";
    sensorsBar.innerHTML = `
      <span class="sc-s-pill"><i class="sc-s-dot gyro"></i><span>${lang === "kk" ? "Гиро" : "Гиро"}</span><b data-sc-s="yaw">0°</b></span>
      <span class="sc-s-pill"><i class="sc-s-dot color"></i><span>E</span><b data-sc-s="color">–</b></span>
      <span class="sc-s-pill"><i class="sc-s-dot dist"></i><span>F</span><b data-sc-s="dist">∞</b></span>
    `;
    this.sensorStrip = sensorsBar;
    workWrap.appendChild(sensorsBar);

    const work = document.createElement("div");
    work.className = "sc-work";

    // Hat block ("When program starts")
    const hat = document.createElement("div");
    hat.className = `sc-hat${this.running ? " running" : ""}`;
    hat.innerHTML = `<span class="sc-hat-flag">▶</span><span>${t("sc_whenStart")}</span>`;
    hat.title = t("pg_run");
    hat.addEventListener("click", () => this.cb.onRun());
    work.appendChild(hat);

    // Root stack of blocks
    const stack = this.buildStack(this.program.blocks, null);
    work.appendChild(stack);

    // Empty hint if no blocks yet
    if (this.program.blocks.length === 0) {
      const empty = document.createElement("div");
      empty.className = "sc-empty";
      empty.textContent = t("sc_emptyHint");
      work.appendChild(empty);
    }

    workWrap.appendChild(work);

    // Bottom mini-footer bar (block count, Undo/Redo, Convert to JS, Clear)
    const foot = document.createElement("div");
    foot.className = "sc-foot";
    const totalCount = this.countBlocks(this.program.blocks);
    const countSpan = document.createElement("span");
    countSpan.className = "sc-count";
    countSpan.textContent = `${t("sc_blocksCount")}: ${totalCount}`;
    foot.appendChild(countSpan);

    const undoBtn = document.createElement("button");
    undoBtn.type = "button";
    undoBtn.className = "sc-foot-btn icon-only";
    undoBtn.textContent = "↶";
    undoBtn.title = "Undo (Ctrl+Z)";
    undoBtn.disabled = this.undoStack.length === 0;
    undoBtn.addEventListener("click", () => this.undo());
    foot.appendChild(undoBtn);

    const redoBtn = document.createElement("button");
    redoBtn.type = "button";
    redoBtn.className = "sc-foot-btn icon-only";
    redoBtn.textContent = "↷";
    redoBtn.title = "Redo (Ctrl+Y)";
    redoBtn.disabled = this.redoStack.length === 0;
    redoBtn.addEventListener("click", () => this.redo());
    foot.appendChild(redoBtn);

    if (this.targetContainerId) {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "sc-target-pill";
      badge.textContent = t("sc_addingInside");
      badge.title = t("sc_cancelInside");
      badge.addEventListener("click", () => {
        this.targetContainerId = null;
        this.render();
      });
      foot.appendChild(badge);
    }

    const spacer = document.createElement("span");
    spacer.style.flex = "1";
    foot.appendChild(spacer);

    const toJsBtn = document.createElement("button");
    toJsBtn.type = "button";
    toJsBtn.className = "sc-foot-btn";
    toJsBtn.textContent = t("sc_toJs");
    toJsBtn.title = t("sc_toJsTip");
    toJsBtn.addEventListener("click", () => this.cb.onConvertToJs());
    foot.appendChild(toJsBtn);

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "sc-foot-btn danger";
    clearBtn.textContent = t("sc_clear");
    clearBtn.addEventListener("click", () => {
      if (!this.program.blocks.length) return;
      this.pushUndo();
      this.program.blocks = [];
      this.targetContainerId = null;
      this.emitChange();
      this.render();
    });
    foot.appendChild(clearBtn);

    workWrap.appendChild(foot);
    this.root.appendChild(workWrap);

    work.scrollTop = workScroll;
    palList.scrollTop = palScroll;
    if (hadSearchFocus) {
      searchIn.focus();
      searchIn.setSelectionRange(searchIn.value.length, searchIn.value.length);
    }
    if (this.activeBlockId) {
      this.root.querySelector(`.sc-block[data-id="${CSS.escape(this.activeBlockId)}"]`)?.classList.add("executing");
    }
  }

  /** Build a vertical stack of blocks (either root or inside a C-block container). */
  private buildStack(list: ScratchBlock[], parentId: string | null): HTMLElement {
    const stack = document.createElement("div");
    stack.className = parentId ? "sc-stack nested" : "sc-stack";

    stack.appendChild(this.makeDropZone(parentId, 0, list.length === 0 && parentId !== null));
    for (let i = 0; i < list.length; i++) {
      stack.appendChild(this.buildBlockEl(list[i], list, i));
      stack.appendChild(this.makeDropZone(parentId, i + 1, false));
    }
    return stack;
  }

  private buildBlockEl(block: ScratchBlock, siblingList: ScratchBlock[], index: number): HTMLElement {
    const spec = getBlockSpec(block.kind);
    const { color, border } = getCategoryColor(spec.category);

    const wrap = document.createElement("div");
    wrap.className = `sc-block${spec.isContainer ? " is-c" : ""}${block.kind === "mission_banner" ? " is-banner" : ""}${block.disabled ? " is-muted" : ""}${this.targetContainerId === block.id ? " target-on" : ""}${this.activeBlockId === block.id ? " executing" : ""}`;
    wrap.style.setProperty("--blk", color);
    wrap.style.setProperty("--blk-b", border);
    wrap.dataset.id = block.id;

    // Header row (draggable grip + template text + inline pill inputs + action icons)
    const head = document.createElement("div");
    head.className = "sc-bhead";
    head.draggable = true;

    head.addEventListener("dragstart", (e) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "BUTTON") {
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      this.drag = { source: "workspace", blockId: block.id };
      e.dataTransfer?.setData("text/plain", `block:${block.id}`);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      wrap.classList.add("dragging");
    });
    head.addEventListener("dragend", () => {
      this.drag = null;
      wrap.classList.remove("dragging");
      this.clearDropHighlights();
    });

    const content = document.createElement("div");
    content.className = "sc-bcontent";
    this.populateBlockControls(content, block, spec);
    head.appendChild(content);

    // Quick hover action buttons: target-inside (for C-blocks), mute, ↑, ↓, duplicate, delete
    const acts = document.createElement("div");
    acts.className = "sc-bacts";

    if (spec.isContainer) {
      const targetBtn = this.makeActBtn(
        "+",
        t("sc_addInsideTip"),
        () => {
          this.targetContainerId = this.targetContainerId === block.id ? null : block.id;
          this.render();
        },
        this.targetContainerId === block.id ? "on" : "",
      );
      acts.appendChild(targetBtn);
    }

    acts.appendChild(
      this.makeActBtn(
        block.disabled ? "▶" : "⏸",
        block.disabled ? "Включить блок" : "Пропустить блок (отладка)",
        () => {
          this.pushUndo();
          block.disabled = !block.disabled;
          this.emitChange();
          this.render();
        },
        block.disabled ? "on" : "",
      ),
    );

    if (index > 0) {
      acts.appendChild(
        this.makeActBtn("↑", t("sc_moveUp"), () => {
          this.pushUndo();
          const [moved] = siblingList.splice(index, 1);
          siblingList.splice(index - 1, 0, moved);
          this.emitChange();
          this.render();
        }),
      );
    }
    if (index < siblingList.length - 1) {
      acts.appendChild(
        this.makeActBtn("↓", t("sc_moveDown"), () => {
          this.pushUndo();
          const [moved] = siblingList.splice(index, 1);
          siblingList.splice(index + 1, 0, moved);
          this.emitChange();
          this.render();
        }),
      );
    }
    acts.appendChild(
      this.makeActBtn("⧉", t("ed_duplicate"), () => {
        this.pushUndo();
        siblingList.splice(index + 1, 0, cloneBlock(block));
        this.emitChange();
        this.render();
      }),
    );
    acts.appendChild(
      this.makeActBtn(
        "×",
        t("ed_delete"),
        () => {
          this.pushUndo();
          siblingList.splice(index, 1);
          if (this.targetContainerId === block.id) this.targetContainerId = null;
          this.emitChange();
          this.render();
        },
        "del",
      ),
    );

    head.appendChild(acts);
    wrap.appendChild(head);

    // If C-shaped container block: render nested body slot + bottom closing jaw
    if (spec.isContainer) {
      block.children ??= [];
      const body = document.createElement("div");
      body.className = "sc-cbody";
      body.appendChild(this.buildStack(block.children, block.id));
      wrap.appendChild(body);

      const jaw = document.createElement("div");
      jaw.className = "sc-cjaw";
      wrap.appendChild(jaw);
    }

    return wrap;
  }

  private makeActBtn(label: string, tip: string, onClick: () => void, extraClass = ""): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `sc-act${extraClass ? " " + extraClass : ""}`;
    btn.textContent = label;
    btn.title = tip;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  /** Render plain-text + static pill preview for the left palette list. */
  private renderTemplatePreview(spec: ReturnType<typeof getBlockSpec>): string {
    const lang = getLang();
    const tpl = specLabel(spec);
    const byName = new Map<string, ParamSpec>(spec.params.map((p) => [p.name, p]));
    return tpl.replace(/\{(\w+)\}/g, (_, name: string) => {
      const p = byName.get(name);
      if (!p) return "";
      if (p.type === "select") {
        const opt = p.options.find((o) => o.value === p.default) ?? p.options[0];
        const lbl = lang === "kk" ? opt.kk : opt.ru;
        return `<span class="sc-pill sel">${escapeHtml(lbl)} ▾</span>`;
      }
      return `<span class="sc-pill">${escapeHtml(String(p.default))}</span>`;
    });
  }

  /** Render live editable inline pill inputs & dropdowns inside a workspace block. */
  private populateBlockControls(el: HTMLElement, block: ScratchBlock, spec: ReturnType<typeof getBlockSpec>) {
    const lang = getLang();
    const tpl = specLabel(spec);
    const byName = new Map<string, ParamSpec>(spec.params.map((p) => [p.name, p]));
    const parts = tpl.split(/(\{\w+\})/g);

    for (const part of parts) {
      if (!part) continue;
      const m = /^\{(\w+)\}$/.exec(part);
      if (!m) {
        const span = document.createElement("span");
        span.className = "sc-lbl";
        span.textContent = part;
        el.appendChild(span);
        continue;
      }
      const pSpec = byName.get(m[1]);
      if (!pSpec) continue;

      if (pSpec.type === "select") {
        const sel = document.createElement("select");
        sel.className = "sc-in sc-sel";
        for (const o of pSpec.options) {
          const opt = document.createElement("option");
          opt.value = o.value;
          opt.textContent = lang === "kk" ? o.kk : o.ru;
          if (String(block.params[pSpec.name] ?? pSpec.default) === o.value) opt.selected = true;
          sel.appendChild(opt);
        }
        sel.addEventListener("change", () => {
          this.pushUndo();
          block.params[pSpec.name] = sel.value;
          this.emitChange();
        });
        sel.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.appendChild(sel);
      } else if (pSpec.type === "number") {
        const inp = document.createElement("input");
        inp.type = "number";
        inp.className = "sc-in sc-num";
        inp.value = String(block.params[pSpec.name] ?? pSpec.default);
        if (pSpec.min !== undefined) inp.min = String(pSpec.min);
        if (pSpec.max !== undefined) inp.max = String(pSpec.max);
        if (pSpec.step !== undefined) inp.step = String(pSpec.step);
        if (pSpec.width) inp.style.width = `${pSpec.width}px`;
        inp.addEventListener("focus", () => this.pushUndo());
        inp.addEventListener("input", () => {
          const v = Number(inp.value);
          if (Number.isFinite(v)) {
            block.params[pSpec.name] = v;
            this.emitChange();
          }
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            this.cb.onRun();
          }
        });
        inp.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.appendChild(inp);
      } else {
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "sc-in sc-txt";
        inp.value = String(block.params[pSpec.name] ?? pSpec.default);
        if (pSpec.width) inp.style.width = `${pSpec.width}px`;
        inp.addEventListener("focus", () => this.pushUndo());
        inp.addEventListener("input", () => {
          block.params[pSpec.name] = inp.value;
          this.emitChange();
        });
        inp.addEventListener("keydown", (e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            this.cb.onRun();
          }
        });
        inp.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.appendChild(inp);
      }
    }
  }

  private makeDropZone(parentId: string | null, index: number, isEmptySlot: boolean): HTMLElement {
    const dz = document.createElement("div");
    dz.className = isEmptySlot ? "sc-drop empty-slot" : "sc-drop";
    if (isEmptySlot) dz.textContent = t("sc_dropHere");

    dz.addEventListener("dragover", (e) => {
      if (!this.drag) return;
      e.preventDefault();
      e.stopPropagation();
      dz.classList.add("over");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dz.classList.remove("over");
      if (!this.drag) return;
      const payload = this.drag;
      this.drag = null;

      if (payload.source === "palette") {
        this.pushUndo();
        const fresh = createBlock(payload.kind);
        const target = this.resolveList(parentId);
        target.splice(Math.min(index, target.length), 0, fresh);
        if (getBlockSpec(fresh.kind).isContainer) this.targetContainerId = fresh.id;
        this.emitChange();
        this.render();
      } else {
        this.moveExistingBlock(payload.blockId, parentId, index);
      }
    });
    return dz;
  }

  private clearDropHighlights() {
    this.root.querySelectorAll(".sc-drop.over").forEach((el) => el.classList.remove("over"));
  }

  private appendFromPalette(kind: BlockKind) {
    this.pushUndo();
    const fresh = createBlock(kind);
    const list = this.targetContainerId ? this.resolveList(this.targetContainerId) : this.program.blocks;
    list.push(fresh);
    if (getBlockSpec(kind).isContainer) this.targetContainerId = fresh.id;
    this.emitChange();
    this.render();
    const work = this.root.querySelector(".sc-work");
    if (work) work.scrollTop = work.scrollHeight;
  }

  private resolveList(parentId: string | null): ScratchBlock[] {
    if (!parentId) return this.program.blocks;
    const parent = this.findBlock(this.program.blocks, parentId);
    if (!parent) return this.program.blocks;
    parent.children ??= [];
    return parent.children;
  }

  private findBlock(list: ScratchBlock[], id: string): ScratchBlock | null {
    for (const b of list) {
      if (b.id === id) return b;
      if (b.children) {
        const found = this.findBlock(b.children, id);
        if (found) return found;
      }
    }
    return null;
  }

  private containsId(block: ScratchBlock, targetId: string): boolean {
    if (block.id === targetId) return true;
    return (block.children ?? []).some((c) => this.containsId(c, targetId));
  }

  private removeBlock(list: ScratchBlock[], id: string): { block: ScratchBlock; list: ScratchBlock[]; index: number } | null {
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        const [block] = list.splice(i, 1);
        return { block, list, index: i };
      }
      if (list[i].children) {
        const found = this.removeBlock(list[i].children!, id);
        if (found) return found;
      }
    }
    return null;
  }

  private moveExistingBlock(blockId: string, destParentId: string | null, destIndex: number) {
    const node = this.findBlock(this.program.blocks, blockId);
    if (!node) return;
    if (destParentId && this.containsId(node, destParentId)) return;

    this.pushUndo();
    const removed = this.removeBlock(this.program.blocks, blockId);
    if (!removed) return;
    const destList = this.resolveList(destParentId);
    let insertAt = destIndex;
    if (removed.list === destList && removed.index < destIndex) insertAt--;
    destList.splice(Math.max(0, Math.min(insertAt, destList.length)), 0, removed.block);
    this.emitChange();
    this.render();
  }

  private countBlocks(list: ScratchBlock[]): number {
    let n = 0;
    for (const b of list) {
      n += 1 + (b.children ? this.countBlocks(b.children) : 0);
    }
    return n;
  }
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
