// Headless BIOGLOW route tester (no browser).
//   node tools/bio_run.mjs [--seeds 1,2,3] [--segs keystone,east,...] [--start -680,483.5,-90]
//                          [--set PUSH06=470] [--old] [--max 160] [--prog tools/dev_program.txt]
// Runs the route from tools/dev_program.txt with the patched scoop (40490) under tournament
// conditions and prints per-mission points for every seed.
import fs from "fs";
import path from "path";
import { createServer } from "vite";

globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {}, clear() {}, key: () => null, length: 0 };
globalThis.fetch = async (url) => {
  const buf = fs.readFileSync(path.join(process.cwd(), "public", String(url).replace(/^\/+/, "")));
  return { ok: true, status: 200, json: async () => JSON.parse(buf.toString("utf8")), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
};

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf("--" + k); return i < 0 ? d : args[i + 1]; };
const seeds = opt("seeds", "1,2,3").split(",").map(Number);
const segs = opt("segs", "keystone,east,m09,seeds34,west1,west2").split(",");
const start = opt("start", "-680,483.5,-90").split(",").map(Number);
const maxT = Number(opt("max", 160));
const progFile = opt("prog", "tools/dev_program.txt");
const cond = opt("cond", "tournament");
const sets = args.flatMap((a, i) => (args[i - 1] === "--set" ? [a] : []));
const verbose = args.includes("--v");

const server = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
try {
  const THREE = await import("three");
  const L = (p) => server.ssrLoadModule(p);
  const { PhysicsWorld, PHYSICS_DT } = await L("/src/physics/PhysicsWorld.ts");
  const { Robot } = await L("/src/robot/Robot.ts");
  const { CONDITION_PRESETS, DEFAULT_CONDITIONS } = await L("/src/physics/conditions.ts");
  const { MissionModel } = await L("/src/missions/MissionModel.ts");
  const { Scorer } = await L("/src/missions/Scorer.ts");
  const { SeasonDecor } = await L("/src/field/SeasonModels.ts");
  const { BIOGLOW_SEASON } = await L("/src/missions/season.ts");
  const { ProgramRunner } = await L("/src/program/ProgramRunner.ts");
  const { RobotSensors } = await L("/src/robot/Sensors.ts");
  const { championDesign } = await L("/src/editor/design.ts");
  const { designToConfig } = await L("/src/editor/designToConfig.ts");
  const { PartLibrary } = await L("/src/parts/PartLibrary.ts");
  const B = await L("/src/program/blocks.ts");

  // Scoop: swap the two red forks for the wide bucket part 40490 (see ПРОДОЛЖИТЬ.md).
  const SRC = args.includes("--src");
  let design = SRC ? (await L("/src/editor/design.ts")).bioglowDesign() : championDesign();
  if (!SRC && !args.includes("--old-scoop")) {
    design = { ...design, parts: design.parts.map((p) => (p.part === "32316" && p.color === 4 ? { ...p, part: "40490", pos: [140, p.pos[1], p.pos[2]] } : p)) };
  }
  await PartLibrary.init();
  await PartLibrary.loadAll([...new Set(design.parts.map((p) => p.part))]);
  const rep = designToConfig(design);
  if (!rep.config) throw new Error("design invalid: " + JSON.stringify(rep.errors));

  // Navigation prelude produced by the block compiler, minus the per-step trace hooks.
  const full = B.compileBlocksToJs({ version: 1, name: "x", blocks: [B.createBlock("nav_init", { x: 0, z: 0, yaw: 0 })] });
  const pre = full.split("\n").filter((l) => !l.includes("__step") && !l.includes("hub.resetYaw(); _rx")).join("\n");

  const txt = fs.readFileSync(progFile, "utf8");
  const S = {};
  for (const part of txt.split(/^### /m).slice(1)) { const i = part.indexOf("\n"); S[part.slice(0, i).trim()] = part.slice(i + 1); }
  let lib = S.lib;
  for (const s of sets) { const [k, v] = s.split("="); lib = lib.replace(new RegExp(`(const ${k} = )window\\.__${k} \\?\\? \\d+`), `$1${v}`); }
  // debug helpers need the browser: stub them
  lib = lib.replace(/^const tp = .*$/m, "const tp = () => globalThis.__truth() + ' O ' + Math.round(X) + ',' + Math.round(Z) + ',' + Math.round(head())");
  lib = lib.replace(/window\.__\w+ \?\? (\d+)/g, "$1");
  const first = segs[0].startsWith("start") ? segs.shift() : "start";
  const body = segs.map((n) => S[n] + `\nprint('@${n}', tp(), Math.round(time()/100)/10)\n`).join("\n");
  const code = pre + "\nhub.resetYaw(); _rx=0; _rz=0; _yawBias=0\ndrive.settings({ speed: 300, turnRate: 150, useGyro: true })\n" + lib + S[first] + "\n" + body;

  let runCode = code;
  if (args.includes("--old")) {
    const P = (await L("/src/program/blocks.ts")).SCRATCH_PRESETS.find((p) => p.id === "scratch_bioglow_full");
    runCode = B.compileBlocksToJs(P.build());
  }
  if (SRC) runCode = (await L("/src/program/bioglowRoute.ts")).buildBioglowRouteCode();
  const totals = [];
  for (const seed of seeds) {
    const physics = await PhysicsWorld.create(seed);
    const models = BIOGLOW_SEASON.models.map((def) => new MissionModel(physics, def));
    const decor = new SeasonDecor(new THREE.Scene(), physics);
    await decor.load(BIOGLOW_SEASON.decor);
    const h = BIOGLOW_SEASON.homes.left;
    const robot = new Robot(physics, rep.config, args.includes("--home") ? { x: h.x, z: h.z, theta: 0 } : { x: start[0] / 1000, z: start[1] / 1000, theta: (-start[2] * Math.PI) / 180 });
    robot.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS[cond], launchJitterMm: 0, launchJitterDeg: 0, seed });
    globalThis.__truth = () => { const p = robot.drive.pose; const q = robot.body.rotation(); const fx = 1 - 2 * (q.y * q.y + q.z * q.z), fz = 2 * (q.x * q.z - q.w * q.y); return "T " + Math.round(p.x * 1000) + "," + Math.round(p.z * 1000) + "," + Math.round((Math.atan2(fz, fx) * 180) / Math.PI); };
    const sens = new RobotSensors(physics, () => robot);
    const runner = new ProgramRunner(() => robot, sens);
    const scorer = new Scorer(BIOGLOW_SEASON, models, decor);
    physics.snapAll();
    runner.start(runCode);
    await new Promise((r) => setTimeout(r));
    let lastP = 0, wall0 = Date.now();
    while (runner.running && runner.time < maxT) {
      if (args.includes("--progress") && runner.time - lastP >= 5) { lastP = runner.time; console.error("t=" + runner.time.toFixed(0), "wall=" + ((Date.now() - wall0) / 1000).toFixed(0)); }
      runner.control(PHYSICS_DT); robot.prePhysics(PHYSICS_DT); physics.step(); robot.postPhysics(PHYSICS_DT);
      const w = runner.afterStep(PHYSICS_DT); if (w) await w;
    }
    if (runner.running) runner.stop();
    for (let i = 0; i < 192; i++) { robot.drive.left.setSpeed(0); robot.drive.right.setSpeed(0); robot.prePhysics(PHYSICS_DT); physics.step(); robot.postPhysics(PHYSICS_DT); }
    physics.snapAll();
    const sh = scorer.score(robot, BIOGLOW_SEASON.precisionTokens);
    totals.push(sh.total);
    if (args.includes("--all")) console.log(sh.missions.map((m) => m.mission.id + ":" + m.points + "/" + m.mission.items.reduce((a, i) => a + i.points, 0)).join(" "));
    console.log(`seed ${seed}: ${sh.total} in ${runner.time.toFixed(0)}s [${runner.state}] ` + sh.missions.filter((m) => m.points > 0).map((m) => m.mission.id + ":" + m.points).join(" "));
    if (args.includes("--near")) {
      const rp = robot.drive.pose;
      const near = [];
      for (const pc of decor.pieces) { const t = pc.body.translation(); const d = Math.hypot(t.x - rp.x, t.z - rp.z); if (d < 0.45) near.push(`${pc.model}/${pc.name} (${Math.round(t.x * 1000)},${Math.round(t.z * 1000)}) moved ${Math.round(Math.hypot(t.x - pc.start.x, t.z - pc.start.z) * 1000)}mm d=${Math.round(d * 1000)}`); }
      for (const m of models) { const o = new THREE.Box3().setFromObject(m.object).getCenter(new THREE.Vector3()); const d = Math.hypot(o.x - rp.x, o.z - rp.z); if (d < 0.45) near.push(`model ${m.def.id} (${Math.round(o.x * 1000)},${Math.round(o.z * 1000)}) d=${Math.round(d * 1000)}`); }
      console.log("NEAR robot", Math.round(rp.x * 1000), Math.round(rp.z * 1000), "\n  " + near.join("\n  "));
    }
    if (args.includes("--items")) for (const m of sh.missions) console.log(m.mission.id, m.mission.ru, m.blockedByEquipment ? "[BLOCKED]" : "", m.disqualified ? "[DQ]" : "", m.items.map((i) => (i.met ? "✓" : "·") + i.item.id + ":" + i.item.points).join(" "));
    if (verbose || runner.state === "error") console.log(runner.log.map((l) => l.text).join("\n"));
    physics.dispose();
  }
  console.log("mean", (totals.reduce((a, b) => a + b, 0) / totals.length).toFixed(0), "min", Math.min(...totals), "max", Math.max(...totals));
} finally {
  await server.close();
  process.exit(0);
}
