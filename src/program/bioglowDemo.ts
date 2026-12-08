/**
 * Short, reliable BIOGLOW demo for `bioglowDemoDesign()`: M03 Flip the Rock,
 * then M05 Reaching Roots, then M08 Tangled.
 * Start: left launch area, x = -905, z = 491 mm (rear against the south wall),
 * facing north.
 */
export const BIOGLOW_DEMO_START = { x: -0.905, z: 0.491, theta: Math.PI / 2 };

export const BIOGLOW_DEMO_CODE = `// ★ BIOGLOW демо: M03 «Перевернуть камень» + M05 «Тянущиеся корни» + M08 «Опутанное дерево»
// Робот: «★ BIOGLOW демо» (без нижних вил, на моторе C стрела 15L).
// Старт: левая зона запуска, x = -905 мм, задом к южной стене, лицом на север.
//
// Как это работает (как в официальном видео): кончик стрелы опускается к южной
// грани камня, потом мотор C резко поднимает стрелу. Кончик поддевает камень
// снизу и толкает вверх-вперёд, камень перекатывается на север, флажок падает.
// Модель стоит прямо к северу от зоны запуска, поворачивать не нужно.
//
// M05: рычаг корня лежит на юг (рогом вниз). Робот подъезжает с юга между M04
// и M05, стрела лежит горизонтально под красной ручкой рычага. Мотор C резко
// поднимает стрелу: рычаг перелетает через верх и ложится на север (выдвинут).
//
// M08: лиана стоит у дерева на своей нижней планке. Робот подъезжает с юга
// (проходит под платформой), стрела чуть выше горизонтали ложится на угол
// лианы, мотор C прижимает её, робот отъезжает назад и тянет лиану за собой:
// она опрокидывается через край планки и ложится на коврик.

const DEG = Math.PI / 180
const SPEED = 300
const norm = (a) => ((a + 180) % 360 + 360) % 360 - 180
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

// Поворот на месте к курсу deg (0 = на север, 90 = на восток)
const turnTo = async (deg) => {
  const err = norm(deg - hub.yaw())
  if (Math.abs(err) > 1) await drive.turn(err)
}

// Прямо с удержанием курса по гироскопу (o.head, по умолчанию 0 = курс на старте)
const go = async (dist, o = {}) => {
  const speed = o.speed ?? SPEED
  const head = o.head ?? 0
  const sgn = Math.sign(dist), target = Math.abs(dist)
  let done = 0, last = drive.distance(), v = 80
  while (done < target - 1) {
    const rem = target - done
    v = Math.min(speed, v + 25, Math.sqrt(2 * 900 * rem) + 35)
    const err = norm(head - hub.yaw())
    drive.drive(sgn * v, clamp(err * 7, -140, 140))
    await wait(12)
    const d = drive.distance()
    done += Math.abs(d - last)
    last = d
  }
  drive.stop()
}

hub.resetYaw()

// 1. Опустить стрелу: кончик у самого коврика
await motor.runForDegrees(C, 34, 300)

// 2. Подъехать: ось колёс в 58 мм к югу от центра модели M03
await go(433)
await wait(200)

// 3. Рывком поднять стрелу и чуть дожать вперёд: камень переворачивается
motor.runForDegrees(C, -74, 600)
await wait(150)
await go(25, { speed: 80 })
await wait(1200)
print("M03: камень перевёрнут, флажок опущен")

// 4. M05: отъехать от камня, стрелу горизонтально
await go(-50)
await motor.runForDegrees(C, 40, 300)

// 5. Направо до x = -721 мм (стрела точно под ручкой рычага), потом на север
await turnTo(90)
await go(184, { head: 90 })
await turnTo(0)
await go(418)
await wait(300)

// 6. Рывком вверх: рычаг перелетает на север
await motor.runForDegrees(C, -100, 1000)
await wait(1500)
print("M05: корень выдвинут")

// 7. Отъехать, чтобы робот не касался модели
await go(-200)

// 8. M08: стрела на 10° выше горизонтали (позиции мотора C считаются от
// старта, 0 = горизонталь), направо до x ≈ -332 мм
await motor.runToPosition(C, -10, 400)
await turnTo(90)
await go(380, { head: 90 })
await turnTo(0)

// 9. На север под платформу: стрела проходит над углом лианы
await go(240)

// 10. Прижать стрелу и отъехать: лиана падает на коврик
motor.runToPosition(C, 30, 150)
await wait(600)
await go(-150)
await wait(1500)
print("M08: лиана на коврике")

// 11. Отъехать от лежащей лианы
await go(-100)
print("Демо закончено!")
`;
