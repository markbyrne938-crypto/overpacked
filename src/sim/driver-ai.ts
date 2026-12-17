import { TUNING } from '../config/tuning';
import { emptyInput, type PlayerInput } from './input';
import { qConj, rotate, clamp } from './math';
import { SECTIONS, pointAt, zoneAt, type Zone } from './track';
import type { Sim } from './sim';
import { DT } from './sim';

/** How fast Bruno takes each kind of road (m/s), before the care factor. */
export const ZONE_SPEED: Record<Zone, number> = {
  straight: 15,
  corner: 7.5,
  bumps: 6,
  potholes: 8,
  hill: 12, // needs a run-up: too slow and you roll back down
  washboard: 10,
};

/**
 * Bruno at the wheel: pure-pursuit steering along the loop's centreline, with a
 * target speed that looks ahead so he brakes before bends and bumps rather
 * than in them. `care` (0..1] scales every speed: a careful driver keeps more
 * of the load in the van, a careless one gets there sooner.
 */
export class DriverAI {
  s: number; // progress along the loop (m), unwrapped so laps add up
  care = 1;
  private stuck = 0;
  private reversing = 0;
  target = 0; // last target speed, for debugging / UI

  constructor(private sim: Sim) {
    this.s = this.nearestS(0, SECTIONS.length);
  }

  /** Laps completed since the start (fractional). */
  get laps(): number { return this.s / SECTIONS.length; }

  private nearestS(from: number, span: number): number {
    const t = this.sim.vanXf;
    let best = from, bd = Infinity;
    for (let d = -span / 2; d <= span / 2; d += 0.5) {
      const p = pointAt(from + d);
      const dd = (p.x - t.px) ** 2 + (p.z - t.pz) ** 2;
      if (dd < bd) { bd = dd; best = from + d; }
    }
    return best;
  }

  /** Allowed speed now, given every zone limit in the next 30 m and our braking. */
  private speedFor(s: number): number {
    const decel = 6; // m/s² we plan to brake at
    let v = Infinity;
    for (let d = 0; d <= 30; d += 1) {
      const z = zoneAt(s + d);
      // The hill needs its run-up whatever the mood: too slow and you roll back.
      const lim = z === 'hill' ? ZONE_SPEED.hill : ZONE_SPEED[z] * this.care;
      v = Math.min(v, Math.sqrt(lim * lim + 2 * decel * d));
    }
    return v;
  }

  /** Follow the van's progress round the loop (also used to know what's coming when a person drives). */
  update() { this.s = this.nearestS(this.s, 12); }

  /** What kind of road is `ahead` metres in front of the van. */
  zoneAhead(ahead: number): Zone { return zoneAt(this.s + ahead); }

  input(): PlayerInput {
    const veh = this.sim.vehicle!;
    const t = this.sim.vanXf;
    this.update();
    const speed = veh.speed;
    // Steering: aim at a point further ahead the faster we go.
    const look = 4.5 + 0.45 * Math.abs(speed);
    const p = pointAt(this.s + look);
    const q = { x: t.qx, y: t.qy, z: t.qz, w: t.qw };
    const local = rotate(qConj(q), { x: p.x - t.px, y: 0, z: p.z - t.pz });
    // Van frame: forward is -Z, right is +X.
    const angle = Math.atan2(local.x, -local.z);
    const d = TUNING.drive;
    const maxSteer = d.steerLow + (d.steerHigh - d.steerLow) * clamp(Math.abs(speed) / d.topSpeed, 0, 1);
    const inp = emptyInput();
    inp.moveX = clamp(angle / maxSteer, -1, 1);

    // Speed control.
    this.target = this.speedFor(this.s);
    const err = this.target - speed;
    inp.moveZ = -clamp(err * 0.6, -1, 1);

    // Unstick: pushing but not moving (wedged on the berm, nose in a bump) -> back up.
    if (this.reversing > 0) {
      this.reversing -= DT;
      inp.moveZ = 1; // pedal back = brake, then reverse
      inp.moveX = -inp.moveX;
    } else if (inp.moveZ < -0.5 && Math.abs(speed) < 0.6) {
      this.stuck += DT;
      if (this.stuck > 2.5) { this.reversing = 1.5; this.stuck = 0; }
    } else this.stuck = 0;
    return inp;
  }
}
