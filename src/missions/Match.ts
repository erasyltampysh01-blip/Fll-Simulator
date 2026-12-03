import type { Pose } from "../robot/DriveSim";
import type { Robot } from "../robot/Robot";
import type { SeasonDef } from "./season";
import { Scorer, type ScoreSheet } from "./Scorer";
import type { MissionModel } from "./MissionModel";

export type MatchState = "practice" | "running" | "ended";
export type Side = "left" | "right";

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
  /** Final sheet when the match is over. */
  result: ScoreSheet | null = null;
  readonly scorer: Scorer;
  onChange: () => void = () => {};
  /** Short message for the match bar (key into i18n, with args). */
  notice: { key: "mt_notHome" | "mt_tokenLost" | "mt_timeUp"; at: number } | null = null;

  constructor(
    readonly season: SeasonDef,
    models: MissionModel[],
    private readonly host: MatchHost,
  ) {
    this.scorer = new Scorer(season, models);
    this.timeLeft = season.matchSeconds;
    this.tokens = season.precisionTokens;
  }

  get running() {
    return this.state === "running";
  }

  /** Start pose in the chosen home: at the back of it, facing the field. */
  startPose(side = this.side): Pose {
    const h = side === "left" ? this.season.homes.left : this.season.homes.right;
    const back = h.w / 2 - 0.2;
    return side === "left" ? { x: h.x - back, z: h.z + h.d / 2 - 0.3, theta: 0 } : { x: h.x + back, z: h.z + h.d / 2 - 0.3, theta: Math.PI };
  }

  setSide(side: Side) {
    this.side = side;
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
