import fs from "fs";
import path from "path";
import { createServer } from "vite";

// Minimal DOM/storage/fetch stubs for headless Node physics & LEGO parts verification
globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
  key: () => null,
  length: 0,
};
globalThis.fetch = async (url) => {
  const rel = String(url).replace(/^\/+/, "");
  const buf = fs.readFileSync(path.join(process.cwd(), "public", rel));
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(buf.toString("utf8")),
    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
  };
};

const server = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });

try {
  const { runScenarios } = await server.ssrLoadModule("/src/missions/scenarios.ts");
  const { PhysicsWorld, PHYSICS_DT } = await server.ssrLoadModule("/src/physics/PhysicsWorld.ts");
  const { Robot } = await server.ssrLoadModule("/src/robot/Robot.ts");
  const { DEFAULT_ROBOT } = await server.ssrLoadModule("/src/robot/config.ts");
  const { CONDITION_PRESETS, DEFAULT_CONDITIONS, voltageFactor } = await server.ssrLoadModule("/src/physics/conditions.ts");

  const results = await runScenarios();
  let failed = 0;
  for (const r of results) {
    if (!r.pass) {
      failed++;
      console.error("FAIL:", r.id, r.checks.filter((c) => !c.ok));
    }
  }
  console.log(`Core physics scenarios: ${results.length - failed}/${results.length} passed`);

  // Verify tournament realism conditions (battery voltage drop scales robot speed accurately)
  const measureDist = async (batteryPercent) => {
    const physics = await PhysicsWorld.create();
    const robot = new Robot(physics, { ...DEFAULT_ROBOT, slipPercent: 0, wheelNoisePercent: 0, gyroDriftDegPerSec: 0 }, { x: -0.8, z: 0, theta: 0 });
    robot.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS.ideal, batteryPercent });
    for (let i = 0; i < Math.round(1.5 / PHYSICS_DT); i++) {
      robot.drive.left.setSpeed(1000);
      robot.drive.right.setSpeed(1000);
      robot.prePhysics(PHYSICS_DT);
      physics.step();
      robot.postPhysics(PHYSICS_DT);
    }
    const dx = robot.drive.pose.x - -0.8;
    physics.dispose();
    return dx;
  };

  const d100 = await measureDist(100);
  const d50 = await measureDist(50);
  const ratio = d50 / d100;
  const expected = voltageFactor(50) / voltageFactor(100);
  const batteryOk = Math.abs(ratio - expected) < 0.04;
  if (!batteryOk) {
    failed++;
    console.error(`FAIL: battery voltage scaling ratio=${ratio.toFixed(3)}, expected≈${expected.toFixed(3)}`);
  } else {
    console.log(`Battery realism check: 100% -> ${(d100 * 1000).toFixed(0)} mm, 50% -> ${(d50 * 1000).toFixed(0)} mm (ratio ${ratio.toFixed(3)} ≈ ${expected.toFixed(3)}) PASS`);
  }

  // Verify Champion FLL Pro LEGO robot integrity + 195/195 autonomous run (ideal & tournament)
  const { PartLibrary } = await server.ssrLoadModule("/src/parts/PartLibrary.ts");
  const { championDesign } = await server.ssrLoadModule("/src/editor/design.ts");
  const { designToConfig } = await server.ssrLoadModule("/src/editor/designToConfig.ts");
  const { RobotSensors } = await server.ssrLoadModule("/src/robot/Sensors.ts");
  const { ProgramRunner } = await server.ssrLoadModule("/src/program/ProgramRunner.ts");
  const { CHAMPION_PRACTICE_CODE } = await server.ssrLoadModule("/src/program/championProgram.ts");
  const { MissionModel } = await server.ssrLoadModule("/src/missions/MissionModel.ts");
  const { PRACTICE_SEASON } = await server.ssrLoadModule("/src/missions/season.ts");
  const { Scorer } = await server.ssrLoadModule("/src/missions/Scorer.ts");

  await PartLibrary.init();
  const champDesign = championDesign();
  await PartLibrary.loadAll(champDesign.parts.map((p) => p.part));
  const rep = designToConfig(champDesign);
  const designOk = Boolean(rep.config) && rep.errors.length === 0 && rep.warnings.length === 0 && rep.stats.loose === 0;
  if (!designOk) {
    failed++;
    console.error("FAIL: championDesign invalid", { errors: rep.errors, warnings: rep.warnings, loose: rep.stats.loose });
  } else {
    console.log(
      `Champion LEGO design check: ${champDesign.parts.length} parts, ${(rep.stats.mass * 1000).toFixed(0)}g, ${rep.stats.size.map((v) => Math.round(v * 1000)).join("×")}mm, 0 errors, 0 warnings, 0 loose PASS`,
    );
  }

  if (rep.config) {
    for (const presetName of ["ideal", "tournament"]) {
      const physics = await PhysicsWorld.create(2026);
      const models = PRACTICE_SEASON.models.map((def) => new MissionModel(physics, def));
      const startPose = { x: PRACTICE_SEASON.homes.left.x, z: PRACTICE_SEASON.homes.left.z, theta: 0 };
      const robot = new Robot(physics, rep.config, startPose);
      robot.applyConditions({
        ...DEFAULT_CONDITIONS,
        ...CONDITION_PRESETS[presetName],
        launchJitterMm: 0,
        launchJitterDeg: 0,
        seed: 2026,
      });
      const sensors = new RobotSensors(physics, () => robot);
      const runner = new ProgramRunner(() => robot, sensors);
      const scorer = new Scorer(PRACTICE_SEASON, models);

      runner.start(CHAMPION_PRACTICE_CODE);
      await new Promise((r) => setTimeout(r));
      while (runner.running && runner.time < 120) {
        runner.control(PHYSICS_DT);
        robot.prePhysics(PHYSICS_DT);
        physics.step();
        robot.postPhysics(PHYSICS_DT);
        const w = runner.afterStep(PHYSICS_DT);
        if (w) await w;
      }
      for (let i = 0; i < 192; i++) {
        robot.drive.left.setSpeed(0);
        robot.drive.right.setSpeed(0);
        robot.prePhysics(PHYSICS_DT);
        physics.step();
        robot.postPhysics(PHYSICS_DT);
      }
      physics.snapAll();
      const sheet = scorer.score(robot, PRACTICE_SEASON.precisionTokens);
      if (runner.state !== "done" || sheet.total !== sheet.max) {
        failed++;
        console.error(`FAIL: Champion autonomous [${presetName}] state=${runner.state} score=${sheet.total}/${sheet.max}`);
      } else {
        console.log(`Champion autonomous [${presetName}]: ${sheet.total}/${sheet.max} (all 8 missions) in ${runner.time.toFixed(1)}s PASS`);
      }
      physics.dispose();
    }
  }

  // Verify BIOGLOW official 15-mission rulebook (M00 Inspection + M01..M15 + 50pt precision = 520 max)
  const THREE = await import("three");
  const { SeasonDecor } = await server.ssrLoadModule("/src/field/SeasonModels.ts");
  const { BIOGLOW_SEASON } = await server.ssrLoadModule("/src/missions/season.ts");
  {
    const physics = await PhysicsWorld.create(42);
    const bioglowModels = BIOGLOW_SEASON.models.map((def) => new MissionModel(physics, def));
    const decor = new SeasonDecor(new THREE.Scene(), physics);
    await decor.load(BIOGLOW_SEASON.decor);
    let dynCount = 0;
    let totalCols = 0;
    for (const pc of decor.pieces) {
      totalCols += pc.colliders.length;
      if (pc.body.isDynamic()) dynCount++;
    }
    for (let i = 0; i < Math.round(1.0 / PHYSICS_DT); i++) physics.step();
    const m02 = decor.piece("M02", "base");
    const m02Before = { ...m02.body.translation() };
    const robot = new Robot(physics, DEFAULT_ROBOT, { x: m02Before.x - 0.25, z: m02Before.z, theta: 0 });
    for (let i = 0; i < Math.round(1.2 / PHYSICS_DT); i++) {
      robot.drive.left.setSpeed(500);
      robot.drive.right.setSpeed(500);
      robot.prePhysics(PHYSICS_DT);
      physics.step();
      robot.postPhysics(PHYSICS_DT);
    }
    const m02After = m02.body.translation();
    const pushedMm = Math.hypot(m02After.x - m02Before.x, m02After.z - m02Before.z) * 1000;

    // Verify all 15 official BIOGLOW missions + M00 Inspection + Precision(50) score accurately
    const bioglowScorer = new Scorer(BIOGLOW_SEASON, bioglowModels, decor);
    const sheetMid = bioglowScorer.score(robot, BIOGLOW_SEASON.precisionTokens);
    const scoreOf = (sh, id) => sh.missions.find((m) => m.mission.id === id)?.points ?? -1;
    const m00Score = scoreOf(sheetMid, "M00");
    const m02Score = scoreOf(sheetMid, "M02");
    const m10Score = scoreOf(sheetMid, "M10");

    // Verify disconnected sub-assemblies (M04 leaf 1) move independently & score +10 without disturbing katydid
    const m04Parts = ["base", "base#1", "base#2", "base#3"].map((n) => decor.piece("M04", n));
    const m04Before = m04Parts.map((p) => ({ ...p.body.translation() }));
    m04Parts[1].body.applyImpulse({ x: 0.02, y: 0, z: 0 }, true);
    // Also tip M11 Window to the Past hinged root cover down onto the mat
    const m11Cover = bioglowModels.find((m) => m.def.id === "window_past").body("cover");
    m11Cover.applyTorqueImpulse({ x: 0, y: 0, z: -0.008 }, true);
    for (let i = 0; i < 120; i++) physics.step();
    const m04Moved = m04Parts.map((p, i) =>
      Math.hypot(p.body.translation().x - m04Before[i].x, p.body.translation().z - m04Before[i].z) * 1000,
    );
    const splitOk = m04Moved[1] > 40 && m04Moved[0] < 1 && m04Moved[2] < 1 && m04Moved[3] < 1;
    const sheetAfter = bioglowScorer.score(robot, BIOGLOW_SEASON.precisionTokens);
    const m04Score = scoreOf(sheetAfter, "M04");
    const m11Score = scoreOf(sheetAfter, "M11");
    const allMissionsCount = sheetAfter.missions.length;

    const bioglowOk =
      dynCount >= 20 &&
      totalCols < 700 &&
      pushedMm > 50 &&
      splitOk &&
      allMissionsCount === 16 &&
      sheetAfter.max === 520 &&
      sheetAfter.precision.points === 50 &&
      m00Score === 20 &&
      m02Score === 30 &&
      m04Score === 10 &&
      m10Score === 20 &&
      m11Score === 20 &&
      Math.abs(robot.drive.pose.x) < 1.5;
    if (!bioglowOk) {
      failed++;
      console.error(
        `FAIL: BIOGLOW 15-mission rulebook check count=${allMissionsCount} max=${sheetAfter.max} prec=${sheetAfter.precision.points} m00=${m00Score} m02=${m02Score} m04=${m04Score} m10=${m10Score} m11=${m11Score}`,
      );
    } else {
      console.log(
        `BIOGLOW official 15-mission rulebook check: M00+M01..M15 (${sheetAfter.max} max pts, prec=50), M00=20, M02=30, M04=10, M10=20, M11=20 PASS`,
      );
    }
    physics.dispose();
  }

  // Verify Scratch block compiler & real execution of nested C-block program (4x square)
  const { SCRATCH_PRESETS, compileBlocksToJs } = await server.ssrLoadModule("/src/program/blocks.ts");
  {
    for (const preset of SCRATCH_PRESETS) {
      const js = compileBlocksToJs(preset.build());
      // Validate JS syntax for every preset
      new Function("drive", "motor", "hub", "wait", "waitUntil", "time", "print", "colorSensor", "distanceSensor", "forceSensor", "A", "B", "C", "D", "E", "F", `return (async () => {\n${js}\n})();`);
    }
    const squarePreset = SCRATCH_PRESETS.find((p) => p.id === "scratch_square") ?? SCRATCH_PRESETS[1];
    const squareJs = compileBlocksToJs(squarePreset.build());
    const physics = await PhysicsWorld.create(42);
    const robot = new Robot(physics, rep.config ?? DEFAULT_ROBOT, { x: -0.4, z: 0.1, theta: 0 });
    const sensors = new RobotSensors(physics, () => robot);
    const runner = new ProgramRunner(() => robot, sensors);
    runner.start(squareJs);
    await new Promise((r) => setTimeout(r));
    while (runner.running && runner.time < 25) {
      runner.control(PHYSICS_DT);
      robot.prePhysics(PHYSICS_DT);
      physics.step();
      robot.postPhysics(PHYSICS_DT);
      const w = runner.afterStep(PHYSICS_DT);
      if (w) await w;
    }
    const returnErrMm = Math.hypot(robot.drive.pose.x - -0.4, robot.drive.pose.z - 0.1) * 1000;
    const scratchOk = runner.state === "done" && returnErrMm < 60 && Math.abs(robot.drive.heading - 360) < 15;
    if (!scratchOk) {
      failed++;
      console.error(`FAIL: Scratch square execution state=${runner.state} err=${returnErrMm.toFixed(1)}mm yaw=${robot.drive.heading.toFixed(1)}°`);
    } else {
      console.log(
        `Scratch block compiler & execution check: ${SCRATCH_PRESETS.length} presets valid, 4x repeat square closed within ${returnErrMm.toFixed(1)}mm (yaw ${robot.drive.heading.toFixed(1)}°) PASS`,
      );
    }
    physics.dispose();

    // Verify full Practice Season Scratch Autopilot (195/195 directly from Scratch blocks!)
    const practiceScratchPreset = SCRATCH_PRESETS.find((p) => p.id === "scratch_practice_full");
    if (practiceScratchPreset && rep.config) {
      const pSc = await PhysicsWorld.create(2026);
      const mSc = PRACTICE_SEASON.models.map((def) => new MissionModel(pSc, def));
      const rSc = new Robot(pSc, rep.config, { x: PRACTICE_SEASON.homes.left.x, z: PRACTICE_SEASON.homes.left.z, theta: 0 });
      rSc.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS.ideal, launchJitterMm: 0, launchJitterDeg: 0, seed: 2026 });
      const sensSc = new RobotSensors(pSc, () => rSc);
      const runSc = new ProgramRunner(() => rSc, sensSc);
      const scSc = new Scorer(PRACTICE_SEASON, mSc);
      let tracedSteps = 0;
      runSc.onStep = () => tracedSteps++;
      runSc.start(compileBlocksToJs(practiceScratchPreset.build()));
      await new Promise((r) => setTimeout(r));
      while (runSc.running && runSc.time < 120) {
        runSc.control(PHYSICS_DT);
        rSc.prePhysics(PHYSICS_DT);
        pSc.step();
        rSc.postPhysics(PHYSICS_DT);
        const w = runSc.afterStep(PHYSICS_DT);
        if (w) await w;
      }
      for (let i = 0; i < 192; i++) {
        rSc.drive.left.setSpeed(0);
        rSc.drive.right.setSpeed(0);
        rSc.prePhysics(PHYSICS_DT);
        pSc.step();
        rSc.postPhysics(PHYSICS_DT);
      }
      pSc.snapAll();
      const sheetSc = scSc.score(rSc, PRACTICE_SEASON.precisionTokens);
      if (runSc.state !== "done" || sheetSc.total !== sheetSc.max || tracedSteps < 40) {
        failed++;
        console.error(`FAIL: Scratch Practice full autopilot state=${runSc.state} score=${sheetSc.total}/${sheetSc.max} steps=${tracedSteps}`);
      } else {
        console.log(`Scratch Practice full autopilot: ${sheetSc.total}/${sheetSc.max} in ${runSc.time.toFixed(1)}s (${tracedSteps} live-traced blocks) PASS`);
      }
      pSc.dispose();
    }

    // Verify full BIOGLOW Season Scratch Autopilot (high score + live block tracing!)
    const bioglowScratchPreset = SCRATCH_PRESETS.find((p) => p.id === "scratch_bioglow_full");
    if (bioglowScratchPreset && rep.config) {
      const pBg = await PhysicsWorld.create(2026);
      const mBg = BIOGLOW_SEASON.models.map((def) => new MissionModel(pBg, def));
      const dBg = new SeasonDecor(new THREE.Scene(), pBg);
      await dBg.load(BIOGLOW_SEASON.decor);
      const rBg = new Robot(pBg, rep.config, { x: BIOGLOW_SEASON.homes.left.x, z: BIOGLOW_SEASON.homes.left.z, theta: 0 });
      rBg.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS.ideal, launchJitterMm: 0, launchJitterDeg: 0, seed: 2026 });
      const sensBg = new RobotSensors(pBg, () => rBg);
      const runBg = new ProgramRunner(() => rBg, sensBg);
      const scBg = new Scorer(BIOGLOW_SEASON, mBg, dBg);
      let tracedBg = 0;
      runBg.onStep = () => tracedBg++;
      runBg.start(compileBlocksToJs(bioglowScratchPreset.build()));
      await new Promise((r) => setTimeout(r));
      while (runBg.running && runBg.time < 145) {
        runBg.control(PHYSICS_DT);
        rBg.prePhysics(PHYSICS_DT);
        pBg.step();
        rBg.postPhysics(PHYSICS_DT);
        const w = runBg.afterStep(PHYSICS_DT);
        if (w) await w;
      }
      for (let i = 0; i < 192; i++) {
        rBg.drive.left.setSpeed(0);
        rBg.drive.right.setSpeed(0);
        rBg.prePhysics(PHYSICS_DT);
        pBg.step();
        rBg.postPhysics(PHYSICS_DT);
      }
      pBg.snapAll();
      const sheetBg = scBg.score(rBg, BIOGLOW_SEASON.precisionTokens);
      if (runBg.state !== "done" || sheetBg.total < 300 || tracedBg < 40) {
        failed++;
        console.error(`FAIL: Scratch BIOGLOW full autopilot state=${runBg.state} score=${sheetBg.total}/${sheetBg.max} steps=${tracedBg}`);
      } else {
        const cleared = sheetBg.missions.filter((m) => m.points > 0).length;
        console.log(
          `Scratch BIOGLOW full autopilot: ${sheetBg.total}/${sheetBg.max} (${cleared}/${sheetBg.missions.length} missions) in ${runBg.time.toFixed(1)}s (${tracedBg} live-traced blocks) PASS`,
        );
      }
      pBg.dispose();
    }

    // Tuned BIOGLOW route (wide scoop, tournament conditions): far above the scratch autopilot and inside 2:30.
    {
      const { bioglowDesign } = await server.ssrLoadModule("/src/editor/design.ts");
      const { buildBioglowRouteCode, BIOGLOW_ROUTE_START } = await server.ssrLoadModule("/src/program/bioglowRoute.ts");
      const wide = bioglowDesign();
      await PartLibrary.loadAll(wide.parts.map((p) => p.part));
      const wrep = designToConfig(wide);
      const results = [];
      for (const seed of [1, 3]) {
        const pR = await PhysicsWorld.create(seed);
        const mR = BIOGLOW_SEASON.models.map((def) => new MissionModel(pR, def));
        const dR = new SeasonDecor(new THREE.Scene(), pR);
        await dR.load(BIOGLOW_SEASON.decor);
        const rR = new Robot(pR, wrep.config, BIOGLOW_ROUTE_START);
        rR.applyConditions({ ...DEFAULT_CONDITIONS, ...CONDITION_PRESETS.tournament, launchJitterMm: 0, launchJitterDeg: 0, seed });
        const runR = new ProgramRunner(() => rR, new RobotSensors(pR, () => rR));
        const scR = new Scorer(BIOGLOW_SEASON, mR, dR);
        pR.snapAll();
        runR.start(buildBioglowRouteCode());
        await new Promise((r) => setTimeout(r));
        while (runR.running && runR.time < 150) {
          runR.control(PHYSICS_DT);
          rR.prePhysics(PHYSICS_DT);
          pR.step();
          rR.postPhysics(PHYSICS_DT);
          const w = runR.afterStep(PHYSICS_DT);
          if (w) await w;
        }
        const finished = runR.state === "done";
        for (let i = 0; i < 192; i++) {
          rR.drive.left.setSpeed(0);
          rR.drive.right.setSpeed(0);
          rR.prePhysics(PHYSICS_DT);
          pR.step();
          rR.postPhysics(PHYSICS_DT);
        }
        pR.snapAll();
        results.push({ seed, finished, time: runR.time, total: scR.score(rR, BIOGLOW_SEASON.precisionTokens).total });
        pR.dispose();
      }
      if (!wrep.config || results.some((r) => !r.finished || r.total < 250)) {
        failed++;
        console.error("FAIL: BIOGLOW tuned route", JSON.stringify(results));
      } else {
        console.log(`BIOGLOW tuned route [tournament]: ${results.map((r) => `seed ${r.seed} ${r.total}/520 in ${r.time.toFixed(0)}s`).join(", ")} PASS`);
      }
    }
  }

  // Verify Limit-Surface Coulomb–Stribeck pushing physics (static breakaway, 3-cube train zero-clip, eccentric pivot)
  {
    const { MissionModel } = await server.ssrLoadModule("/src/missions/MissionModel.ts");
    // 1) Static breakaway mu_s ≈ 0.50 on matte vinyl mat
    const p1 = await PhysicsWorld.create(42);
    const blk = new MissionModel(p1, {
      id: "blk",
      name: "Block",
      position: [0, 0],
      bodies: [
        {
          id: "b",
          type: "dynamic",
          position: [0, 0.025, 0],
          parts: [{ shape: { kind: "box", size: [0.08, 0.05, 0.08] }, mass: 0.2, color: 0x228833, material: "lego_abs_matte" }],
        },
      ],
    });
    for (let i = 0; i < 60; i++) p1.step();
    const b1 = blk.body("b");
    let breakN = 0;
    for (let fN = 0.2; fN <= 1.3; fN += 0.05) {
      b1.setLinvel({ x: 0, y: 0, z: 0 }, true);
      const x0 = b1.translation().x;
      for (let k = 0; k < 24; k++) {
        b1.applyImpulse({ x: fN * PHYSICS_DT, y: 0, z: 0 }, true);
        p1.step();
      }
      if (!breakN && (b1.translation().x - x0) * 1000 > 2.0) breakN = fN;
    }
    const muStaticEff = breakN / (0.2 * 9.81);
    p1.dispose();

    // 2) 3-cube train push (zero interpenetration) + eccentric corner pivot on 240mm bar
    const p2 = await PhysicsWorld.create(42);
    const cubes = [0, 1, 2].map(
      (i) =>
        new MissionModel(p2, {
          id: "c" + i,
          name: "Cube",
          position: [i * 0.075, 0],
          bodies: [
            {
              id: "b",
              type: "dynamic",
              position: [0, 0.025, 0],
              parts: [{ shape: { kind: "box", size: [0.05, 0.05, 0.05] }, mass: 0.06, color: 0x0055bf, material: "lego_abs_matte" }],
            },
          ],
        }),
    );
    const bar = new MissionModel(p2, {
      id: "bar",
      name: "Bar",
      position: [0, -0.35],
      bodies: [
        {
          id: "b",
          type: "dynamic",
          position: [0, 0.025, 0],
          parts: [{ shape: { kind: "box", size: [0.04, 0.05, 0.24] }, mass: 0.12, color: 0xcc2222, material: "lego_abs_matte" }],
        },
      ],
    });
    for (let i = 0; i < 60; i++) p2.step();
    const rTrain = new Robot(p2, DEFAULT_ROBOT, { x: -0.2, z: 0, theta: 0 });
    const rEdge = new Robot(p2, DEFAULT_ROBOT, { x: -0.22, z: -0.35 + 0.175, theta: 0 });
    for (let i = 0; i < Math.round(1.0 / PHYSICS_DT); i++) {
      rTrain.drive.left.setSpeed(440);
      rTrain.drive.right.setSpeed(440);
      rEdge.drive.left.setSpeed(420);
      rEdge.drive.right.setSpeed(420);
      rTrain.prePhysics(PHYSICS_DT);
      rEdge.prePhysics(PHYSICS_DT);
      p2.step();
      rTrain.postPhysics(PHYSICS_DT);
      rEdge.postPhysics(PHYSICS_DT);
    }
    const xs = cubes.map((c) => c.body("b").translation().x * 1000);
    const minGapMm = Math.min(xs[1] - xs[0] - 50, xs[2] - xs[1] - 50);
    const qBar = bar.body("b").rotation();
    const barYawDeg = Math.abs((Math.atan2(2 * (qBar.w * qBar.y + qBar.x * qBar.z), 1 - 2 * (qBar.y * qBar.y + qBar.z * qBar.z)) * 180) / Math.PI);
    p2.dispose();

    const pushOk = muStaticEff >= 0.42 && muStaticEff <= 0.62 && xs[2] > 210 && minGapMm > -1.5 && barYawDeg > 12;
    if (!pushOk) {
      failed++;
      console.error(
        `FAIL: realistic pushing check mu_s=${muStaticEff.toFixed(2)} trainEnd=${xs[2].toFixed(0)}mm gap=${minGapMm.toFixed(1)}mm edgeYaw=${barYawDeg.toFixed(1)}°`,
      );
    } else {
      console.log(
        `Realistic pushing physics check: breakaway mu_s=${muStaticEff.toFixed(2)}, 3-cube train gap=${minGapMm.toFixed(1)}mm, edge-push pivot=${barYawDeg.toFixed(1)}° PASS`,
      );
    }
  }

  if (failed > 0) process.exitCode = 1;
} finally {
  await server.close();
  process.exit(process.exitCode ?? 0);
}
