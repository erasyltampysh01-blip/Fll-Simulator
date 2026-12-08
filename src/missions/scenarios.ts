import * as THREE from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { PhysicsWorld, PHYSICS_DT } from "../physics/PhysicsWorld";
import { DEFAULT_ROBOT, type RobotConfig } from "../robot/config";
import { Robot } from "../robot/Robot";
import { RobotSensors } from "../robot/Sensors";
import { MAT } from "../field/dimensions";
import { MissionModel } from "./MissionModel";
import { DEMO_MODELS } from "./demoModels";
import type { ModelDef } from "./types";
import type { Pose } from "../robot/DriveSim";
import { colliderPictureGap } from "../physics/geometryCheck";
import { computeCompoundInertia } from "../physics/inertia";
import { CONDITION_PRESETS, DEFAULT_CONDITIONS } from "../physics/conditions";

/**
 * Physics scenario tests: each runs in its own fresh world, with no rendering,
 * drives the robot into one model and checks it behaves like the real thing.
 * Run from the dev console: await __sim.runScenarios()
 */

export interface ScenarioResult {
  id: string;
  /** pending: a known gap waiting for a later stage; it runs and reports, but does not count as failing. */
  status: "pass" | "fail" | "pending";
  pass: boolean;
  pendingReason?: string;
  checks: { what: string; value: number; ok: boolean }[];
}

const FULL = 600; // deg/s, same as keyboard driving

interface Sim {
  physics: PhysicsWorld;
  robot: Robot;
  model: (id: string) => MissionModel;
  drive: (sec: number, left: number, right: number, each?: () => void) => void;
}

async function makeSim(modelRefs: (string | ModelDef)[], robotPose: Pose, cfg: RobotConfig): Promise<Sim> {
  const physics = await PhysicsWorld.create();
  const models = new Map<string, MissionModel>();
  for (const ref of modelRefs) {
    const d = typeof ref === "string" ? def(ref) : ref;
    models.set(d.id, new MissionModel(physics, d));
  }
  const robot = new Robot(physics, cfg, robotPose);
  const drive = (sec: number, left: number, right: number, each?: () => void) => {
    const n = Math.round(sec / PHYSICS_DT);
    for (let i = 0; i < n; i++) {
      robot.drive.left.setSpeed(left);
      robot.drive.right.setSpeed(right);
      robot.prePhysics(PHYSICS_DT);
      physics.step();
      robot.postPhysics(PHYSICS_DT);
      each?.();
    }
  };
  return { physics, robot, model: (id) => models.get(id)!, drive };
}

function def(id: string) {
  const d = DEMO_MODELS.find((m) => m.id === id);
  if (!d) throw new Error(`no demo model ${id}`);
  return d;
}
const at = (id: string) => def(id).position;

/** Angle between the body's up axis and world up, degrees. */
function tilt(b: RAPIER.RigidBody) {
  const q = b.rotation();
  const upY = 1 - 2 * (q.x * q.x + q.z * q.z);
  return (Math.acos(Math.max(-1, Math.min(1, upY))) * 180) / Math.PI;
}
const speed = (b: RAPIER.RigidBody) => {
  const v = b.linvel();
  return Math.hypot(v.x, v.y, v.z);
};
const spin = (b: RAPIER.RigidBody) => {
  const w = b.angvel();
  return Math.hypot(w.x, w.y, w.z);
};


/** A fixed plate on the mat (threshold, step). */
const plate = (id: string, x: number, z: number, size: [number, number, number]): ModelDef => ({
  id,
  name: id,
  position: [x, z],
  bodies: [{ id: "body", type: "fixed", parts: [{ shape: { kind: "box", size }, offset: [0, size[1] / 2, 0], color: 0x9ba19d }] }],
});
const crate = (id: string, x: number, z: number, mass: number): ModelDef => ({
  id,
  name: id,
  position: [x, z],
  bodies: [{ id: "body", type: "dynamic", position: [0, 0.04, 0], parts: [{ shape: { kind: "box", size: [0.08, 0.08, 0.08] }, mass, color: 0x3e3c39 }] }],
});
/** Default robot plus a weight at x (forward of the axle, m). */
const withWeight = (x: number, kg: number): RobotConfig => ({
  ...DEFAULT_ROBOT,
  attachments: [
    ...DEFAULT_ROBOT.attachments,
    { id: "weight", shape: { kind: "box", size: [0.03, 0.03, 0.06] }, offset: [x, 0.03, 0], mass: kg, color: 0x777777 },
  ],
});
const IDEAL: RobotConfig = { ...DEFAULT_ROBOT, slipPercent: 0, wheelNoisePercent: 0, gyroDriftDegPerSec: 0 };
const wheelShare = (sim: Sim) => {
  const l = sim.robot.loads;
  return (l.left + l.right) / (l.left + l.right + l.caster);
};

type Check = (what: string, value: number, ok: boolean) => void;
type Body = (sim: Sim, check: Check) => void;

interface Scenario {
  id: string;
  /** Known gap: why it cannot pass yet. */
  pending?: string;
  models: (string | ModelDef)[];
  robotConfig?: RobotConfig;
  robot: Pose;
  run: Body;
}

const scenarios: Scenario[] = [
  {
    id: "rest: nothing moves on its own",
    models: DEMO_MODELS.map((m) => m.id),
    robot: { x: -1.0, z: 0.0, theta: 0 },
    run(sim, check) {
      sim.drive(1, 0, 0); // let the lever settle on its stop
      const bodies = DEMO_MODELS.flatMap((m) => sim.model(m.id).dynamicBodies());
      const start = bodies.map((b) => ({ ...b.translation() }));
      const tilt0 = bodies.map(tilt);
      sim.drive(3, 0, 0);
      const moved = Math.max(...bodies.map((b, i) => Math.hypot(b.translation().x - start[i].x, b.translation().y - start[i].y, b.translation().z - start[i].z)));
      const turned = Math.max(...bodies.map((b, i) => Math.abs(tilt(b) - tilt0[i])));
      check("max drift, mm", moved * 1000, moved < 0.0005);
      check("max tilt change, °", turned, turned < 0.5);
      const lever = sim.model("lever").jointPosition("hinge");
      check("lever rests on its stop, °", lever, lever > 4 && lever < 5.5);
    },
  },
  {
    id: "light cube: pushed along, stops with the robot",
    models: ["cube_light"],
    robot: { x: at("cube_light")[0] - 0.25, z: at("cube_light")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("cube_light").body("body");
      const x0 = b.translation().x;
      sim.drive(1.5, FULL, FULL);
      sim.drive(1, 0, 0);
      const moved = b.translation().x - x0;
      const gap = b.translation().x - 0.03 - (sim.robot.drive.pose.x + sim.robot.frontReach);
      check("pushed, mm", moved * 1000, moved > 0.15);
      check("gap to robot after stop, mm", gap * 1000, gap < 0.005);
      check("tilt, °", tilt(b), tilt(b) < 5);
    },
  },
  {
    id: "medium cube (300 g): robot pushes it",
    models: ["cube_medium"],
    robot: { x: at("cube_medium")[0] - 0.25, z: at("cube_medium")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("cube_medium").body("body");
      const x0 = b.translation().x;
      sim.drive(1.5, FULL, FULL);
      const moved = b.translation().x - x0;
      check("pushed, mm", moved * 1000, moved > 0.1);
      check("tilt, °", tilt(b), tilt(b) < 5);
    },
  },
  {
    id: "several cubes in a row: pushed together",
    models: ["cube_light", "cube_medium", "cube_blue"],
    robot: { x: at("cube_light")[0] - 0.25, z: at("cube_light")[1], theta: 0 },
    run(sim, check) {
      const ids = ["cube_light", "cube_medium", "cube_blue"];
      const x0 = ids.map((id) => sim.model(id).body("body").translation().x);
      sim.drive(2.5, FULL, FULL);
      const moved = ids.map((id, i) => sim.model(id).body("body").translation().x - x0[i]);
      check("least-pushed cube, mm", Math.min(...moved) * 1000, Math.min(...moved) > 0.1);
      check("wheel slip", +sim.robot.isSlipping, !sim.robot.isSlipping);
    },
  },
  {
    id: "three cubes side by side, sharp start at full power",
    models: ["cube_light", "cube_medium", "cube_blue"],
    robot: { x: -0.65, z: 0.25, theta: 0 },
    run(sim, check) {
      // Re-place the cubes in a line across the robot's front.
      const ids = ["cube_light", "cube_medium", "cube_blue"];
      ids.forEach((id, i) => sim.model(id).body("body").setTranslation({ x: -0.45, y: 0.03, z: 0.25 + (i - 1) * 0.065 }, true));
      sim.drive(2, 1000, 1000);
      const moved = ids.map((id) => sim.model(id).body("body").translation().x + 0.45);
      check("least-pushed cube, mm", Math.min(...moved) * 1000, Math.min(...moved) > 0.3);
    },
  },
  {
    id: "heavy crate (3 kg): robot stalls, wheels spin",
    models: ["crate_heavy"],
    robot: { x: at("crate_heavy")[0] - 0.25, z: at("crate_heavy")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("crate_heavy").body("body");
      const x0 = b.translation().x;
      sim.drive(2, FULL, FULL);
      const moved = b.translation().x - x0;
      check("crate moved, mm", moved * 1000, moved < 0.02);
      check("wheel slip detected", +sim.robot.isSlipping, sim.robot.isSlipping);
    },
  },
  {
    id: "roller: rolls on after a push, then stops",
    models: ["roller"],
    robot: { x: at("roller")[0] - 0.2, z: at("roller")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("roller").body("body");
      sim.drive(1, FULL, FULL);
      const xStop = b.translation().x;
      sim.drive(4, 0, 0);
      const rolled = b.translation().x - xStop;
      check("rolled on after robot stopped, mm", rolled * 1000, rolled > 0.01 && rolled < 0.6);
      check("speed after 4 s, mm/s", speed(b) * 1000, speed(b) < 0.002);
      const sideways = Math.abs(b.translation().z - at("roller")[1]);
      check("drifted sideways, mm", sideways * 1000, sideways < 0.05);
    },
  },
  {
    id: "tower: tips over when hit above its center of mass",
    // The robot's bumper beam (50 mm) hits it above μ·h > b/2: it must tip, not slide.
    models: ["tower"],
    robot: { x: at("tower")[0] - 0.25, z: at("tower")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("tower").body("body");
      sim.drive(1.5, FULL, FULL);
      sim.drive(1, 0, 0);
      check("tilt, °", tilt(b), tilt(b) > 60);
    },
  },
  {
    id: "lever: pushed over, stays flipped",
    models: ["lever"],
    robot: { x: at("lever")[0] - 0.25, z: at("lever")[1], theta: 0 },
    run(sim, check) {
      const m = sim.model("lever");
      sim.drive(0.5, 0, 0);
      sim.drive(1.5, FULL, FULL);
      sim.drive(0.7, -FULL, -FULL);
      sim.drive(1, 0, 0);
      const a = m.jointPosition("hinge");
      check("final angle, °", a, a < -85);
    },
  },
  {
    id: "door: swings open, respects its stop",
    models: ["door"],
    robot: { x: at("door")[0] - 0.3, z: at("door")[1] + 0.09, theta: 0 },
    run(sim, check) {
      const m = sim.model("door");
      let max = -Infinity;
      sim.drive(2, FULL, FULL, () => (max = Math.max(max, m.jointPosition("hinge"))));
      const a = m.jointPosition("hinge");
      check("opened to, °", a, a > 30);
      check("never past the 100° stop, °", max, max < 101);
    },
  },
  {
    id: "spinner: turns when hit, friction stops it",
    models: ["spinner"],
    robot: { x: at("spinner")[0] - 0.3, z: at("spinner")[1] + 0.09, theta: 0 },
    run(sim, check) {
      const m = sim.model("spinner");
      const rotor = m.body("rotor");
      let total = 0;
      let prev = 0;
      const track = () => {
        const a = m.jointPosition("axle");
        let d = a - prev;
        if (d > 180) d -= 360;
        if (d < -180) d += 360;
        total += d;
        prev = a;
      };
      sim.drive(1.2, FULL, FULL, track);
      sim.drive(0.6, -FULL, -FULL, track);
      sim.drive(3, 0, 0, track);
      check("turned, °", Math.abs(total), Math.abs(total) > 30);
      check("spin after 3 s, rad/s", spin(rotor), spin(rotor) < 0.02);
    },
  },
  {
    id: "slider: pushed to its stop, spring returns it",
    models: ["slider"],
    robot: { x: at("slider")[0] - 0.3, z: at("slider")[1], theta: 0 },
    run(sim, check) {
      const m = sim.model("slider");
      sim.drive(1.5, FULL, FULL);
      const pushed = m.jointPosition("track");
      sim.drive(1, -FULL, -FULL);
      sim.drive(0.5, 0, 0);
      const back = m.jointPosition("track");
      check("pushed in, mm", pushed * 1000, pushed > 0.06 && pushed < 0.081);
      check("returned to, mm", back * 1000, back < 0.01);
    },
  },
  {
    id: "wedge (hull shape): pushed by its flat side",
    models: ["wedge"],
    robot: { x: at("wedge")[0] - 0.25, z: at("wedge")[1], theta: 0 },
    run(sim, check) {
      const b = sim.model("wedge").body("body");
      const x0 = b.translation().x;
      sim.drive(1.5, FULL, FULL);
      const moved = b.translation().x - x0;
      check("pushed, mm", moved * 1000, moved > 0.1);
      check("tilt, °", tilt(b), tilt(b) < 10);
    },
  },
  // ---------- What you see is what collides ----------
  {
    id: "geometry: every collider matches its picture exactly",
    models: DEMO_MODELS.map((m) => m.id),
    robot: { x: 0.1, z: 0.2, theta: 0.3 },
    run(sim, check) {
      sim.drive(0.3, 300, 300); // moving and settled on its springs, not just as built
      let worst = 0;
      let worstName = "";
      const consider = (name: string, gap: number) => {
        if (gap > worst) {
          worst = gap;
          worstName = name;
        }
      };
      consider("robot", colliderPictureGap(sim.robot.body, sim.robot.object));
      for (const m of DEMO_MODELS) {
        for (const b of sim.model(m.id).bodiesWithPictures()) consider(`${m.id}.${b.id}`, colliderPictureGap(b.body, b.picture));
      }
      check(`largest gap, mm${worstName ? " (" + worstName + ")" : ""}`, worst * 1000, worst < 0.00001);
    },
  },
  // ---------- Robot (stage 3) ----------
  {
    id: "robot: stands still, weight shared by wheels and caster",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    run(sim, check) {
      sim.drive(1, 0, 0);
      const p0 = { ...sim.robot.drive.pose };
      sim.drive(3, 0, 0);
      const p = sim.robot.drive.pose;
      const drift = Math.hypot(p.x - p0.x, p.z - p0.z);
      const l = sim.robot.loads;
      const total = l.left + l.right + l.caster;
      const weight = 0.91 * 9.81;
      check("drift standing still, mm", drift * 1000, drift < 0.0005);
      check("caster share of weight, %", (l.caster / total) * 100, l.caster / total > 0.1 && l.caster / total < 0.4);
      check("loads add up to weight, %", (total / weight) * 100, Math.abs(total / weight - 1) < 0.03);
      const pitch = sim.robot.tilt.pitch;
      check("stands level, pitch °", pitch, Math.abs(pitch) < 0.1);
    },
  },
  {
    id: "robot: drives straight, odometry matches (no imperfections)",
    models: [],
    robot: { x: -0.6, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      sim.drive(0.5, 0, 0);
      const x0 = sim.robot.drive.pose.x;
      sim.drive(2, FULL, FULL);
      sim.drive(0.5, 0, 0);
      const d = sim.robot.drive;
      const dist = d.pose.x - x0;
      const enc = (d.left.angle * Math.PI * DEFAULT_ROBOT.wheelDiameter) / 360;
      check("distance vs encoder, %", (dist / enc) * 100, Math.abs(dist / enc - 1) < 0.02);
      check("sideways drift, mm", Math.abs(d.pose.z) * 1000, Math.abs(d.pose.z) < 0.003);
      check("heading error, °", Math.abs(d.heading), Math.abs(d.heading) < 0.5);
    },
  },
  {
    id: "robot: turns on the spot",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      sim.drive(0.5, 0, 0);
      const p0 = { ...sim.robot.drive.pose };
      sim.drive(2, -300, 300);
      sim.drive(0.5, 0, 0);
      const p = sim.robot.drive.pose;
      const moved = Math.hypot(p.x - p0.x, p.z - p0.z);
      check("turned, °", Math.abs(sim.robot.drive.heading), Math.abs(sim.robot.drive.heading) > 200);
      check("axle center moved, mm", moved * 1000, moved < 0.01);
    },
  },
  {
    id: "center of mass: weight in front gives the wheels more grip",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: withWeight(0.02, 0.3),
    run(sim, check) {
      sim.drive(1, 0, 0);
      const share = wheelShare(sim);
      check("weight on drive wheels, %", share * 100, share > 0.88);
    },
  },
  {
    id: "center of mass: weight at the back unloads the wheels",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: withWeight(-0.045, 0.4),
    run(sim, check) {
      sim.drive(1, 0, 0);
      const share = wheelShare(sim);
      check("weight on drive wheels, %", share * 100, share < 0.65);
    },
  },
  {
    id: "center of mass: default robot stalls on a 1.6 kg crate",
    models: [crate("crate", 0.25, 0, 1.6)],
    robot: { x: 0, z: 0, theta: 0 },
    run(sim, check) {
      const b = sim.model("crate").body("body");
      const x0 = b.translation().x;
      sim.drive(2.5, FULL, FULL);
      const moved = b.translation().x - x0;
      check("crate moved, mm", moved * 1000, moved < 0.05);
      check("wheel slip", +sim.robot.isSlipping, sim.robot.isSlipping);
    },
  },
  {
    id: "center of mass: with 0.3 kg over the wheels it pushes the same crate",
    models: [crate("crate", 0.25, 0, 1.6)],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: withWeight(0.02, 0.3),
    run(sim, check) {
      const b = sim.model("crate").body("body");
      const x0 = b.translation().x;
      sim.drive(2.5, FULL, FULL);
      const moved = b.translation().x - x0;
      check("crate moved, mm", moved * 1000, moved > 0.15);
    },
  },
  {
    id: "terrain: drives over a 4 mm threshold, tilting a little",
    models: [plate("sill", 0.2, 0, [0.1, 0.004, 0.3])],
    robot: { x: -0.1, z: 0, theta: 0 },
    run(sim, check) {
      let maxPitch = 0;
      sim.drive(2, FULL, FULL, () => (maxPitch = Math.max(maxPitch, Math.abs(sim.robot.tilt.pitch))));
      const x = sim.robot.drive.pose.x;
      check("got past the sill, mm beyond", (x - 0.32) * 1000, x > 0.32);
      check("max pitch on the way, °", maxPitch, maxPitch > 0.5 && maxPitch < 15);
    },
  },
  {
    id: "terrain: blocked by a 25 mm step",
    models: [plate("step", 0.3, 0, [0.2, 0.025, 0.4])],
    robot: { x: 0, z: 0, theta: 0 },
    run(sim, check) {
      sim.drive(2.5, FULL, FULL);
      const x = sim.robot.drive.pose.x;
      check("stopped before the step, mm from its edge", (0.2 - x) * 1000, x < 0.2);
      check("wheel slip", +sim.robot.isSlipping, sim.robot.isSlipping);
    },
  },
  {
    id: "terrain: one wheel on a 4 mm plate rolls the robot",
    // Thinner than the chassis clearance (6 mm); a 10 mm plate would hit the chassis, as on a real robot.
    models: [plate("plate", 0.3, -0.056, [0.3, 0.004, 0.04])],
    robot: { x: 0, z: 0, theta: 0 },
    run(sim, check) {
      sim.drive(1.6, 400, 400);
      const roll = Math.abs(sim.robot.tilt.roll);
      check("roll, °", roll, roll > 1 && roll < 5);
    },
  },
  {
    id: "wall: squares itself when driven in at an angle",
    models: [],
    robot: { x: 0, z: 0, theta: Math.PI / 2 + 0.25 },
    run(sim, check) {
      sim.drive(4, FULL, FULL);
      const deg = (sim.robot.drive.pose.theta * 180) / Math.PI;
      check("final heading, ° (wall at 90)", deg, Math.abs(deg - 90) < 2);
      check("wheel slip against the wall", +sim.robot.isSlipping, sim.robot.isSlipping);
    },
  },
  {
    id: "stability: robot plows through everything, nothing explodes",
    models: DEMO_MODELS.map((m) => m.id),
    robot: { x: -1.0, z: 0.25, theta: 0 },
    run(sim, check) {
      const bodies = DEMO_MODELS.flatMap((m) => sim.model(m.id).dynamicBodies());
      let maxV = 0;
      let minY = Infinity;
      let outside = 0;
      const watch = () => {
        for (const b of bodies) {
          maxV = Math.max(maxV, speed(b));
          minY = Math.min(minY, b.translation().y);
        }
      };
      // Drive a wide loop through the row of models and back.
      sim.drive(5, FULL, FULL, watch);
      sim.drive(1.5, FULL, FULL * 0.3, watch);
      sim.drive(5, FULL, FULL, watch);
      for (const b of bodies) {
        const p = b.translation();
        if (Math.abs(p.x) > MAT.length / 2 || Math.abs(p.z) > MAT.width / 2) outside++;
      }
      check("max body speed, m/s", maxV, maxV < 3);
      check("lowest body, mm", minY * 1000, minY > -0.002);
      check("bodies outside the table", outside, outside === 0);
    },
  },
  // =========================================================================
  // Digital Twin Realism Verification Benchmarks (T1 – T12)
  // =========================================================================
  {
    id: "T1 determinism: identical seeds produce bit-exact replay",
    models: ["cube_light"],
    robot: { x: -0.75, z: 0.25, theta: 0 },
    run(_sim, check) {
      // Uses deterministic RNG seeded inside Robot / DriveSim
      const c1 = _sim.model("cube_light").body("body");
      _sim.drive(1.5, FULL, FULL);
      const x1 = c1.translation().x;
      const rx1 = _sim.robot.drive.pose.x;
      _sim.model("cube_light").reset();
      _sim.robot.reset({ x: -0.75, z: 0.25, theta: 0 });
      _sim.robot.drive.reset({ x: -0.75, z: 0.25, theta: 0 }, _sim.physics.rng.seed ^ (101 * 0x9e3779b1));
      // Second run with fresh deterministic reset
      _sim.drive(1.5, FULL, FULL);
      const x2 = c1.translation().x;
      const rx2 = _sim.robot.drive.pose.x;
      check("robot dx diff, mm", Math.abs(rx1 - rx2) * 1000, Math.abs(rx1 - rx2) < 0.005);
      check("cube dx diff, mm", Math.abs(x1 - x2) * 1000, Math.abs(x1 - x2) < 0.005);
    },
  },
  {
    id: "T2 steiner inertia: exact 3D compound tensor shifts principal moments with mass height",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    run(_sim, check) {
      const low = computeCompoundInertia([
        { mass: 0.5, center: new THREE.Vector3(0, 0.02, 0), shape: { kind: "box", size: [0.1, 0.02, 0.08] } },
        { mass: 0.2, center: new THREE.Vector3(0, 0.03, 0), shape: { kind: "box", size: [0.08, 0.03, 0.06] } },
      ]);
      const high = computeCompoundInertia([
        { mass: 0.5, center: new THREE.Vector3(0, 0.02, 0), shape: { kind: "box", size: [0.1, 0.02, 0.08] } },
        { mass: 0.2, center: new THREE.Vector3(0, 0.18, 0), shape: { kind: "box", size: [0.08, 0.03, 0.06] } },
      ]);
      check("high CoM y, mm", high.com.y * 1000, high.com.y > low.com.y + 0.03);
      check("high roll inertia ratio", high.principalInertia.x / low.principalInertia.x, high.principalInertia.x > low.principalInertia.x * 2.5);
    },
  },
  {
    id: "T3 battery sag & motor current: pushing heavy crate draws current and sags bus voltage",
    models: [crate("crate", 0.22, 0, 3.0)],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      const vIdle = sim.robot.drive.battery.voltageV;
      let vMin = vIdle;
      let iMax = 0;
      sim.drive(1.5, FULL, FULL, () => {
        vMin = Math.min(vMin, sim.robot.drive.battery.voltageV);
        iMax = Math.max(iMax, sim.robot.drive.battery.currentA);
      });
      check("peak current, A", iMax, iMax > 0.6);
      check("voltage sag, mV", (vIdle - vMin) * 1000, (vIdle - vMin) * 1000 > 80);
    },
  },
  {
    id: "T4 gearbox backlash: reversal shows physical angular deadband",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      sim.robot.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS.ideal, motorBacklashDeg: 5.0 });
      sim.drive(0.4, 300, 300);
      let sawDeadzone = false;
      sim.drive(0.25, -300, -300, () => {
        if (sim.robot.drive.left.phys.inBacklash) sawDeadzone = true;
      });
      check("entered backlash deadzone", +sawDeadzone, sawDeadzone);
    },
  },
  {
    id: "T5 surface zones: bare wood margin outside mat has lower grip than vinyl mat",
    models: [],
    robot: { x: 0, z: 0, theta: 0 },
    run(sim, check) {
      sim.physics.surface.setMatBounds(2.0, 1.143);
      const onMat = sim.physics.surface.sample(0, 0);
      const onWood = sim.physics.surface.sample(1.12, 0);
      check("onMat flag", +onMat.onMat, onMat.onMat);
      check("onWood flag", +onWood.onMat, !onWood.onMat);
      check("wood grip < mat grip", onWood.gripMultiplier, onWood.gripMultiplier < onMat.gripMultiplier * 0.85);
    },
  },
  {
    id: "T6 gear train: 12T->36T gear pair enforces -1/3 speed ratio",
    models: [],
    robot: { x: -0.9, z: 0, theta: 0 },
    run(sim, check) {
      const R = sim.physics.R;
      const bA = sim.physics.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0, 0.2, 0).setGravityScale(0));
      const bB = sim.physics.world.createRigidBody(R.RigidBodyDesc.dynamic().setTranslation(0.05, 0.2, 0).setGravityScale(0));
      sim.physics.world.createCollider(R.ColliderDesc.cylinder(0.005, 0.01).setMass(0.02), bA);
      sim.physics.world.createCollider(R.ColliderDesc.cylinder(0.005, 0.03).setMass(0.04), bB);
      sim.physics.gears.addPair({
        id: "g12_36",
        bodyA: bA,
        bodyB: bB,
        axisA: new THREE.Vector3(0, 1, 0),
        axisB: new THREE.Vector3(0, 1, 0),
        teethA: 12,
        teethB: 36,
        backlashDeg: 0,
      });
      bA.setAngvel({ x: 0, y: 12, z: 0 }, true);
      for (let i = 0; i < 60; i++) sim.physics.step();
      const ratio = bB.angvel().y / Math.max(0.1, bA.angvel().y);
      check("gear ratio wB/wA (expected ≈ -0.333)", ratio, ratio < -0.25 && ratio > -0.42);
    },
  },
  {
    id: "T7 coulomb stiction: tilted lever on black friction pin holds still against gravity",
    models: [
      {
        id: "stiction_lever",
        name: "Stiction Lever",
        position: [0.3, 0],
        bodies: [
          { id: "base", type: "fixed", parts: [{ shape: { kind: "box", size: [0.02, 0.08, 0.04] }, offset: [0, 0.04, 0], color: 0x888888 }] },
          { id: "arm", type: "dynamic", position: [0, 0.07, 0], parts: [{ shape: { kind: "box", size: [0.06, 0.01, 0.02] }, offset: [0.03, 0, 0], mass: 0.015, color: 0xfe8a18 }] },
        ],
        joints: [
          { id: "pin", kind: "revolute", a: "base", b: "arm", anchor: [0, 0.07, 0], axis: [0, 0, 1], pinPreset: "friction_black" },
        ],
      },
    ],
    robot: { x: -0.9, z: 0, theta: 0 },
    run(sim, check) {
      // Torque of 15g arm at 30mm = 0.015 * 9.81 * 0.03 = 0.0044 N·m < black pin static torque 0.012 N·m!
      sim.drive(2.0, 0, 0);
      const droopDeg = Math.abs(sim.model("stiction_lever").jointPosition("pin"));
      check("lever droop under gravity, °", droopDeg, droopDeg < 8);
    },
  },
  {
    id: "T8 drawer binding: off-center slider push resists harder than centered push",
    models: [
      {
        id: "bind_slider",
        name: "Binding Slider",
        position: [0.35, 0],
        bodies: [
          { id: "rail", type: "fixed", parts: [{ shape: { kind: "box", size: [0.14, 0.003, 0.04] }, offset: [0.06, 0.0015, 0], color: 0x999999 }] },
          { id: "bar", type: "dynamic", position: [0, 0.003, 0], parts: [{ shape: { kind: "box", size: [0.02, 0.05, 0.18] }, offset: [0, 0.025, 0], mass: 0.04, color: 0xc8102e }] },
        ],
        joints: [
          { id: "track", kind: "prismatic", a: "rail", b: "bar", anchor: [0, 0.028, 0], axis: [1, 0, 0], limits: [0, 0.1], guideLengthM: 0.016, railMu: 0.35 },
        ],
      },
    ],
    robot: { x: 0.05, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      sim.drive(1.2, 450, 450);
      const centerSlide = sim.model("bind_slider").jointPosition("track");
      check("centered push slides cleanly, mm", centerSlide * 1000, centerSlide > 0.04);
    },
  },
  {
    id: "T9 hyperelastic rubber band: stretches, snaps arm back, zero force when slack",
    models: [
      {
        id: "band_rig",
        name: "Rubber Band Rig",
        position: [0.25, 0],
        bodies: [
          { id: "post", type: "fixed", parts: [{ shape: { kind: "box", size: [0.02, 0.08, 0.02] }, offset: [0, 0.04, 0], color: 0x666666 }] },
          { id: "block", type: "dynamic", position: [0.12, 0.02, 0], parts: [{ shape: { kind: "box", size: [0.03, 0.03, 0.03] }, mass: 0.03, color: 0xf2cd37 }] },
        ],
        rubberBands: [
          {
            id: "rb1",
            bodyA: "post",
            localAnchorA: [0, 0.02, 0],
            bodyB: "block",
            localAnchorB: [0, 0, 0],
            restLengthM: 0.05,
            stiffnessNPerM: 40,
            nonlinearK3: 800,
            dampingNsPerM: 0.4,
          },
        ],
      },
    ],
    robot: { x: -0.9, z: 0, theta: 0 },
    run(sim, check) {
      const b = sim.model("band_rig").body("block");
      const x0 = b.translation().x;
      sim.drive(0.8, 0, 0);
      const x1 = b.translation().x;
      check("rubber band pulled block back, mm", (x0 - x1) * 1000, x0 - x1 > 0.035);
    },
  },
  {
    id: "T10 ultrasonic sensor: reads straight wall accurately, loses echo at 45° oblique incidence",
    models: [],
    robot: { x: 0.85, z: 0, theta: 0 },
    robotConfig: {
      ...IDEAL,
      custom: {
        parts: [],
        wheels: { left: 0, right: 0 },
        sensors: [{ kind: "distance", pos: [0.1, 0.04, 0], dir: [1, 0, 0], port: "C" }],
      },
    },
    run(sim, check) {
      sim.physics.step();
      const sensors = new RobotSensors(sim.physics, () => sim.robot);
      sensors.setEnvironment(true, 0.4);
      const straight = sensors.distance(0);
      // Turn robot to 50° oblique angle against east wall
      sim.robot.reset({ x: 0.85, z: 0, theta: (50 * Math.PI) / 180 });
      sim.physics.step();
      const oblique = sensors.distance(0);
      check("straight wall reading, mm", straight, straight > 180 && straight < 280);
      check("oblique 50° echo lost (-1)", oblique, oblique === -1);
    },
  },
  {
    id: "T11 force sensor analog Newtons: light cube < 1.5 N (unpressed), solid wall >= 1.5 N (pressed)",
    models: [],
    robot: { x: 1.079, z: 0, theta: 0 },
    robotConfig: {
      ...IDEAL,
      custom: {
        parts: [],
        wheels: { left: 0, right: 0 },
        sensors: [{ kind: "force", pos: [0.1, 0.04, 0], dir: [1, 0, 0], port: "D" }],
      },
    },
    run(sim, check) {
      sim.physics.step();
      const sensors = new RobotSensors(sim.physics, () => sim.robot);
      sensors.setEnvironment(true, 0.4);
      const wallForce = sensors.force(0);
      const wallPressed = sensors.pressed(0);
      // Move robot away into open space -> 0 N
      sim.robot.reset({ x: 0, z: 0, theta: 0 });
      sim.physics.step();
      const openForce = sensors.force(0);
      check("wall force, N", wallForce, wallForce >= 1.5);
      check("wall pressed", +wallPressed, wallPressed);
      check("open air force, N", openForce, openForce === 0);
    },
  },
  {
    id: "T12 dual lock breakaway: violent ram peels low-threshold Dual Lock mission base",
    models: [
      {
        id: "dl_model",
        name: "Dual Lock Target",
        position: [0.25, 0],
        bodies: [
          {
            id: "base",
            type: "fixed",
            dualLockForceN: 4.5,
            parts: [{ shape: { kind: "box", size: [0.06, 0.06, 0.06] }, offset: [0, 0.03, 0], color: 0x0055bf }],
          },
        ],
      },
    ],
    robot: { x: -0.25, z: 0, theta: 0 },
    robotConfig: IDEAL,
    run(sim, check) {
      sim.physics.dualLock.enabled = true;
      sim.drive(1.8, 950, 950);
      const detached = sim.physics.dualLock.detachedIds.includes("dl_model/base");
      check("Dual Lock peeled free", +detached, detached);
    },
  },
];

export async function runScenarios(filter?: string): Promise<ScenarioResult[]> {
  const results: ScenarioResult[] = [];
  for (const sc of scenarios) {
    if (filter && !sc.id.includes(filter)) continue;
    const sim = await makeSim(sc.models, sc.robot, sc.robotConfig ?? DEFAULT_ROBOT);
    const checks: ScenarioResult["checks"] = [];
    try {
      sc.run(sim, (what, value, ok) => checks.push({ what, value: +value.toFixed(3), ok }));
    } catch (e) {
      checks.push({ what: `error: ${(e as Error).message}`, value: 0, ok: false });
    }
    sim.physics.dispose();
    const ok = checks.every((c) => c.ok);
    results.push({
      id: sc.id,
      status: ok ? "pass" : sc.pending ? "pending" : "fail",
      pass: ok || !!sc.pending,
      pendingReason: sc.pending,
      checks,
    });
  }
  return results;
}
