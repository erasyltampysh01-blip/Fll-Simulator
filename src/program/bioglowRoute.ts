// BIOGLOW route for the Pulsar scoop robot (wide bucket 40490), tuned in tools/bio_run.mjs.
// Starts backed against the south wall at (-680, 483.5) facing north. Averages ~315/520
// under tournament conditions in about 80-100 s.
import { compileBlocksToJs, createBlock } from "./blocks";

export const BIOGLOW_ROUTE_START = { x: -0.68, z: 0.4835, theta: Math.PI / 2 };

const ROUTE_BODY = `const PUSHA = 380
const PUSH06 = 470
const DEG = Math.PI / 180
const REAR = 88                 // wheel axle -> rear bumper, mm
const WALL_X = 1181, WALL_Z = 571.5
let X = 0, Z = 0, B = 0         // odometry (mm) and yaw bias: heading = hub.yaw() + B
let SPEED = 320
const norm = (a) => ((a + 180) % 360 + 360) % 360 - 180
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const head = () => norm(hub.yaw() + B)
const setPose = (x, z, h) => { X = x; Z = z; B = h - hub.yaw() }

const turnTo = async (deg, rate = 170) => {
  for (let i = 0; i < 3; i++) {
    const e = norm(deg - head())
    if (Math.abs(e) < 0.8) return
    await drive.turn(e, Math.abs(e) < 6 ? 60 : rate)
  }
}

// Straight move holding an absolute heading, odometry integrated every step.
const go = async (dist, o = {}) => {
  const speed = o.speed ?? SPEED
  const hold = o.heading ?? head()
  const sgn = Math.sign(dist), target = Math.abs(dist)
  let done = 0, last = drive.distance(), v = 80, still = 0
  while (done < target - 1) {
    const rem = target - done
    v = Math.min(speed, v + 25, Math.sqrt(2 * 900 * rem) + 35)
    const err = norm(hold - head())
    drive.drive(sgn * v, clamp(err * 7, -140, 140))
    await wait(12)
    const d = drive.distance(), step = d - last
    last = d
    done += Math.abs(step)
    const h = head() * DEG
    X += step * Math.cos(h); Z += step * Math.sin(h)
    still = Math.abs(step) < 0.25 ? still + 12 : 0
    if (still > (o.stall ?? 600)) break
  }
  drive.stop()
}

const goTo = async (x, z, o = {}) => {
  const dx = x - X, dz = z - Z, d = Math.hypot(dx, dz)
  if (d < 4) return
  let h = Math.atan2(dz, dx) / DEG
  if (o.back) h = norm(h + 180)
  await turnTo(h, o.rate)
  await go(o.back ? -d : d, { ...o, heading: h })
}

// Back squarely into a wall: heading and one coordinate become exact.
const square = async (heading, ms = 1000) => {
  await turnTo(heading)
  drive.drive(-170)
  await wait(ms)
  drive.stop()
  await wait(100)
  B = heading - hub.yaw()
  const h = norm(heading)
  if (h === 0) X = -WALL_X + REAR
  else if (h === 180 || h === -180) X = WALL_X - REAR
  else if (h === 90) Z = -WALL_Z + REAR
  else if (h === -90) Z = WALL_Z - REAR
}

// Re-localise on a face straight ahead (a wall, or a model that has not moved).
const SENSOR_FWD = 36
const faceSync = async (axis, face, sign, gate = 120) => {
  await wait(60)
  const d = distanceSensor(F).distance()
  const est = face - sign * (d + SENSOR_FWD)
  const cur = axis === "x" ? X : Z
  if (d > 70 && d < 2000 && Math.abs(est - cur) < gate) { if (axis === "x") X = est; else Z = est }
}
const syncW = async (w) => {
  const F = { north: ["z", -WALL_Z, -1, -90], south: ["z", WALL_Z, 1, 90], west: ["x", -WALL_X, -1, 180], east: ["x", WALL_X, 1, 0] }[w]
  await turnTo(F[3])
  await faceSync(F[0], F[1], F[2], 360)
}
hub.resetYaw(); setPose(-680, 483.5, -90)

// M13: keystone in the scoop, north past the spider, turn east, push it into the Forest Elder
await goTo(-680, -120)
await faceSync("z", -472, -1)
await goTo(-680, -205)
await turnTo(0, 200)
await go(1420, { heading: 0 })   // stops just short of the Forest Elder
await go(-90)

// re-localise: west wall (x) and south wall (z)
await turnTo(180)
await faceSync("x", -1181, -1, 150)
await turnTo(90)
await faceSync("z", 571.5, 1, 150)
// M12 Forest Elder: push the tree and its cane north
await goTo(760, 40)
await goTo(990, 40)
await turnTo(-90)
await go(240, { heading: -90 })
await go(-120)
// M11 dock trees (base#1) + M06 ants: one push west along the north wall
await goTo(1070, -60)
await turnTo(90)
await go(-340, { heading: 90 })  // reverse north beside the dock
await square(90, 700)           // rear against the north wall
await turnTo(180)
await goTo(990, -498)
await turnTo(180)
await go(PUSH06, { heading: 180 })
await go(-640, { heading: 180, stall: 300 })   // reverse to the east wall along the cleared lane
await square(180, 500)

// M09 research platform: push it west from the east side
await goTo(760, -497)
await goTo(700, -420)
await goTo(640, -58)
await turnTo(0)
await faceSync("x", 1181, 1, 150)
await turnTo(180)
await go(300, { heading: 180 })
await go(-230)

await goTo(550, 475)
await goTo(115, 470)
await goTo(-180, 425)
await goTo(-290, 475)
await goTo(-495, 475)
await goTo(-790, 455)
await syncW("west")
await syncW("south")
await syncW("west")

// M02 + M03: Взрывающиеся семена и Камень (обход паука)
await goTo(-790, 46)
await goTo(-620, 46)
await goTo(-170, 46)
await goTo(-690, 46, { back: true })
await syncW("west")
await goTo(-690, -85)
await motor.runToPosition(C, -35, 500)
await goTo(-925, -85)
await motor.runToPosition(C, 0, 500)
await goTo(-690, -85, { back: true })
// M04: Счастливые листья (кузнечик на месте!)
await goTo(-690, -445)
await goTo(-950, -445)
await goTo(-690, -445, { back: true })
await goTo(-690, -505)
await goTo(-950, -505)
await goTo(-780, -468, { back: true })

// M05 + M07 + M08 + M11: Северная магистраль леса
await goTo(-495, -468)
await goTo(-255, -446)
await goTo(-390, -320, { back: true })
await goTo(-220, -320)
await syncW("north")
await goTo(-165, -472)
await goTo(75, -472)
await goTo(100, -340)
await motor.runToPosition(C, -35, 500)
await goTo(330, -340)
await motor.runToPosition(C, 0, 500)
`;

/** Navigation prelude (odometry helpers) without the per-block trace hooks and the start-pose line. */
function navPrelude(): string {
  const full = compileBlocksToJs({
    version: 1,
    name: "route",
    blocks: [createBlock("nav_init", { x: 0, z: 0, yaw: 0 })],
  });
  return full
    .split("\n")
    .filter((l) => !l.includes("__step") && !l.includes("hub.resetYaw(); _rx"))
    .join("\n");
}

export function buildBioglowRouteCode(): string {
  return (
    "// ★ Автопилот BIOGLOW (ковш 40490): keystone, восток, запад\n" +
    navPrelude() +
    "\nhub.resetYaw(); _rx=0; _rz=0; _yawBias=0\ndrive.settings({ speed: 300, turnRate: 150, useGyro: true })\n" +
    ROUTE_BODY
  );
}
