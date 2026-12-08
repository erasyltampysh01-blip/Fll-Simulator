import { createBlock, type BlockProgram, type ScratchBlock } from "./blocks";

const banner = (label: string): ScratchBlock => createBlock("mission_banner", { label });
const settings = (speed: number, turnRate = 150, gyro: "on" | "off" = "on"): ScratchBlock =>
  createBlock("drive_settings", { speed, turnRate, gyro });
const init = (x: number, z: number, yaw = 0): ScratchBlock => createBlock("nav_init", { x, z, yaw });
const go = (x: number, z: number, dir: "fwd" | "back" = "fwd"): ScratchBlock =>
  createBlock("nav_goto", { x, z, dir });
const turnTo = (deg: number): ScratchBlock => createBlock("nav_turn_to", { deg });
const sync = (wall: "north" | "south" | "east" | "west", port = "F"): ScratchBlock =>
  createBlock("nav_sync_wall", { wall, port });
const move = (dist: number): ScratchBlock =>
  createBlock("move_straight", { dir: dist < 0 ? "back" : "fwd", dist: Math.abs(dist) });
const armPos = (port: "C" | "D", pos: number, speed = 500): ScratchBlock =>
  createBlock("motor_pos", { port, pos, speed });
const pause = (sec: number): ScratchBlock => createBlock("wait_sec", { sec });
const log = (text: string): ScratchBlock => createBlock("print_text", { text });

/**
 * Full 8-mission autonomous Scratch program for PRACTICE_SEASON (Pulsar-FLL Pro).
 * Uses closed-loop gyro + odometry + ultrasonic wall sync + active Port C arm.
 */
export function buildPracticeFullScratch(): BlockProgram {
  return {
    version: 1,
    name: "★ Автопилот: Тренировочное поле (195/195)",
    blocks: [
      banner("Старт и калибровка гироскопа"),
      init(-981, 271.5, 0),
      settings(290, 150, "on"),

      banner("M04: Синий груз → Рынок"),
      go(-760, 420),
      go(315, 450),
      move(-140),

      banner("M04: Красный груз (обход M07) → Рынок"),
      go(-760, 320, "back"),
      sync("west"),
      go(-770, 105),
      go(-540, 145),
      go(-260, 340),
      go(260, 425),
      move(-150),

      banner("M04: Жёлтый груз → Рынок"),
      go(-560, 260, "back"),
      sync("west"),
      go(-560, -15),
      go(-410, 20),
      go(-260, 300),
      go(255, 415),
      move(-160),

      banner("M05: Валим башню активной рукой C"),
      go(-220, 220, "back"),
      sync("west"),
      go(-120, 60),
      settings(380, 150, "on"),
      armPos("C", -30, 500),
      go(-120, -210),
      armPos("C", 0, 500),
      settings(290, 150, "on"),
      move(-100),

      banner("M01: Опускаем рычаг"),
      go(-500, -150),
      sync("west"),
      go(-500, -340),
      sync("north"),
      go(-490, -440),
      go(-318, -440),
      move(-150),

      banner("M02: Открываем ворота ≥ 60°"),
      go(-460, -280),
      sync("west"),
      go(20, -280),
      go(20, -440),
      go(395, -440),

      banner("M03: Проворачиваем вертушку на 180°"),
      sync("east"),
      sync("north"),
      go(430, -275),
      go(725, -275),
      sync("east"),
      go(675, -275),
      go(675, -45),
      go(760, -45),

      banner("M06: Захват ролика и доставка в лунку"),
      sync("east"),
      sync("north"),
      go(760, 0),
      go(380, 0),
      go(380, -110),
      sync("north"),
      go(-20, -110),
      sync("west"),
      sync("north"),
      go(-20, -45),
      settings(130, 80, "on"),
      go(175, 38),
      turnTo(0),
      go(590, 40),
      pause(0.15),
      move(-150),

      banner("M08: Финишная стоянка целиком"),
      settings(300, 150, "on"),
      go(360, 240),
      sync("east"),
      go(-300, 240),
      sync("west"),
      sync("south"),
      go(-300, 460),
      turnTo(0),
      log("ФИНИШ! Тренировочное поле пройдено!"),
    ],
  };
}

/**
 * Full 15-mission autonomous Scratch program for BIOGLOW_SEASON (Pulsar-FLL Pro).
 * Starts in Left Launch Area (-804, 372), preserves fragile habitats M10 (spider & snail)
 * and M04 katydid, clears M00..M15 via closed-loop gyro + odometry + ultrasonic wall sync
 * and active motorized arms (Ports C & D).
 */
export function buildBioglowFullScratch(): BlockProgram {
  return {
    version: 1,
    name: "★ Автопилот BIOGLOW (Все миссии)",
    blocks: [
      banner("M00: Старт BIOGLOW из левой базы"),
      init(-804, 372, 0),
      settings(235, 140, "on"),

      banner("M14: Доставка 4 семян в станцию M12 (точное ведение)"),
      // Seed 1 (-440, 340) -> M12 (-64, -46) (gentle 235 mm/s prevents bouncing!)
      go(-555, 435),
      go(-190, 95),
      move(-110),
      // Seed 2 (-220, 200) -> M12 (-64, -46)
      go(-285, 275),
      go(-160, 105),
      move(-110),
      // Seed 3 (220, 200) -> M12 (-64, -46)
      go(180, 285),
      go(275, 255),
      go(55, 65),
      move(-120),
      // Seed 4 (440, 120) -> M12 (-64, -46) (well north of snail 540, 240)
      go(330, 110),
      go(515, 68),
      go(95, 25),
      move(-110),
      // Speed up for main mission run & transit to wide-open Right Launch Area
      settings(300, 155, "on"),
      go(240, 65),
      go(765, 65),
      go(775, 425),
      sync("east"),
      sync("south"),

      banner("M09 + M12 + M06: Восточный сектор (свежая калибровка!)"),
      // North along x=775 (235mm east of snail_habitat 540, 240 — completely safe!)
      go(775, -57),
      // M09 Research Platform (421, -57): push WEST >= 16cm, back out clear (noEquipment)
      go(205, -57),
      go(740, -57, "back"),
      // M12 Forest Elder M10 (901, -183) & M10/base#1 (977, -248), back out clear (noEquipment)
      go(730, -245),
      go(1010, -248),
      go(715, -215, "back"),
      // M06 Leafcutter Ants (542, -457): push WEST >= 20cm for full +40!
      go(715, -455),
      go(270, -455),
      // Pull out cleanly south-east to open corridor (avoiding M11 & snail!) and re-sync in Right Launch!
      go(695, -310, "back"),
      go(745, 410),
      sync("east"),
      sync("south"),
      sync("east"),

      banner("M15 + M01: Док «Город» и Дрон → калибровка в левой базе"),
      go(550, 475),
      go(115, 470),
      go(-180, 425),
      go(-290, 490),
      go(-520, 490),
      // Exit into wide-open Left Launch Area (clears M01 noEquipment + resets odometry!)
      go(-830, 455),
      sync("west"),
      sync("south"),
      sync("west"),

      banner("M02 + M03: Взрывающиеся семена и Камень (обход паука)"),
      // North along x=-790 (230mm clear of spider_habitat -560, 250!)
      go(-790, 46),
      go(-620, 46),
      go(-170, 46),
      go(-690, 46, "back"),
      sync("west"),
      // M03 Flip the Rock (-897, -86) with active Port C arm
      go(-690, -85),
      armPos("C", -35, 500),
      go(-925, -85),
      armPos("C", 0, 500),
      go(-690, -85, "back"),

      banner("M04: Счастливые листья (кузнечик на месте!)"),
      go(-690, -445),
      go(-950, -445),
      go(-690, -445, "back"),
      go(-690, -505),
      go(-950, -505),
      go(-780, -468, "back"),

      banner("M05 + M07 + M08 + M11: Северная магистраль леса"),
      // M05 Stretching Roots (-683, -474): push EAST >= 16cm parallel to north wall!
      go(-495, -468),
      // M07 Giant Mushroom (-401, -446): push EAST >= 10cm, back clear (noEquipment)
      go(-255, -446),
      go(-390, -320, "back"),
      // Open-north calibration before M08 & M11!
      go(-220, -320),
      sync("north"),
      // M08 Tangled Tree (-52, -487): push EAST parallel to north wall
      go(-165, -472),
      go(75, -472),
      // M11 Window to the Past (220, -340) with active Port C arm
      go(100, -340),
      armPos("C", -35, 500),
      go(330, -340),
      armPos("C", 0, 500),

      log("ФИНИШ BIOGLOW! Весь маршрут и миссии пройдены!"),
    ],
  };
}
