import * as THREE from "three";
import { LDU, PartLibrary } from "../parts/PartLibrary";
import type { PlacedPart } from "./design";
import { GEAR_CATALOG } from "../physics/partPhysics";

/**
 * How LEGO parts hold together: pins and axles in holes, studs in anti-studs.
 *
 * Connection points come from the baked catalog (tools/bake_parts.py): segments
 * along a pin/axle/hole/stud axis. Everything here works in the editor frame and
 * in LDraw units (LDU), the same units as PlacedPart.pos.
 */

/** p = round pin / round hole, a = axle / cross hole, s = stud / anti-stud. */
export type ConnKind = "p" | "a" | "s";

export interface Conn {
  kind: ConnKind;
  male: boolean;
  a: THREE.Vector3;
  b: THREE.Vector3;
  /** Part of a motor's turning output. */
  rotor: boolean;
}

export interface WConn extends Conn {
  uid: number;
  /** Index into the part's local connection list. */
  index: number;
  /** Unit vector a → b. */
  dir: THREE.Vector3;
  len: number;
}

/** Axes this close to parallel count as one direction (≈5°). */
const PARALLEL = 0.996;
/** A pin may sit this far off a hole's axis, LDU. */
const RADIAL = 1.5;

const localCache = new Map<string, Conn[]>();

/** A part's connection points in its own frame (our axes, LDU). */
export function localConns(id: string): Conn[] {
  let c = localCache.get(id);
  if (!c) {
    c = (PartLibrary.part(id).conn ?? []).map((r) => ({
      kind: r[0],
      male: r[1] === "m",
      // LDraw → our axes: y and z flip.
      a: new THREE.Vector3(r[2], -r[3], -r[4]),
      b: new THREE.Vector3(r[5], -r[6], -r[7]),
      rotor: r[8] === "rotor",
    }));
    localCache.set(id, c);
  }
  return c;
}

/** Can a male of kind `m` go into a female of kind `f`? Axles also turn freely in round holes. */
export function accepts(m: ConnKind, f: ConnKind) {
  return m === "p" ? f === "p" : m === "a" ? f === "a" || f === "p" : f === "s";
}

type PartPose = Pick<PlacedPart, "part" | "pos" | "rot">;

export function worldConns(p: PartPose, uid: number): WConn[] {
  const q = new THREE.Quaternion(...p.rot);
  const t = new THREE.Vector3(...p.pos);
  return localConns(p.part).map((c, index) => {
    const a = c.a.clone().applyQuaternion(q).add(t);
    const b = c.b.clone().applyQuaternion(q).add(t);
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length();
    return { ...c, a, b, uid, index, dir: len > 1e-6 ? d.divideScalar(len) : new THREE.Vector3(0, 1, 0), len };
  });
}

function distToLine(p: THREE.Vector3, o: THREE.Vector3, d: THREE.Vector3) {
  const v = new THREE.Vector3().subVectors(p, o);
  return v.addScaledVector(d, -v.dot(d)).length();
}

/** Same line (parallel and coincident). */
function sameLine(a: { a: THREE.Vector3; dir: THREE.Vector3 }, b: { a: THREE.Vector3; dir: THREE.Vector3 }) {
  return Math.abs(a.dir.dot(b.dir)) > PARALLEL && distToLine(a.a, b.a, b.dir) < RADIAL;
}

/** How far a male sits inside a female along their common axis, LDU (0 = not in it). */
export function insertion(m: WConn, f: WConn): number {
  if (!accepts(m.kind, f.kind)) return 0;
  if (Math.abs(m.dir.dot(f.dir)) < PARALLEL) return 0;
  if (distToLine(m.a, f.a, f.dir) > RADIAL || distToLine(m.b, f.a, f.dir) > RADIAL) return 0;
  const ta = new THREE.Vector3().subVectors(m.a, f.a).dot(f.dir);
  const tb = new THREE.Vector3().subVectors(m.b, f.a).dot(f.dir);
  const overlap = Math.min(Math.max(ta, tb), f.len) - Math.max(Math.min(ta, tb), 0);
  return overlap >= (m.kind === "s" ? 2 : 3) ? overlap : 0;
}

// =====================================================================
// Which parts hold together
// =====================================================================

export interface Joint {
  m: WConn;
  f: WConn;
  /** Graph nodes: a part's uid, or -uid for a motor's turning output. */
  nodeM: number;
  nodeF: number;
  /** Axle in a cross hole or stud in anti-stud: no turning. Otherwise a hinge about the axis. */
  rigid: boolean;
}

export interface PassiveHingeReport {
  anchor: THREE.Vector3;
  axis: THREE.Vector3;
  parts: number[];
  frictionPin: boolean;
}

export interface ConnReport {
  joints: Joint[];
  /** uid → uids of the parts it is joined to. */
  links: Map<number, Set<number>>;
  /** Parts held to the robot's main body (directly or through other parts). */
  attached: Set<number>;
  /** Parts not held to the robot at all. */
  loose: number[];
  /** Wheel uid → the motor that turns it (directly or through a gear train). */
  driven: Map<number, number>;
  /** Motors whose output is locked to the robot so it cannot turn. */
  jammed: number[];
  /**
   * Motor uid → the parts its output turns (an arm, a gear, a wheel and its axle):
   * everything joined to the output without going through the robot's main body.
   */
  rotorParts: Map<number, number[]>;
  /** Motor uid → effective output gear ratio & efficiency (when meshing through gears). */
  gearRatios: Map<number, { ratio: number; efficiency: number }>;
  /** Wheel uid → effective gear ratio from its driving motor (1.0 when direct). */
  wheelGearRatio: Map<number, number>;
  /** Unpowered single-axis hinged subassemblies attached to the main chassis. */
  passiveHinges: PassiveHingeReport[];
}

const nodeOf = (c: WConn) => (c.rotor ? -c.uid : c.uid);

export function analyzeConnections(parts: PlacedPart[]): ConnReport {
  const known = parts.filter((p) => PartLibrary.has(p.part));
  const feats = new Map<number, WConn[]>();
  const boxes = new Map<number, THREE.Box3>();
  for (const p of known) {
    const w = worldConns(p, p.uid);
    feats.set(p.uid, w);
    const box = new THREE.Box3();
    for (const c of w) box.expandByPoint(c.a).expandByPoint(c.b);
    boxes.set(p.uid, box.expandByScalar(RADIAL + 1));
  }

  // ---- Joints: every male inside a female of another part ----
  const joints: Joint[] = [];
  for (const pa of known) {
    const males = feats.get(pa.uid)!.filter((c) => c.male);
    if (!males.length) continue;
    for (const pb of known) {
      if (pb.uid === pa.uid || !boxes.get(pa.uid)!.intersectsBox(boxes.get(pb.uid)!)) continue;
      for (const f of feats.get(pb.uid)!) {
        if (f.male) continue;
        for (const m of males) {
          if (insertion(m, f) > 0) joints.push({ m, f, nodeM: nodeOf(m), nodeF: nodeOf(f), rigid: m.kind === "s" || (m.kind === "a" && f.kind === "a") });
        }
      }
    }
  }

  const links = new Map<number, Set<number>>();
  const link = (a: number, b: number) => {
    if (!links.has(a)) links.set(a, new Set());
    links.get(a)!.add(b);
  };
  for (const j of joints) {
    if (j.m.uid === j.f.uid) continue;
    link(j.m.uid, j.f.uid);
    link(j.f.uid, j.m.uid);
  }

  // ---- Motors: the output turns about its axle relative to the housing ----
  type Hinge = { a: number; b: number; line: { a: THREE.Vector3; dir: THREE.Vector3 } };
  const motorHinges: Hinge[] = [];
  const motors = known.filter((p) => PartLibrary.part(p.part).role === "motor");
  for (const m of motors) {
    const out = feats.get(m.uid)!.find((c) => c.rotor && c.kind === "a");
    if (out) motorHinges.push({ a: m.uid, b: -m.uid, line: out });
  }

  // ---- Rigid groups ----
  // Axles in cross holes lock parts together; pins only hinge, but two hinges
  // on different axes between the same two groups lock them too. A group that
  // only hinges about one line (a pin, a free axle) passes that hinge on to the
  // groups it joins.
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
    return ra !== rb;
  };
  for (const j of joints) if (j.rigid) union(j.nodeM, j.nodeF);
  const hinges: Hinge[] = [
    ...joints.filter((j) => !j.rigid).map((j) => ({ a: j.nodeM, b: j.nodeF, line: j.f })),
    ...motorHinges,
  ];
  for (let changed = true, guard = 0; changed && guard < 50; guard++) {
    changed = false;
    const between = new Map<string, Hinge["line"][]>();
    const around = new Map<number, { other: number; line: Hinge["line"] }[]>();
    const add = (a: number, b: number, line: Hinge["line"]) => {
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (!between.has(key)) between.set(key, []);
      between.get(key)!.push(line);
    };
    for (const h of hinges) {
      const a = find(h.a);
      const b = find(h.b);
      if (a === b) continue;
      add(a, b, h.line);
      if (!around.has(a)) around.set(a, []);
      if (!around.has(b)) around.set(b, []);
      around.get(a)!.push({ other: b, line: h.line });
      around.get(b)!.push({ other: a, line: h.line });
    }
    // A group hinged about a single line joins its neighbours by that hinge.
    for (const list of around.values()) {
      if (list.length < 2 || !list.every((h) => sameLine(h.line, list[0].line))) continue;
      const others = [...new Set(list.map((h) => h.other))];
      for (let i = 0; i < others.length; i++) for (let k = i + 1; k < others.length; k++) add(others[i], others[k], list[0].line);
    }
    for (const [key, lines] of between) {
      if (lines.some((l) => !sameLine(l, lines[0]))) {
        const [a, b] = key.split("|").map(Number);
        changed = union(a, b) || changed;
      }
    }
  }

  // ---- The main body: the hub's group (or the biggest group) ----
  const nodes = known.map((p) => p.uid);
  const hub = known.find((p) => PartLibrary.part(p.part).role === "hub");
  let root: number | undefined = hub ? find(hub.uid) : undefined;
  if (root === undefined && nodes.length) {
    const size = new Map<number, number>();
    for (const n of nodes) size.set(find(n), (size.get(find(n)) ?? 0) + 1);
    root = [...size.entries()].sort((x, y) => y[1] - x[1])[0][0];
  }

  // Everything reachable from the body through any joint stays on the robot.
  const adj = new Map<number, number[]>();
  const edge = (a: number, b: number) => {
    if (!adj.has(a)) adj.set(a, []);
    adj.get(a)!.push(b);
  };
  for (const j of joints) {
    edge(j.nodeM, j.nodeF);
    edge(j.nodeF, j.nodeM);
  }
  for (const h of motorHinges) {
    edge(h.a, h.b);
    edge(h.b, h.a);
  }
  const reached = new Set<number>();
  const stack: number[] = [];
  for (const n of [...nodes, ...motorHinges.map((h) => h.b)]) {
    if (root !== undefined && find(n) === root) {
      reached.add(n);
      stack.push(n);
    }
  }
  while (stack.length) {
    const n = stack.pop()!;
    for (const k of adj.get(n) ?? []) {
      if (reached.has(k)) continue;
      reached.add(k);
      stack.push(k);
    }
  }
  const attached = new Set(nodes.filter((n) => reached.has(n) || reached.has(-n)));
  const loose = nodes.filter((n) => !attached.has(n));

  // ---- Gear meshing graph (spur & 90° bevel gears in GEAR_CATALOG) ----
  const gearNodes: { p: PlacedPart; spec: (typeof GEAR_CATALOG)[string]; center: THREE.Vector3; axis: THREE.Vector3; group: number }[] = [];
  for (const p of known) {
    const spec = GEAR_CATALOG[p.part];
    if (!spec || !attached.has(p.uid)) continue;
    const axConn = feats.get(p.uid)?.find((c) => c.kind === "a");
    if (!axConn) continue;
    const center = axConn.a.clone().add(axConn.b).multiplyScalar(0.5);
    gearNodes.push({ p, spec, center, axis: axConn.dir.clone(), group: find(p.uid) });
  }
  const gearAdj = new Map<number, { targetGroup: number; ratio: number; efficiency: number }[]>();
  const addGearEdge = (g1: number, g2: number, ratio: number, efficiency: number) => {
    if (!gearAdj.has(g1)) gearAdj.set(g1, []);
    gearAdj.get(g1)!.push({ targetGroup: g2, ratio, efficiency });
  };
  for (let i = 0; i < gearNodes.length; i++) {
    for (let j = i + 1; j < gearNodes.length; j++) {
      const a = gearNodes[i];
      const b = gearNodes[j];
      if (a.group === b.group) continue;
      const dot = Math.abs(a.axis.dot(b.axis));
      const delta = new THREE.Vector3().subVectors(b.center, a.center);
      const expectedDistLdu = (a.spec.pitchRadiusM + b.spec.pitchRadiusM) / LDU;
      if (dot > 0.98) {
        // Parallel spur mesh
        const axial = Math.abs(delta.dot(a.axis));
        const perp = delta.clone().addScaledVector(a.axis, -delta.dot(a.axis)).length();
        if (axial < 14 && Math.abs(perp - expectedDistLdu) < 3.0) {
          const eff = Math.min(a.spec.efficiency, b.spec.efficiency);
          addGearEdge(a.group, b.group, -(a.spec.teeth / b.spec.teeth), eff);
          addGearEdge(b.group, a.group, -(b.spec.teeth / a.spec.teeth), eff);
        }
      } else if (dot < 0.08 && a.spec.bevel && b.spec.bevel) {
        // 90° bevel gear mesh
        const dist = delta.length();
        const expectedBevel = Math.hypot(a.spec.pitchRadiusM, b.spec.pitchRadiusM) / LDU;
        if (Math.abs(dist - expectedBevel) < 4.5) {
          const eff = Math.min(a.spec.efficiency, b.spec.efficiency) * 0.96;
          addGearEdge(a.group, b.group, -(a.spec.teeth / b.spec.teeth), eff);
          addGearEdge(b.group, a.group, -(b.spec.teeth / a.spec.teeth), eff);
        }
      }
    }
  }

  // ---- Which wheels the motors turn (directly OR through meshed gear trains) ----
  const driven = new Map<number, number>();
  const wheelGearRatio = new Map<number, number>();
  const gearRatios = new Map<number, { ratio: number; efficiency: number }>();
  const jammed: number[] = [];
  const motorDrivenGroups = new Set<number>();
  for (const h of motorHinges) {
    if (!attached.has(h.a)) continue;
    const rotor = find(h.b);
    if (rotor === find(h.a)) {
      jammed.push(h.a);
      continue;
    }
    // BFS over gear-meshed shaft groups reachable from this motor's rotor
    const visited = new Map<number, { ratio: number; efficiency: number }>([[rotor, { ratio: 1, efficiency: 1 }]]);
    const gq = [rotor];
    let lastRatio = { ratio: 1, efficiency: 1 };
    while (gq.length) {
      const g = gq.shift()!;
      motorDrivenGroups.add(g);
      const cur = visited.get(g)!;
      for (const edge of gearAdj.get(g) ?? []) {
        if (edge.targetGroup === root || visited.has(edge.targetGroup)) continue;
        const next = { ratio: cur.ratio * edge.ratio, efficiency: cur.efficiency * edge.efficiency };
        visited.set(edge.targetGroup, next);
        lastRatio = next;
        gq.push(edge.targetGroup);
      }
    }
    gearRatios.set(h.a, lastRatio);
    for (const p of known) {
      const pg = find(p.uid);
      if (PartLibrary.part(p.part).role === "wheel" && visited.has(pg) && !driven.has(p.uid)) {
        driven.set(p.uid, h.a);
        wheelGearRatio.set(p.uid, visited.get(pg)!.ratio);
      }
    }
  }
  // ---- What each motor's output carries ----
  const rotorParts = new Map<number, number[]>();
  for (const h of motorHinges) {
    if (!attached.has(h.a) || jammed.includes(h.a)) continue;
    const seen = new Set<number>([h.b]);
    const queue = [h.b];
    while (queue.length) {
      const n = queue.pop()!;
      for (const k of adj.get(n) ?? []) {
        if (seen.has(k) || k === h.a || (root !== undefined && find(k) === root)) continue;
        seen.add(k);
        queue.push(k);
      }
    }
    rotorParts.set(h.a, [...seen].filter((n) => n > 0 && n !== h.a));
  }

  // ---- Passive single-axis hinged subassemblies attached to main chassis ----
  const passiveHinges: PassiveHingeReport[] = [];
  if (root !== undefined) {
    const groupHingesToRoot = new Map<number, { lines: Hinge["line"][]; frictionPin: boolean }>();
    for (const j of joints) {
      if (j.rigid) continue;
      const ga = find(j.nodeM);
      const gb = find(j.nodeF);
      if (ga === gb) continue;
      if (ga !== root && gb !== root) continue;
      const child = ga === root ? gb : ga;
      if (motorDrivenGroups.has(child)) continue;
      const pinPart = known.find((p) => p.uid === j.m.uid);
      const isFriction = !!pinPart && (pinPart.part === "2780" || pinPart.part === "6558" || pinPart.part === "43093");
      const rec = groupHingesToRoot.get(child) ?? { lines: [], frictionPin: false };
      rec.lines.push(j.f);
      rec.frictionPin = rec.frictionPin || isFriction;
      groupHingesToRoot.set(child, rec);
    }
    for (const [childGroup, info] of groupHingesToRoot) {
      if (!info.lines.length || !info.lines.every((l) => sameLine(l, info.lines[0]))) continue;
      const members = known.filter((p) => attached.has(p.uid) && find(p.uid) === childGroup);
      // Skip lone pins or single wheels; keep real multi-part or beam/lever passive attachments
      const nonPins = members.filter((p) => PartLibrary.part(p.part).cat !== "pins" && PartLibrary.part(p.part).role !== "wheel");
      if (!nonPins.length) continue;
      const line = info.lines[0];
      passiveHinges.push({
        anchor: line.a.clone(),
        axis: line.dir.clone().normalize(),
        parts: members.map((p) => p.uid),
        frictionPin: info.frictionPin,
      });
    }
  }

  return { joints, links, attached, loose, driven, jammed, rotorParts, gearRatios, wheelGearRatio, passiveHinges };
}

/** Parts a part at `pose` would be joined to (a pin or axle of one inside a hole of the other). */
export function jointedWith(pose: Pick<PlacedPart, "part" | "pos" | "rot">, parts: PlacedPart[], skip: number | null = null): Set<number> {
  const out = new Set<number>();
  const mine = worldConns(pose, -1);
  if (!mine.length) return out;
  const box = new THREE.Box3();
  for (const c of mine) box.expandByPoint(c.a).expandByPoint(c.b);
  box.expandByScalar(RADIAL + 1);
  for (const p of parts) {
    if (p.uid === skip || !PartLibrary.has(p.part)) continue;
    const theirs = worldConns(p, p.uid);
    const tb = new THREE.Box3();
    for (const c of theirs) tb.expandByPoint(c.a).expandByPoint(c.b);
    if (!box.intersectsBox(tb)) continue;
    const hit = mine.some((a) => theirs.some((b) => a.male !== b.male && (a.male ? insertion(a, b) : insertion(b, a)) > 0));
    if (hit) out.add(p.uid);
  }
  return out;
}

// =====================================================================
// Snapping a new part onto the robot
// =====================================================================

export interface Snap {
  pos: [number, number, number];
  rot: THREE.Quaternion;
  /** Where it connects and the axis, for a marker (LDU). */
  at: THREE.Vector3;
  axis: THREE.Vector3;
  kind: ConnKind;
}

/**
 * Where a part goes if one of its pins/holes takes the connection point nearest
 * to `point` (a surface point under the cursor, LDU). `pick` cycles through the
 * part's own connection points that fit. Null when nothing fits nearby.
 */
export function snapPart(
  part: string,
  rot: THREE.Quaternion,
  point: THREE.Vector3,
  normal: THREE.Vector3,
  others: PlacedPart[],
  pick = 0,
): Snap | null {
  const own = localConns(part);
  if (!own.length) return null;
  const center = new THREE.Box3()
    .setFromPoints(own.flatMap((c) => [c.a, c.b]))
    .getCenter(new THREE.Vector3());
  // Targets near the cursor, closest first.
  const targets: { c: WConn; d: number }[] = [];
  const all: WConn[] = [];
  for (const p of others) {
    if (!PartLibrary.has(p.part)) continue;
    for (const c of worldConns(p, p.uid)) {
      all.push(c);
      const d = distToSegment(point, c.a, c.b);
      if (d < 14) targets.push({ c, d });
    }
  }
  targets.sort((x, y) => x.d - y.d);
  for (const { c: T } of targets) {
    const fits = own
      .map((c, i) => ({ c, i }))
      .filter(({ c }) => c.male !== T.male && (T.male ? accepts(T.kind, c.kind) : accepts(c.kind, T.kind)));
    if (!fits.length) continue;
    // Nearest to the part's middle first, so a beam lands on a sensible hole.
    fits.sort((x, y) => mid(x.c).distanceTo(center) - mid(y.c).distanceTo(center) || x.i - y.i);
    const O = fits[((pick % fits.length) + fits.length) % fits.length].c;
    const oa = O.a.distanceTo(center);
    const ob = O.b.distanceTo(center);
    const symmetric = Math.abs(oa - ob) < 1;
    // O's "outer" end: the one away from its own part (where it plugs in / is open).
    const [oOut, oIn] = oa >= ob ? [O.a, O.b] : [O.b, O.a];
    const oLen = O.a.distanceTo(O.b);

    // u: the axis direction pointing away from the target's part.
    // anchor: where O's outer end goes. at: the opening, for the marker.
    let u: THREE.Vector3;
    let anchor: THREE.Vector3;
    let at: THREE.Vector3;
    let room = 0; // how far a hole may slide along a pin that sticks out
    if (!T.male) {
      // Plug O into the hole from its open end, tip first.
      const nd = normal.dot(T.dir);
      const tHit = new THREE.Vector3().subVectors(point, T.a).dot(T.dir);
      const atB = Math.abs(nd) > 0.4 ? nd > 0 : tHit > T.len / 2;
      u = atB ? T.dir.clone() : T.dir.clone().negate();
      at = (atB ? T.b : T.a).clone();
      const depth = Math.min(T.len, symmetric ? oLen / 2 : oLen);
      anchor = at.clone().addScaledVector(u, -depth);
    } else {
      // Slide O's hole, open end first, over the part of the pin/axle that sticks out.
      const free = exposed(T, all);
      if (free) {
        u = free.u;
        anchor = free.start;
        room = free.length;
      } else {
        u = normal.dot(T.dir) >= 0 ? T.dir.clone() : T.dir.clone().negate();
        anchor = T.a.clone().add(T.b).multiplyScalar(0.5);
        room = T.len / 2;
      }
      at = anchor.clone();
    }
    // Turn the part so O runs from its outer end inward along u, keeping the rest of its turn.
    const oDir = new THREE.Vector3().subVectors(oIn, oOut).normalize().applyQuaternion(rot);
    const q = new THREE.Quaternion().setFromUnitVectors(oDir, u).multiply(rot).normalize();
    const pos = anchor.clone().sub(oOut.clone().applyQuaternion(q));
    if (T.male) {
      // A recessed hole (a wheel hub): slide further out so the part clears what holds the pin.
      const box = PartLibrary.localBox(part);
      let back = 0;
      for (const x of [box.min.x, box.max.x])
        for (const y of [box.min.y, box.max.y])
          for (const z of [box.min.z, box.max.z]) {
            const c = new THREE.Vector3(x / LDU, y / LDU, z / LDU).sub(oOut).applyQuaternion(q);
            back = Math.max(back, -c.dot(u));
          }
      pos.addScaledVector(u, Math.max(0, Math.min(back, room - 3)));
    }
    return { pos: [round2(pos.x), round2(pos.y), round2(pos.z)], rot: q, at, axis: u, kind: T.kind };
  }
  return null;
}

/** The part of a male that no female holds: where it starts and which way it sticks out. */
function exposed(T: WConn, all: WConn[]): { start: THREE.Vector3; u: THREE.Vector3; length: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const f of all) {
    if (f.male || f.uid === T.uid || insertion(T, f) <= 0) continue;
    for (const p of [f.a, f.b]) {
      const t = new THREE.Vector3().subVectors(p, T.a).dot(T.dir);
      lo = Math.min(lo, t);
      hi = Math.max(hi, t);
    }
  }
  if (lo === Infinity) return null;
  lo = Math.max(0, lo);
  hi = Math.min(T.len, hi);
  // Free length past each side of the holder.
  const before = lo;
  const after = T.len - hi;
  if (Math.max(before, after) < 2) return null;
  return after >= before
    ? { start: T.a.clone().addScaledVector(T.dir, hi), u: T.dir.clone(), length: after }
    : { start: T.a.clone().addScaledVector(T.dir, lo), u: T.dir.clone().negate(), length: before };
}

function mid(c: Conn) {
  return c.a.clone().add(c.b).multiplyScalar(0.5);
}

function distToSegment(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3) {
  const ab = new THREE.Vector3().subVectors(b, a);
  const l2 = ab.lengthSq();
  const t = l2 > 1e-9 ? THREE.MathUtils.clamp(new THREE.Vector3().subVectors(p, a).dot(ab) / l2, 0, 1) : 0;
  return a.clone().addScaledVector(ab, t).distanceTo(p);
}

function round2(v: number) {
  return Math.round(v * 100) / 100;
}
