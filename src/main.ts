import * as THREE from "three";
import { buildField } from "./field/Field";
import { MAT } from "./field/dimensions";
import { PhysicsWorld } from "./physics/PhysicsWorld";
import { MissionModel } from "./missions/MissionModel";
import { DEMO_MODELS } from "./missions/demoModels";
import { DEFAULT_ROBOT, type RobotConfig } from "./robot/config";
import { Robot } from "./robot/Robot";
import { KeyboardDriver } from "./robot/KeyboardDriver";
import { CameraRig } from "./ui/CameraRig";
import { Hud } from "./ui/Hud";
import { CollisionView } from "./ui/CollisionView";
import { setLang, getLang } from "./i18n";
import { Editor } from "./editor/Editor";
import { designToConfig } from "./editor/designToConfig";
import { starterDesign } from "./editor/design";
import { PartLibrary } from "./parts/PartLibrary";
import type { AppMode } from "./ui/Hud";

async function start() {
  setLang(getLang());
  const canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1d2128);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444455, 1.4));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(0.8, 2.5, 1.2);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -1.5, right: 1.5, top: 1, bottom: -1, near: 0.5, far: 5 });
  scene.add(sun);

  buildField(scene);
  const physics = await PhysicsWorld.create();

  // Start in the left launch area, facing east.
  const startPose = { x: -MAT.length / 2 + 0.2, z: MAT.width / 2 - 0.3, theta: 0 };
  await PartLibrary.init().catch((e) => console.warn("parts catalog:", e));
  const stage = document.querySelector<HTMLElement>("#stage")!;
  const app = document.querySelector<HTMLElement>("#app")!;
  let mode: AppMode = "sim";
  let robot: Robot;

  const editor = new Editor(canvas, stage, {
    onTest: (cfg) => {
      setRobot(cfg);
      fieldDesign = editor.designKey();
      setMode("sim");
    },
  });

  /**
   * The field robot is the one built from LEGO parts: the editor's robot when it can
   * drive, else the starter robot. The plain box robot is only a last resort
   * (parts catalog missing).
   */
  async function legoConfig(): Promise<RobotConfig | null> {
    if (!PartLibrary.catalog) return null;
    try {
      const cfg = editor.currentConfig();
      if (cfg) {
        await editor.loadPartsForDesign();
        return cfg;
      }
      const starter = starterDesign();
      await PartLibrary.loadAll(starter.parts.map((p) => p.part));
      return designToConfig(starter).config;
    } catch (e) {
      console.warn("robot parts:", e);
      return null;
    }
  }
  /** Editor design the field robot was last built from. */
  let fieldDesign = editor.designKey();
  robot = new Robot(physics, (await legoConfig()) ?? DEFAULT_ROBOT, startPose);
  scene.add(robot.object);

  const models = DEMO_MODELS.map((def) => new MissionModel(physics, def));
  for (const m of models) scene.add(m.object);

  if (import.meta.env.DEV) {
    Object.assign(window, {
      __sim: {
        get robot() {
          return robot;
        },
        editor,
        physics,
        models,
        runScenarios: async (filter?: string) => (await import("./missions/scenarios")).runScenarios(filter),
      },
    });
  }

  const collisions = new CollisionView(scene, physics);
  const rig = new CameraRig(canvas);
  const keyboard = new KeyboardDriver();

  function setRobot(cfg: RobotConfig) {
    // Build the new robot before removing the old one, so Rapier doesn't hand the
    // new body the slot of a body removed in the same frame.
    const old = robot;
    robot = new Robot(physics, cfg, startPose);
    old.dispose();
    scene.add(robot.object);
    resetAll();
  }

  function setMode(m: AppMode) {
    if (m === mode) return;
    mode = m;
    app.classList.toggle("editing", m === "editor");
    editor.setActive(m === "editor");
    keyboard.enabled = m === "sim";
    rig.controls.enabled = m === "sim" && rig.mode !== "follow";
    hud.refresh();
    if (m === "sim") last = performance.now();
    // Back on the field: bring the robot up to date with the editor.
    if (m === "sim" && editor.designKey() !== fieldDesign) {
      fieldDesign = editor.designKey();
      const cfg = editor.currentConfig();
      if (cfg) void editor.loadPartsForDesign().then(() => mode === "sim" && setRobot(cfg));
    }
  }

  const resetAll = () => {
    robot.reset();
    for (const m of models) m.reset();
    physics.snapAll();
  };
  const hud = new Hud(
    document.querySelector("#topbar")!,
    document.querySelector("#telemetry")!,
    document.querySelector("#hint")!,
    {
      onReset: resetAll,
      onCamera: (m) => rig.setMode(m),
      cameraMode: () => rig.mode,
      onToggleCollisions: () => collisions.toggle(),
      collisionsOn: () => collisions.enabled,
      onMode: (m) => setMode(m),
      mode: () => mode,
    },
  );
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).tagName === "INPUT" || mode !== "sim") return;
    if (e.code === "KeyR") resetAll();
    if (e.code === "KeyC") rig.cycle();
    if (e.code === "KeyP") collisions.toggle();
  });

  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    rig.resize(w, h);
    editor.resize(w, h);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  document.querySelector("#loading")!.classList.add("hidden");

  // Fixed-step simulation, decoupled from frame rate; rendering interpolates between steps.
  let last = performance.now();
  const loop = (now: number) => {
    const frame = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (mode === "editor") {
      editor.frame();
      renderer.render(editor.scene, editor.camera);
      requestAnimationFrame(loop);
      return;
    }
    physics.advance(
      frame,
      (dt) => {
        keyboard.apply(robot.drive, robot.cfg.maxMotorSpeed);
        robot.prePhysics(dt);
      },
      (dt) => robot.postPhysics(dt),
    );
    robot.syncWheels();
    const f = new THREE.Vector3(1, 0, 0).applyQuaternion(robot.object.quaternion);
    rig.update({ x: robot.object.position.x, z: robot.object.position.z, theta: Math.atan2(-f.z, f.x) });
    collisions.update();
    hud.update(robot);
    renderer.render(scene, rig.camera);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

start().catch((err) => {
  console.error(err);
  document.querySelector("#loading")!.textContent = "Ошибка загрузки: " + err.message;
});
