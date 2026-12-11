import * as THREE from "three";
import { applyCustomMatFile, applySeasonMat, buildField } from "./field/Field";
import { PhysicsWorld, PHYSICS_DT } from "./physics/PhysicsWorld";
import {
  jitterLaunchPose,
  loadConditions,
  sanitizeConditions,
  saveConditions,
  type SimConditions,
} from "./physics/conditions";
import { MissionModel } from "./missions/MissionModel";
import { BIOGLOW_SEASON, SEASONS, type SeasonDef } from "./missions/season";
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
import { bioglowDemoDesign, championDesign, parseDesign, type RobotDesign } from "./editor/design";
import { BIOGLOW_DEMO_CODE, BIOGLOW_DEMO_START } from "./program/bioglowDemo";
import { PartLibrary } from "./parts/PartLibrary";
import { RobotSensors } from "./robot/Sensors";
import { ProgramRunner } from "./program/ProgramRunner";
import { ProgramPanel, type BatchTestReport, type HubProgramStore } from "./ui/ProgramPanel";
import { MatRuler, TrajectoryTrail, type TrailSample } from "./ui/FieldTools";
import { LabPanel } from "./ui/LabPanel";
import type { AppMode } from "./ui/Hud";
import { PhysicsOverlay } from "./ui/PhysicsOverlay";
import { PhysicsAudio } from "./audio/PhysicsAudio";
import { ReplayRecorder } from "./ui/ReplayRecorder";
import { SeededRNG } from "./physics/rng";
import { MAT } from "./field/dimensions";
import { applyStudioEnvironmentToEditor, setupStudioLighting } from "./ui/StudioLighting";
import { AdaptiveResolution } from "./ui/AdaptiveResolution";

const SEASON_STORAGE_KEY = "fll.season.v1";

interface ProjectBundle {
  kind: "fll-project";
  version: 1;
  seasonId: string;
  conditions: SimConditions;
  side: "left" | "right";
  customPose: { x: number; z: number; theta: number } | null;
  robot: RobotDesign;
  programs: HubProgramStore;
}

/** Boots the simulator engine into the DOM that <App /> rendered. Resolves once loading is done. */
export async function start() {
  setLang(getLang());
  const canvas = document.querySelector<HTMLCanvasElement>("#scene")!;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  const scene = new THREE.Scene();
  const studio = setupStudioLighting(renderer, scene);

  let conditions: SimConditions = loadConditions();
  const savedSeasonId = localStorage.getItem(SEASON_STORAGE_KEY);
  let season: SeasonDef = SEASONS.find((s) => s.id === savedSeasonId) ?? BIOGLOW_SEASON;

  const field = buildField(scene, season);
  const physics = await PhysicsWorld.create(conditions.seed);
  scene.add(physics.soft.group);
  const syncSurfaceBounds = (s: SeasonDef) => {
    if (s.mat) physics.surface.setMatBounds(s.mat.length, s.mat.width);
    else physics.surface.setMatBounds(MAT.length, MAT.width);
  };
  syncSurfaceBounds(season);
  const xray = new PhysicsOverlay(scene);
  const audio = new PhysicsAudio(physics);
  const replay = new ReplayRecorder();
  const launchRng = new SeededRNG(conditions.seed ^ 0x4f11);
  const unlockAudio = () => {
    audio.unlock();
    window.removeEventListener("pointerdown", unlockAudio);
    window.removeEventListener("keydown", unlockAudio);
  };
  window.addEventListener("pointerdown", unlockAudio, { passive: true });
  window.addEventListener("keydown", unlockAudio, { passive: true });
  // The mission models stream in after the field is up; the robot can push them around.
  const decor = new SeasonDecor(scene, physics);
  const loadDecorForSeason = (s: SeasonDef) => {
    decor.clear();
    if (s.decor) {
      void decor.load(s.decor).then(() => {
        decor.setFastShadows(conditions.quality === "fast");
        renderer.shadowMap.needsUpdate = true;
      });
    }
  };
  loadDecorForSeason(season);

  // Start in the left launch area, facing east (the match panel / lab can switch homes & fine-tune pose).
  let startPose = { x: season.homes.left.x, z: season.homes.left.z, theta: 0 };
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
  applyStudioEnvironmentToEditor(editor.scene, studio.envTexture);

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
      const champion = championDesign();
      await PartLibrary.loadAll(champion.parts.map((p) => p.part));
      return designToConfig(champion).config;
    } catch (e) {
      console.warn("robot parts:", e);
      return null;
    }
  }
  /** Editor design the field robot was last built from. */
  let fieldDesign = editor.designKey();
  robot = new Robot(physics, (await legoConfig()) ?? DEFAULT_ROBOT, startPose);
  robot.applyConditions(conditions);
  robot.addTo(scene);

  let models: MissionModel[] = [];
  const rebuildModels = (s: SeasonDef) => {
    for (const m of models) m.dispose();
    models = s.models.map((def) => new MissionModel(physics, def));
    for (const m of models) scene.add(m.object);
  };
  rebuildModels(season);

  const trail = new TrajectoryTrail(scene);
  const rig = new CameraRig(canvas);
  const ruler = new MatRuler(scene, canvas, stage, () => rig.camera, () => mode === "sim");

  /** A test drives the physics itself (runProgram / batch test): the render loop only draws. */
  let headless = false;
  const sensors = new RobotSensors(physics, () => robot);
  sensors.setEnvironment(conditions.realisticSensors, conditions.ambientLight);
  audio.setEnabled(conditions.enableAudio);
  const runner = new ProgramRunner(() => robot, sensors);

  const match = new Match(
    season,
    models,
    {
      robot: () => robot,
      placeRobot: (pose) => {
        startPose = pose;
        robot.startPose = pose;
        robot.reset(pose);
        trail.clear();
        physics.snapAll();
        renderer.shadowMap.needsUpdate = true;
      },
      stopProgram: () => runner.stop(),
      resetField: () => {
        for (const m of models) m.reset();
        decor.reset();
        trail.clear();
        physics.snapAll();
        renderer.shadowMap.needsUpdate = true;
      },
    },
    decor,
  );
  // Align robot to Match's exact default launch pose on startup.
  startPose = match.startPose();
  robot.startPose = startPose;
  robot.reset(startPose);

  const resetAll = (withLaunchJitter = false) => {
    runner.stop();
    const base = match.startPose();
    const pose = withLaunchJitter ? jitterLaunchPose(base, conditions, launchRng) : base;
    robot.startPose = base;
    robot.reset(pose);
    for (const m of models) m.reset();
    decor.reset();
    trail.clear();
    replay.clear();
    physics.snapAll();
    renderer.shadowMap.needsUpdate = true;
  };

  /** Run a program as fast as possible without rendering, optionally recording a trail. */
  const runHeadless = async (code: string, maxSeconds = 30, withJitter = false, keepState = false) => {
    headless = true;
    const samples: TrailSample[] = [];
    let lastX = Infinity;
    let lastZ = Infinity;
    try {
      if (!match.running && !keepState) resetAll(withJitter);
      runner.start(code);
      await new Promise((r) => setTimeout(r));
      while (runner.running && runner.time < maxSeconds) {
        beforeStep(PHYSICS_DT);
        physics.step();
        robot.postPhysics(PHYSICS_DT);
        match.tick(PHYSICS_DT);
        const p = robot.drive.pose;
        if ((p.x - lastX) ** 2 + (p.z - lastZ) ** 2 >= 0.008 * 0.008) {
          samples.push({ x: p.x, z: p.z, slip: robot.isSlipping });
          lastX = p.x;
          lastZ = p.z;
        }
        const wait = runner.afterStep(PHYSICS_DT);
        if (wait) await wait;
      }
      if (runner.running) runner.stop();
      physics.snapAll();
      const p = robot.drive.pose;
      samples.push({ x: p.x, z: p.z, slip: robot.isSlipping });
      const sheet = season.missions.length ? match.score() : null;
      return {
        state: runner.state,
        time: +runner.time.toFixed(3),
        log: runner.log.map((l) => l.text),
        x: Math.round(p.x * 1000),
        y: Math.round(-p.z * 1000),
        yaw: +robot.drive.heading.toFixed(2),
        score: sheet ? sheet.total : undefined,
        samples,
      };
    } finally {
      headless = false;
    }
  };

  /** Monte Carlo 5x reliability test under current tournament conditions + launch jitter. */
  const runBatchTest = async (code: string, runs: number): Promise<BatchTestReport> => {
    if (match.running) match.practice();
    const trails: TrailSample[][] = [];
    const xs: number[] = [];
    const ys: number[] = [];
    const yaws: number[] = [];
    const scores: number[] = [];
    let finished = 0;
    let timeSum = 0;
    for (let i = 0; i < runs; i++) {
      const r = await runHeadless(code, 30, true);
      trails.push(r.samples);
      xs.push(r.x);
      ys.push(r.y);
      yaws.push(r.yaw);
      timeSum += r.time;
      if (r.state === "done") finished++;
      if (r.score !== undefined) scores.push(r.score);
    }
    trail.setEnabled(true);
    trail.clear(true);
    trail.setGhosts(trails);
    renderer.shadowMap.needsUpdate = true;
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
    const mx = mean(xs);
    const my = mean(ys);
    const myaw = mean(yaws);
    const spreadMm = Math.max(0, ...xs.map((x, i) => Math.hypot(x - mx, ys[i] - my)));
    const spreadYaw = Math.max(0, ...yaws.map((y) => Math.abs(y - myaw)));
    return {
      runs,
      finished,
      avgTime: timeSum / Math.max(1, runs),
      spreadMm,
      spreadYaw,
      ...(scores.length
        ? { minScore: Math.min(...scores), maxScore: Math.max(...scores), avgScore: mean(scores) }
        : {}),
    };
  };

  const program = new ProgramPanel(stage, runner, sensors, () => robot, {
    onRun: (code) => {
      if (match.state === "ended") return;
      if (match.running) {
        // In a match the field stays as it is; the robot must stand in home.
        if (match.canLaunch()) runner.start(code);
        return;
      }
      // Practice: every run starts from the launch area with realistic placement jitter if configured.
      resetAll(true);
      runner.start(code);
    },
    onStop: () => runner.stop(),
    onBatchTest: (code, runs) => runBatchTest(code, runs),
  });

  const matchPanel = new MatchPanel(stage, match, { onPractice: () => resetAll() });

  const adaptiveRes = new AdaptiveResolution(renderer);
  const applyQuality = (q: SimConditions["quality"]) => {
    const fast = q === "fast";
    studio.applyQuality(renderer, q);
    adaptiveRes.reset(renderer.getPixelRatio());
    decor.setFastShadows(fast);
  };
  applyQuality(conditions.quality);

  const applyConditions = (next: SimConditions) => {
    const prevQuality = conditions.quality;
    conditions = sanitizeConditions(next);
    saveConditions(conditions);
    launchRng.reseed(conditions.seed ^ 0x4f11);
    robot.applyConditions(conditions);
    sensors.setEnvironment(conditions.realisticSensors, conditions.ambientLight);
    audio.setEnabled(conditions.enableAudio);
    if (conditions.quality !== prevQuality) applyQuality(conditions.quality);
  };

  const switchSeason = (seasonId: string) => {
    const next = SEASONS.find((s) => s.id === seasonId);
    if (!next || next.id === season.id) return;
    season = next;
    try {
      localStorage.setItem(SEASON_STORAGE_KEY, season.id);
    } catch {
      /* ignore */
    }
    applySeasonMat(field.mat, season);
    syncSurfaceBounds(season);
    rebuildModels(season);
    loadDecorForSeason(season);
    match.setSeason(season, models, decor);
    renderer.shadowMap.needsUpdate = true;
    hud.refresh();
  };

  const saveProjectBundle = () => {
    const bundle: ProjectBundle = {
      kind: "fll-project",
      version: 1,
      seasonId: season.id,
      conditions,
      side: match.side,
      customPose: match.customPose,
      robot: editor.exportDesign(),
      programs: program.exportStore(),
    };
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${bundle.robot.name || "fll-team"}.fll.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const openProjectFile = async (file: File) => {
    const text = await file.text();
    const parsed = JSON.parse(text) as Partial<ProjectBundle> & { parts?: unknown[]; slots?: unknown[] };
    if (parsed.kind === "fll-project") {
      if (parsed.seasonId) switchSeason(parsed.seasonId);
      if (parsed.conditions) {
        applyConditions(parsed.conditions);
        labPanel.sync(conditions);
      }
      if (parsed.robot) {
        const d = parseDesign(JSON.stringify(parsed.robot));
        if (d && editor.importDesign(d)) {
          await editor.loadPartsForDesign();
          const cfg = editor.currentConfig();
          if (cfg) {
            setRobot(cfg);
            fieldDesign = editor.designKey();
          }
        }
      }
      if (parsed.programs) program.importStore(parsed.programs);
      if (parsed.side === "left" || parsed.side === "right") match.setSide(parsed.side);
      if (parsed.customPose) match.setCustomPose(parsed.customPose);
      return;
    }
    // Also gracefully accept plain .robot.json or .hub.json files
    if (Array.isArray(parsed.parts)) {
      const d = parseDesign(text);
      if (d && editor.importDesign(d)) {
        await editor.loadPartsForDesign();
        const cfg = editor.currentConfig();
        if (cfg) {
          setRobot(cfg);
          fieldDesign = editor.designKey();
        }
      }
    } else if (Array.isArray(parsed.slots)) {
      program.importStore({ current: Number((parsed as HubProgramStore).current) || 0, slots: parsed.slots as string[] });
    }
  };

  const labPanel = new LabPanel(stage, conditions, match, {
    season: () => season,
    onSeason: (id) => switchSeason(id),
    onUploadMat: async (f) => {
      await applyCustomMatFile(field.mat, f);
      renderer.shadowMap.needsUpdate = true;
    },
    onSaveProject: () => saveProjectBundle(),
    onOpenProject: (f) => openProjectFile(f),
    onConditions: (c) => applyConditions(c),
    onRunPhysicsCheck: async () => {
      const results = await (await import("./missions/scenarios")).runScenarios();
      const failed = results.filter((r) => !r.pass).map((r) => r.id);
      return { passed: results.length - failed.length, total: results.length, failed };
    },
    onToggleXRay: () => xray.toggle(),
    xrayOn: () => xray.enabled,
  });

  // Drag-and-drop support anywhere on the viewport (.fll.json, .robot.json, .hub.json, .js, mat image).
  stage.addEventListener("dragover", (e) => {
    e.preventDefault();
    stage.classList.add("dropping");
  });
  stage.addEventListener("dragleave", (e) => {
    if (e.target === stage) stage.classList.remove("dropping");
  });
  stage.addEventListener("drop", async (e) => {
    e.preventDefault();
    stage.classList.remove("dropping");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.type.startsWith("image/")) {
      await applyCustomMatFile(field.mat, file);
      renderer.shadowMap.needsUpdate = true;
    } else if (file.name.endsWith(".json")) {
      await openProjectFile(file);
    } else if (file.name.endsWith(".js") || file.name.endsWith(".txt")) {
      program.importCode(await file.text());
    }
  });

  if (import.meta.env.DEV) {
    Object.assign(window, {
      __sim: {
        renderer,
        scene,
        get robot() {
          return robot;
        },
        editor,
        get rig() {
          return rig;
        },
        physics,
        get models() {
          return models;
        },
        decor,
        runner,
        match,
        trail,
        ruler,
        labPanel,
        xray,
        audio,
        replay,
        conditions: () => conditions,
        setRobot: (cfg: RobotConfig) => setRobot(cfg),
        switchSeason,
        /** Point the free camera at a mission model: from `dist` m, azimuth and elevation in radians. */
        look: (model: string, dist = 0.4, az = 0.6, el = 0.6) => {
          const p = decor.piece(model).group.position;
          rig.setMode("orbit");
          rig.controls.target.set(p.x, 0.04, p.z);
          rig.camera.position.set(
            p.x + dist * Math.cos(el) * Math.sin(az),
            0.04 + dist * Math.sin(el),
            p.z + dist * Math.cos(el) * Math.cos(az),
          );
          rig.controls.update();
        },
        /** Physics steps without drawing (tests), seconds of simulated time. */
        stepFor: (seconds: number) => {
          for (let t = 0; t < seconds; t += PHYSICS_DT) {
            beforeStep(PHYSICS_DT);
            physics.step();
            robot.postPhysics(PHYSICS_DT);
          }
          physics.snapAll();
        },
        designToConfig,
        sensors,
        program,
        /** Run a program as fast as possible, without the render loop (tests). */
        runProgram: (code: string, maxSeconds = 30, keepState = false) => runHeadless(code, maxSeconds, false, keepState),
        runBatchTest,
        runScenarios: async (filter?: string) => (await import("./missions/scenarios")).runScenarios(filter),
      },
    });
  }

  const collisions = new CollisionView(scene, physics);
  const keyboard = new KeyboardDriver();
  const armKeys = new ArmKeys();

  function setRobot(cfg: RobotConfig) {
    // Build the new robot before removing the old one, so Rapier doesn't hand the
    // new body the slot of a body removed in the same frame.
    const old = robot;
    robot = new Robot(physics, cfg, startPose);
    robot.applyConditions(conditions);
    old.dispose();
    robot.addTo(scene);
    resetAll();
  }

  function setMode(m: AppMode) {
    if (m === mode) return;
    mode = m;
    app.classList.toggle("editing", m === "editor");
    editor.setActive(m === "editor");
    if (m === "editor") {
      runner.stop();
      ruler.setEnabled(false);
    }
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

  const hud = new Hud(
    document.querySelector("#topbar")!,
    document.querySelector("#telemetry")!,
    document.querySelector("#hint")!,
    {
      onReset: () => (match.running ? match.returnHome() : resetAll()),
      seasonId: () => season.id,
      onSeason: (id) => switchSeason(id),
      onAutopilot: () => {
        if (runner.running) {
          runner.stop();
          return;
        }
        if (!program.visible) dock.toggle("program");
        if (!matchPanel.visible) dock.toggle("match");
        trail.setEnabled(true);
        if (season.id === "bioglow") {
          // Short, reliable demo: its own robot, start pose and program.
          void (async () => {
            const demo = bioglowDemoDesign();
            await PartLibrary.loadAll([...new Set(demo.parts.map((p) => p.part))]);
            const cfg = designToConfig(demo).config;
            if (!cfg) return console.warn("demo robot:", designToConfig(demo).errors);
            setRobot(cfg);
            match.setCustomPose(BIOGLOW_DEMO_START);
            program.importCode(BIOGLOW_DEMO_CODE);
            program.run();
          })();
          return;
        }
        program.loadScratchPresetById("scratch_practice_full", true);
      },
      autopilotRunning: () => runner.running,
      onCamera: (m) => rig.setMode(m),
      cameraMode: () => rig.mode,
      onToggleCollisions: () => collisions.toggle(),
      collisionsOn: () => collisions.enabled,
      onToggleXRay: () => xray.toggle(),
      xrayOn: () => xray.enabled,
      onToggleTrail: () => trail.toggle(),
      trailOn: () => trail.enabled,
      onToggleRuler: () => ruler.toggle(),
      rulerOn: () => ruler.enabled,
      onToggleLab: () => labPanel.toggle(),
      labOn: () => labPanel.visible,
      onMode: (m) => setMode(m),
      onToggleProgram: () => dock.toggle("program"),
      onToggleMatch: () => dock.toggle("match"),
      onToggleClean: () => {
        if (labPanel.visible) labPanel.setVisible(false);
        dock.toggleClean();
      },
      matchOn: () => dock.isOpen("match"),
      programOn: () => dock.isOpen("program"),
      cleanOn: () => dock.clean,
      mode: () => mode,
    },
  );
  window.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || mode !== "sim") return;
    if (e.code === "Escape") {
      if (ruler.enabled) ruler.setEnabled(false);
      else runner.stop();
    }
    if (e.code === "KeyR") {
      if (match.running) match.returnHome();
      else if (match.state === "practice") resetAll();
    }
    if (e.code === "KeyC") rig.cycle();
    if (e.code === "KeyP") collisions.toggle();
    if (e.code === "KeyV") xray.toggle();
    if (e.code === "KeyT") trail.toggle();
    if (e.code === "KeyM") ruler.toggle();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === "Digit1") dock.toggle("match");
    if (e.code === "Digit2") dock.toggle("program");
    if (e.code === "Digit3") labPanel.toggle();
    if (e.code === "KeyH") {
      if (labPanel.visible) labPanel.setVisible(false);
      dock.toggleClean();
    }
  });

  const resize = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    adaptiveRes.reset();
    rig.resize(w, h);
    editor.resize(w, h);
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  // Fixed-step simulation, decoupled from frame rate; rendering interpolates between steps.
  // While a program runs, stepping is async: the program reacts between steps.
  let last = performance.now();
  let smoothFrame = 1 / 60;
  let busy = false;
  let owed = 0;
  const fwScratch = new THREE.Vector3();
  const beforeStep = (dt: number) => {
    if (runner.running) runner.control(dt);
    else if (match.state === "practice") {
      keyboard.apply(robot.drive, robot.cfg.maxMotorSpeed, dt);
      armKeys.apply(robot.arms, dt);
    }
    robot.prePhysics(dt);
  };
  const loop = (now: number) => {
    requestAnimationFrame(loop);
    const rawFrame = Math.min((now - last) / 1000, 0.1);
    last = now;
    // Gentle rAF delta filter eliminates 3-step / 5-step cadence judder while staying responsive
    smoothFrame = rawFrame > 0.002 && rawFrame < 0.05 ? smoothFrame * 0.65 + rawFrame * 0.35 : rawFrame;
    const frame = smoothFrame;
    adaptiveRes.frame(rawFrame);
    if (mode === "editor") {
      editor.frame();
      renderer.shadowMap.needsUpdate = true;
      renderer.render(editor.scene, editor.camera);
      return;
    }
    const simDelta = frame * conditions.simSpeed;
    owed = Math.min(owed + simDelta, 0.25);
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
    physics.soft.syncVisuals();
    xray.update(robot, sensors);
    audio.update(robot);
    replay.record(robot, frame);
    trail.record(robot.object.position.x, robot.object.position.z, robot.isSlipping);
    fwScratch.set(1, 0, 0).applyQuaternion(robot.object.quaternion);
    const rx = robot.object.position.x;
    const rz = robot.object.position.z;
    const rTheta = Math.atan2(-fwScratch.z, fwScratch.x);
    rig.update({ x: rx, z: rz, theta: rTheta }, frame);
    collisions.update();
    hud.update(robot);
    program.frame();
    matchPanel.frame();
    dock.frame();

    // Continuous 60+ FPS shadows (enabled smoothly thanks to low-poly decor shadow proxies!)
    renderer.render(scene, rig.camera);
  };
  requestAnimationFrame(loop);
}
