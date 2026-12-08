/**
 * Short, reliable BIOGLOW demo for `bioglowDemoDesign()`: two missions in about
 * 25 s (M13 dock trees, M06 ants). Start: x = -680, z = 483.5 mm,
 * facing north (south wall behind the robot).
 */
export const BIOGLOW_DEMO_START = { x: -0.68, z: 0.4835, theta: Math.PI / 2 };

export const BIOGLOW_DEMO_CODE = `// ★ BIOGLOW демо: 2 миссии (M13 и M06) примерно за 25 секунд
// Робот: «★ BIOGLOW демо». Старт: x = -680 мм, у южной стены, лицом на север.
// Гироскоп + одометрия, сверка по стенам ультразвуком (порт F).

const DEG = Math.PI / 180
const REAR = 88                  // от оси колёс до заднего бампера, мм
const WALL_X = 1181, WALL_Z = 571.5
const SENSOR_FWD = 36            // УЗ-датчик впереди оси колёс, мм
const SPEED = 320
let X = 0, Z = 0, B = 0          // где робот думает, что он есть (мм), и поправка курса

const norm = (a) => ((a + 180) % 360 + 360) % 360 - 180
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const head = () => norm(hub.yaw() + B)
const setPose = (x, z, h) => { X = x; Z = z; B = h - hub.yaw() }

// Повернуть на абсолютный курс (0 восток, 90 юг, -90 север, 180 запад)
const turnTo = async (deg, rate = 170) => {
  for (let i = 0; i < 3; i++) {
    const e = norm(deg - head())
    if (Math.abs(e) < 0.8) return
    await drive.turn(e, Math.abs(e) < 6 ? 60 : rate)
  }
}

// Прямо с удержанием курса; координаты считаются на каждом шаге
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
    if (still > (o.stall ?? 600)) break   // упёрлись: дальше не толкаем
  }
  drive.stop()
}

// Доехать в точку (x, z)
const goTo = async (x, z, o = {}) => {
  const dx = x - X, dz = z - Z, d = Math.hypot(dx, dz)
  if (d < 4) return
  let h = Math.atan2(dz, dx) / DEG
  if (o.back) h = norm(h + 180)
  await turnTo(h, o.rate)
  await go(o.back ? -d : d, { ...o, heading: h })
}

// Прижаться задом к стене: курс и одна координата становятся точными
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

// Уточнить координату по стене (или неподвижной модели) прямо впереди
const faceSync = async (axis, face, sign, gate = 120) => {
  await wait(60)
  const d = distanceSensor(F).distance()
  const est = face - sign * (d + SENSOR_FWD)
  const cur = axis === "x" ? X : Z
  if (d > 30 && d < 2000 && Math.abs(est - cur) < gate) { if (axis === "x") X = est; else Z = est }
}

// ── Старт ──
hub.resetYaw()
setPose(-680, 483.5, -90)

// ── Проезд: на север мимо паука, потом на восток (камень в ковше) ──
await goTo(-680, -120)
await faceSync("z", -472, -1)
await goTo(-680, -205)
await turnTo(0, 200)
await go(1420, { heading: 0 })
await go(-90)

// ── Сверка по западной и южной стенам ──
await turnTo(180)
await faceSync("x", -1181, -1, 150)
await turnTo(90)
await faceSync("z", 571.5, 1, 150)

// ── M13 док: задом на север вдоль дока, деревья на платформе поднимаются ──
await goTo(760, 40)
await goTo(1070, 40)
await turnTo(90)
await go(-440, { heading: 90 })
await square(90, 700)
print("M13 готово")

// ── M06 муравьи: толчок на запад вдоль северной стены ──
await turnTo(180)
await goTo(990, -498)
await turnTo(180)
await go(470, { heading: 180 })
await go(-60, { heading: 180 })   // отъехать: робот не должен касаться моделей
print("M06 готово. Демо закончено!")
`;
