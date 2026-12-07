import type { Pose } from "../robot/DriveSim";
import type { Robot } from "../robot/Robot";
import type { SeasonDef } from "./season";
import { Scorer, type ScoreSheet } from "./Scorer";
import type { MissionModel } from "./MissionModel";
import type { SeasonDecor } from "../field/SeasonModels";

export type MatchState = "practice" | "running" | "ended";
export type Side = "left" | "right";
export type WallAlign = "center" | "south" | "side";

export interface MatchHost {
  robot(): Robot;
  /** Put the robot back at a start pose (without touching the models). */
  placeRobot(pose: Pose): void;
  /** Stop the robot program and the motors. */
  stopProgram(): void;
  /** Reset the models and the robot for a new match. */
  resetField(): void;
}

/**
 * A Robot Game match: the timer runs on simulated time, the robot may only be
 * launched from home, and every time it is picked up outside home a precision
 * token is lost. When the time is up the robot stops and the field is scored.
 */
export class Match {
  state: MatchState = "practice";
  timeLeft: number;
  tokens: number;
  side: Side = "left";
  /** Optional team-tuned launch pose inside home (overrides default startPose). */
  customPose: Pose | null = null;
  /** Final sheet when the match is over. */
  result: ScoreSheet | null = null;
  season: SeasonDef;
  scorer: Scorer;
  onChange: () => void = () => {};
  /** Short message for the match bar (key into i18n, with args). */
  notice: { key: "mt_notHome" | "mt_tokenLost" | "mt_timeUp"; at: number } | null = null;

  constructor(
    season: SeasonDef,
    models: MissionModel[],
    private readonly host: MatchHost,
    decor?: SeasonDecor,
  ) {
    this.season = season;
    this.scorer = new Scorer(season, models, decor);
    this.timeLeft = season.matchSeconds;
    this.tokens = season.precisionTokens;
  }

  /** Switch to another season (updates scorer, timer, tokens and launch pose). */
  setSeason(season: SeasonDef, models: MissionModel[], decor?: SeasonDecor) {
    this.host.stopProgram();
    this.season = season;
    this.scorer = new Scorer(season, models, decor);
    this.state = "practice";
    this.result = null;
    this.notice = null;
    this.customPose = null;
    this.timeLeft = season.matchSeconds;
    this.tokens = season.precisionTokens;
    this.host.placeRobot(this.startPose());
    this.onChange();
  }

  get running() {
    return this.state === "running";
  }

  /** Default start pose in the chosen home: at the back of it, facing the field. */
  defaultPose(side = this.side): Pose {
    const h = side === "left" ? this.season.homes.left : this.season.homes.right;
    const back = h.w / 2 - 0.2;
    return side === "left" ? { x: h.x - back, z: h.z + h.d / 2 - 0.3, theta: 0 } : { x: h.x + back, z: h.z + h.d / 2 - 0.3, theta: Math.PI };
  }

  /** Current launch pose (custom jig pose if set, otherwise defaultPose). */
  startPose(side = this.side): Pose {
    if (this.customPose && side === this.side) return { ...this.customPose };
    return this.defaultPose(side);
  }

  /** Tune the launch pose (clamped inside the table) and immediately place the robot there. */
  setCustomPose(pose: Pose | null) {
    this.customPose = pose ? { ...pose } : null;
    this.host.placeRobot(this.startPose());
    this.onChange();
  }

  /** Quick FLL jig alignments inside the active launch zone. */
  alignInHome(align: WallAlign) {
    const h = this.side === "left" ? this.season.homes.left : this.season.homes.right;
    const dir = this.side === "left" ? 0 : Math.PI;
    if (align === "center") {
      this.setCustomPose({ x: h.x, z: h.z, theta: dir });
    } else if (align === "south") {
      // Backed close to the south wall, facing north (-Z -> theta = +PI/2)
      this.setCustomPose({ x: h.x, z: h.z + h.d / 2 - 0.11, theta: Math.PI / 2 });
    } else {
      // Backed against the west/east border wall, facing across the field
      const edgeX = this.side === "left" ? h.x - h.w / 2 + 0.11 : h.x + h.w / 2 - 0.11;
      this.setCustomPose({ x: edgeX, z: h.z + h.d / 2 - 0.16, theta: dir });
    }
  }

  setSide(side: Side) {
    this.side = side;
    this.customPose = null;
    this.host.placeRobot(this.startPose());
    this.onChange();
  }

  start() {
    this.host.stopProgram();
    this.host.resetField();
    this.host.placeRobot(this.startPose());
    this.timeLeft = this.season.matchSeconds;
    this.tokens = this.season.precisionTokens;
    this.result = null;
    this.notice = null;
    this.state = "running";
    this.onChange();
  }

  /** Leave match mode (back to free practice). */
  practice() {
    this.state = "practice";
    this.result = null;
    this.timeLeft = this.season.matchSeconds;
    this.tokens = this.season.precisionTokens;
    this.onChange();
  }

  /** End now (the team presses stop, or time is up). */
  finish() {
    if (this.state !== "running") return;
    this.host.stopProgram();
    this.state = "ended";
    this.result = this.score();
    this.onChange();
  }

  /** Simulated time passes (call after every physics step). */
  tick(dt: number) {
    if (this.state !== "running") return;
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) {
      this.timeLeft = 0;
      this.notice = { key: "mt_timeUp", at: performance.now() };
      this.finish();
    }
  }

  inHome() {
    const id = this.side === "left" ? this.season.homes.left.id : this.season.homes.right.id;
    return this.scorer.robotWhollyIn(this.host.robot(), id);
  }

  /** Is the robot allowed to start a program now? */
  canLaunch() {
    if (this.state !== "running") return true;
    if (this.inHome()) return true;
    this.notice = { key: "mt_notHome", at: performance.now() };
    this.onChange();
    return false;
  }

  /**
   * The team picks the robot up and puts it back home. Outside home that is an
   * interruption and costs a precision token; inside home it is free.
   */
  returnHome() {
    this.host.stopProgram();
    if (this.state === "running" && this.tokens > 0 && !this.inHome()) {
      this.tokens = Math.max(0, this.tokens - 1);
      this.notice = { key: "mt_tokenLost", at: performance.now() };
    }
    this.host.placeRobot(this.startPose());
    this.onChange();
  }

  score(): ScoreSheet {
    return this.scorer.score(this.host.robot(), this.tokens);
  }
}
