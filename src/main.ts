import * as THREE from "three";
import { buildField } from "./field/Field";
import { MAT } from "./field/dimensions";
import { PhysicsWorld, PHYSICS_DT } from "./physics/PhysicsWorld";
import { MissionModel } from "./missions/MissionModel";
import { BIOGLOW_SEASON } from "./missions/season";
import { Match } from "./missions/Match";
import { MatchPanel } from "./ui/MatchPanel";
import { DEFAULT_ROBOT, type RobotConfig } from "./robot/config";
import { Robot } from "./robot/Robot";
import { ArmKeys, KeyboardDriver } from "./robot/KeyboardDriver";
import { CameraRig } from "./ui/CameraRig";
import { Hud } from "./ui/Hud";
import { Dock } from "./ui/Dock";
import { SeasonDecor } from "./field/SeasonModels";
import { CollisionView } from "./ui/CollisionView";
import { setLang, getLang } from "./i18n";
import { Editor } from "./editor/Editor";
import { designToConfig } from "./editor/designToConfig";
import { starterDesign } from "./editor/design";
import { PartLibrary } from "./parts/PartLibrary";
import { RobotSensors } from "./robot/Sensors";
import { ProgramRunner } from "./program/ProgramRunner";
import { ProgramPanel } from "./ui/ProgramPanel";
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

  const season = BIOGLOW_SEASON;
  buildField(scene, season);
  const physics = await PhysicsWorld.create();
  // The mission models stream in after the field is up; the robot can push them around.
  const decor = new SeasonDecor(scene, physics);
  if (season.decor) void decor.load(season.decor);

  // Start in the left launch area, facing east (the match panel can switch homes).
  let startPose = { x: season.homes.left.x, z: MAT.width / 2 - 0.3, theta: 0 };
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
  robot.addTo(scene);

  const models = season.models.map((def) => new MissionModel(physics, def));
  for (const m of models) scene.add(m.object);

  /** A test drives the physics itself (runProgram): the render loop only draws. */
  let headless = false;
  const sensors = new RobotSensors(physics, () => robot);
  const runner = new ProgramRunner(() => robot, sensors);
  const program = new ProgramPanel(stage, runner, sensors, () => robot, {
    onRun: (code) => {
      if (match.state === "ended") return;
      if (match.running) {
        // In a match the field stays as it is; the robot must stand in home.
        if (match.canLaunch()) runner.start(code);
        return;
      }
      // Practice: every run starts from the launch area with the models in place.
      resetAll();
      runner.start(code);
    },
    onStop: () => runner.stop(),
  });

  const match = new Match(season, models, {
    robot: () => robot,
    placeRobot: (pose) => {
      startPose = pose;
      robot.startPose = pose;
      robot.reset(pose);
      physics.snapAll();
    },
    stopProgram: () => runner.stop(),
    resetField: () => {
      for (const m of models) m.reset();
      decor.reset();
      physics.snapAll();
    },
  });
  const matchPanel = new MatchPanel(stage, match, { onPractice: () => resetAll() });

  if (import.meta.env.DEV) {
    Object.assign(window, {
      __sim: {
        get robot() {
          return robot;
        },
        editor,
        get rig() {
          return rig;
        },
        physics,
        models,
        decor,
        runner,
        match,
        setRobot: (cfg: RobotConfig) => setRobot(cfg),
        designToConfig,
        sensors,
        program,
        /** Run a program as fast as possible, without the render loop (tests). */
        runProgram: async (code: string, maxSeconds = 30) => {
          headless = true;
          try {
            if (!match.running) resetAll();
            runner.start(code);
            // Let the program run up to its first await (or fail right away).
            await new Promise((r) => setTimeout(r));
            while (runner.running && runner.time < maxSeconds) {
              beforeStep(PHYSICS_DT);
              physics.step();
              robot.postPhysics(PHYSICS_DT);
              match.tick(PHYSICS_DT);
              const wait = runner.afterStep(PHYSICS_DT);
              if (wait) await wait;
            }
            if (runner.running) runner.stop();
            physics.snapAll();
            const p = robot.drive.pose;
            return {
              state: runner.state,
              time: +runner.time.toFixed(3),
              log: runner.log.map((l) => l.text),
              x: Math.round(p.x * 1000),
              y: Math.round(-p.z * 1000),
              yaw: +robot.drive.heading.toFixed(2),
            };
          } finally {
            headless = false;
          }
        },
        runScenarios: async (filter?: string) => (await import("./missions/scenarios")).runScenarios(filter),
      },
    });
  }

  const collisions = new CollisionView(scene, physics);
  const rig = new CameraRig(canvas);
  const keyboard = new KeyboardDriver();
  const armKeys = new ArmKeys();

  function setRobot(cfg: RobotConfig) {
    // Build the new robot before removing the old one, so Rapier doesn't hand the
    // new body the slot of a body removed in the same frame.
    const old = robot;
    robot = new Robot(physics, cfg, startPose);
    old.dispose();
    robot.addTo(scene);
    resetAll();
  }

  function setMode(m: AppMode) {
    if (m === mode) return;
    mode = m;
    app.classList.toggle("editing", m === "editor");
    editor.setActive(m === "editor");
    if (m === "editor") runner.stop();
    keyboard.enabled = armKeys.enabled = m === "sim";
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

  const dock = new Dock(app, stage, match, matchPanel, program, runner);

  const resetAll = () => {
    runner.stop();
    robot.reset();
    for (const m of models) m.reset();
    decor.reset();
    physics.snapAll();
  };
  const hud = new Hud(
    document.querySelector("#topbar")!,
    document.querySelector("#telemetry")!,
    document.querySelector("#hint")!,
    {
      onReset: () => (match.running ? match.returnHome() : resetAll()),
      onCamera: (m) => rig.setMode(m),
      cameraMode: () => rig.mode,
      onToggleCollisions: () => collisions.toggle(),
      collisionsOn: () => collisions.enabled,
      onMode: (m) => setMode(m),
      onToggleProgram: () => dock.toggle("program"),
      onToggleMatch: () => dock.toggle("match"),
      onToggleClean: () => dock.toggleClean(),
      matchOn: () => dock.isOpen("match"),
      programOn: () => dock.isOpen("program"),
      cleanOn: () => dock.clean,
      mode: () => mode,
    },
  );
  window.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || mode !== "sim") return;
    if (e.code === "Escape") runner.stop();
    if (e.code === "KeyR") {
      if (match.running) match.returnHome();
      else if (match.state === "practice") resetAll();
    }
    if (e.code === "KeyC") rig.cycle();
    if (e.code === "KeyP") collisions.toggle();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "Digit1") dock.toggle("match");
    if (e.code === "Digit2") dock.toggle("program");
    if (e.code === "KeyH") dock.toggleClean();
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
  // While a program runs, stepping is async: the program reacts between steps.
  let last = performance.now();
  let busy = false;
  let owed = 0;
  const beforeStep = (dt: number) => {
    if (runner.running) runner.control(dt);
    else if (match.state === "practice") {
      keyboard.apply(robot.drive, robot.cfg.maxMotorSpeed);
      armKeys.apply(robot.arms);
    }
    robot.prePhysics(dt);
  };
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const frame = Math.min((now - last) / 1000, 0.25);
    last = now;
    if (mode === "editor") {
      editor.frame();
      renderer.render(editor.scene, editor.camera);
      return;
    }
    owed = Math.min(owed + frame, 0.25);
    if (headless) owed = 0;
    else if (!busy) {
      const f = owed;
      owed = 0;
      if (runner.running) {
        busy = true;
        physics
          .advanceAsync(f, beforeStep, (dt) => {
            robot.postPhysics(dt);
            match.tick(dt);
            return runner.afterStep(dt);
          })
          .catch((e) => console.error(e))
          .finally(() => (busy = false));
      } else {
        physics.advance(f, beforeStep, (dt) => {
          robot.postPhysics(dt);
          match.tick(dt);
        });
      }
    }
    robot.syncWheels();
    const fw = new THREE.Vector3(1, 0, 0).applyQuaternion(robot.object.quaternion);
    rig.update({ x: robot.object.position.x, z: robot.object.position.z, theta: Math.atan2(-fw.z, fw.x) });
    collisions.update();
    hud.update(robot);
    program.frame();
    matchPanel.frame();
    dock.frame();
    renderer.render(scene, rig.camera);
  };
  requestAnimationFrame(loop);
}

start().catch((err) => {
  console.error(err);
  document.querySelector("#loading")!.textContent = "Ошибка загрузки: " + err.message;
});
