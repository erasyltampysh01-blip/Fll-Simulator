import type { ModelDef } from "./types";

/**
 * Generic test models covering the mechanics seen in Robot Game missions:
 * loose pieces, rolling, tipping, hinges, a two-position lever, a spinner and a
 * spring-loaded slider. They are replaced by the season's models on day 4,
 * and their scenario tests (scenarios.ts) keep guarding the physics.
 */

const RED = 0xc8102e;
const GREEN = 0x237841;
const BLUE = 0x0055bf;
const YELLOW = 0xf2cd37;
const GREY = 0x9ba19d;
const DARK = 0x3e3c39;
const WHITE = 0xf4f4f4;
const ORANGE = 0xfe8a18;

const cube = (id: string, name: string, x: number, z: number, mass: number, color: number): ModelDef => ({
  id,
  name,
  position: [x, z],
  bodies: [{ id: "body", type: "dynamic", position: [0, 0.03, 0], parts: [{ shape: { kind: "box", size: [0.06, 0.06, 0.06] }, mass, color }] }],
});

export const DEMO_MODELS: ModelDef[] = [
  cube("cube_light", "Лёгкий кубик, 50 г", -0.5, 0.25, 0.05, RED),
  cube("cube_medium", "Кубик, 300 г", -0.3, 0.25, 0.3, GREEN),
  cube("cube_blue", "Кубик, 100 г", -0.1, 0.25, 0.1, BLUE),

  {
    // Too heavy for the robot (needs ~12 N to slide, tires give ~8 N). Looks different
    // on purpose and stands out of the cubes' row, so it is never pushed by accident.
    id: "crate_heavy",
    name: "Тяжёлый ящик, 3 кг",
    position: [-0.5, 0.0],
    bodies: [
      {
        id: "body",
        type: "dynamic",
        position: [0, 0.04, 0],
        parts: [
          { shape: { kind: "box", size: [0.08, 0.08, 0.08] }, mass: 2.95, color: DARK },
          { shape: { kind: "box", size: [0.084, 0.008, 0.084] }, offset: [0, 0.044, 0], mass: 0.05, color: YELLOW },
        ],
      },
    ],
  },

  {
    id: "roller",
    name: "Ролик (катится)",
    position: [0.15, 0.25],
    bodies: [
      {
        id: "body",
        type: "dynamic",
        position: [0, 0.025, 0],
        angularDamping: 0.3,
        parts: [{ shape: { kind: "cylinder", radius: 0.025, height: 0.06 }, rotation: [90, 0, 0], mass: 0.06, color: YELLOW }],
      },
    ],
  },

  {
    id: "tower",
    name: "Стойка (опрокидывается)",
    position: [0.45, 0.25],
    bodies: [
      {
        id: "body",
        type: "dynamic",
        // Tips when pushed if μ·h > b/2 (h: push height, b: base width). With a 24 mm base
        // and the robot pushing up to 96 mm high it tips clearly. A wide or top-heavy
        // tower pushed low slides instead, exactly as a real one does.
        parts: [
          { shape: { kind: "box", size: [0.024, 0.13, 0.024] }, offset: [0, 0.065, 0], mass: 0.04, color: WHITE },
          { shape: { kind: "box", size: [0.03, 0.012, 0.03] }, offset: [0, 0.136, 0], mass: 0.006, color: RED },
        ],
      },
    ],
  },

  {
    id: "lever",
    name: "Рычаг (два положения)",
    position: [0.8, 0.25],
    bodies: [
      { id: "base", type: "fixed", parts: [{ shape: { kind: "box", size: [0.03, 0.03, 0.08] }, offset: [0.015, 0.015, 0], color: GREY }] },
      {
        id: "arm",
        type: "dynamic",
        position: [0, 0.03, 0],
        // Center of mass slightly behind the pivot: the arm leans back on its stop until pushed over.
        parts: [{ shape: { kind: "box", size: [0.015, 0.13, 0.05] }, offset: [-0.004, 0.065, 0], mass: 0.03, color: ORANGE }],
      },
    ],
    joints: [{ id: "hinge", kind: "revolute", a: "base", b: "arm", anchor: [0, 0.03, 0], axis: [0, 0, 1], limits: [-95, 5], friction: 0.3 }],
  },

  {
    id: "door",
    name: "Дверь на петле",
    position: [0.8, -0.25],
    bodies: [
      { id: "post", type: "fixed", parts: [{ shape: { kind: "box", size: [0.03, 0.12, 0.03] }, offset: [0, 0.06, 0], color: GREY }] },
      {
        id: "panel",
        type: "dynamic",
        parts: [{ shape: { kind: "box", size: [0.012, 0.1, 0.15] }, offset: [0, 0.06, 0.09], mass: 0.06, color: BLUE }],
      },
    ],
    joints: [{ id: "hinge", kind: "revolute", a: "post", b: "panel", anchor: [0, 0.06, 0], axis: [0, 1, 0], limits: [0, 100], friction: 1.5 }],
  },

  {
    id: "spinner",
    name: "Вертушка",
    position: [0.2, -0.3],
    bodies: [
      { id: "pillar", type: "fixed", parts: [{ shape: { kind: "cylinder", radius: 0.012, height: 0.09 }, offset: [0, 0.045, 0], color: DARK }] },
      {
        id: "rotor",
        type: "dynamic",
        parts: [
          { shape: { kind: "cylinder", radius: 0.018, height: 0.04 }, offset: [0, 0.05, 0], mass: 0.01, color: YELLOW },
          { shape: { kind: "box", size: [0.012, 0.04, 0.11] }, offset: [0, 0.05, 0.065], mass: 0.04, color: GREEN },
          { shape: { kind: "box", size: [0.012, 0.04, 0.11] }, offset: [0, 0.05, -0.065], mass: 0.04, color: GREEN },
        ],
      },
    ],
    joints: [{ id: "axle", kind: "revolute", a: "pillar", b: "rotor", anchor: [0, 0.05, 0], axis: [0, 1, 0], friction: 1 }],
  },

  {
    id: "slider",
    name: "Толкатель на пружине",
    position: [-0.6, -0.25],
    bodies: [
      // Thin rail: the robot (6 mm clearance) drives over it with 3 mm to spare.
      { id: "rail", type: "fixed", parts: [{ shape: { kind: "box", size: [0.18, 0.003, 0.06] }, offset: [0.07, 0.0015, 0], color: GREY }] },
      {
        id: "plunger",
        type: "dynamic",
        position: [0, 0.003, 0],
        parts: [{ shape: { kind: "box", size: [0.06, 0.05, 0.04] }, offset: [0, 0.025, 0], mass: 0.05, color: RED }],
      },
    ],
    joints: [
      {
        id: "track",
        kind: "prismatic",
        a: "rail",
        b: "plunger",
        anchor: [0, 0.028, 0],
        axis: [1, 0, 0],
        limits: [0, 0.08],
        spring: { target: 0, stiffness: 150, damping: 15 },
      },
    ],
  },

  {
    id: "wedge",
    name: "Клин (произвольная форма)",
    position: [-0.15, -0.2],
    bodies: [
      {
        id: "body",
        type: "dynamic",
        parts: [
          {
            shape: {
              kind: "hull",
              points: [
                [-0.04, 0, -0.03], [0.04, 0, -0.03], [-0.04, 0.04, -0.03],
                [-0.04, 0, 0.03], [0.04, 0, 0.03], [-0.04, 0.04, 0.03],
              ],
            },
            mass: 0.08,
            color: YELLOW,
          },
        ],
      },
    ],
  },
];
