import { createServer } from "vite";

// Minimal DOM/storage stub for headless Node physics verification
globalThis.localStorage ??= {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
  clear: () => {},
  key: () => null,
  length: 0,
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

  if (failed > 0) process.exitCode = 1;
} finally {
  await server.close();
}
