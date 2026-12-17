import RAPIER from '@dimforge/rapier3d-compat';
import { TUNING } from '../config/tuning';
import type { PlayerInput } from './input';
import { vehicleParts } from './van';
import { colliderForPart } from './build';
import { clamp, lerp, qYaw, rotate } from './math';

/** Read-only driving state for rendering, HUD and sound. */
export interface DriveView {
  /** Forward speed in m/s (negative when reversing). */
  speed: number;
  /** Steering angle of the front wheels (rad, + = left). */
  steer: number;
  throttle: number; // -1..1 as applied (after pedal logic)
  braking: boolean;
  /** Per wheel, in the van frame: centre position, spin angle, steer angle, on the ground? */
  wheels: { x: number; y: number; z: number; spin: number; steer: number; contact: boolean }[];
  /** Tyres sliding sideways (0..1), for squeal and skid marks. */
  slip: number;
}

/** Van frame: origin on the ground at the middle of the rear opening, cab towards -Z. */
const DRIVER_SEAT = { x: -0.5, y: 0.95 }; // z is set from the cab position

/**
 * The van as a vehicle: one dynamic body (the same walls the players know,
 * lifted for road clearance) held up by four ray-cast wheels.
 * Arcade handling: steering eases off with speed, a speed cap, a little
 * downforce, and it puts itself back on its wheels after a roll.
 */
export class Vehicle {
  readonly body: RAPIER.RigidBody;
  readonly controller: RAPIER.DynamicRayCastVehicleController;
  readonly seatZ: number;
  private steer = 0;
  private flipTime = 0;
  readonly view: DriveView = { speed: 0, steer: 0, throttle: 0, braking: false, wheels: [], slip: 0 };
  /** Set when the van was put back on its wheels this tick. */
  recovered = false;

  constructor(world: RAPIER.World, pos: { x: number; y: number; z: number }, yaw: number, onCollider: (c: RAPIER.Collider) => void) {
    const d = TUNING.drive, v = TUNING.van;
    const L = v.cargoLength, cab = v.cabLength;
    this.body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(pos.x, pos.y, pos.z)
        .setRotation(qYaw(yaw))
        .setAngularDamping(d.angularDamping)
        .setLinearDamping(0.02)
        .setCcdEnabled(true)
        .setCanSleep(false),
    );
    // Colliders carry no mass; the van's mass is set explicitly with a low centre of mass.
    for (const p of vehicleParts(d.groundClearance)) {
      const c = world.createCollider(colliderForPart(p).setDensity(0).setFriction(0.7), this.body);
      onCollider(c);
    }
    const lenZ = L + cab + 0.3, w = v.cargoWidth + 2 * v.wall, h = v.floorHeight + v.cargoHeight;
    const com = { x: 0, y: h / 2 - d.comDrop, z: -lenZ / 2 + 0.2 };
    const m = d.chassisMass;
    this.body.setAdditionalMassProperties(
      m, com,
      { x: (m / 12) * (h * h + lenZ * lenZ), y: (m / 12) * (w * w + lenZ * lenZ), z: (m / 12) * (w * w + h * h) },
      { x: 0, y: 0, z: 0, w: 1 }, true,
    );

    this.controller = world.createVehicleController(this.body);
    this.controller.indexUpAxis = 1;
    this.controller.setIndexForwardAxis = 2; // van frame forward is -Z: engine forces are negated below
    const rearZ = -0.6, frontZ = -L - cab + 0.5, x = v.cargoWidth / 2 + v.wall;
    // Wheel centre sits one radius above the ground when the springs carry the van's weight.
    const sag = TUNING.world.gravity / (4 * d.suspensionStiffness);
    const cy = d.wheelRadius + d.suspensionRest - sag;
    for (const [wx, wz] of [[-x, frontZ], [x, frontZ], [-x, rearZ], [x, rearZ]]) {
      this.controller.addWheel({ x: wx, y: cy, z: wz }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, d.suspensionRest, d.wheelRadius);
    }
    this.seatZ = -L - v.wall - cab / 2;
    this.applyTuning();
  }

  /** Copy the live tuning values onto the wheels (the debug panel edits them). */
  applyTuning() {
    const d = TUNING.drive, c = this.controller;
    for (let i = 0; i < 4; i++) {
      c.setWheelSuspensionStiffness(i, d.suspensionStiffness);
      c.setWheelSuspensionCompression(i, d.suspensionCompression);
      c.setWheelSuspensionRelaxation(i, d.suspensionRelaxation);
      c.setWheelMaxSuspensionTravel(i, d.suspensionTravel);
      c.setWheelMaxSuspensionForce(i, d.maxSuspensionForce);
      c.setWheelFrictionSlip(i, d.frictionSlip);
      c.setWheelSideFrictionStiffness(i, d.sideFrictionStiffness);
      c.setWheelRadius(i, d.wheelRadius);
      c.setWheelSuspensionRestLength(i, d.suspensionRest);
    }
  }

  /** Forward speed (m/s); positive is towards the cab. */
  get speed() { return -this.controller.currentVehicleSpeed(); }

  /**
   * Driver input for this tick (null = nobody driving: brakes on).
   * moveZ < 0 is accelerate (stick up), moveZ > 0 brake / reverse,
   * moveX steers, jump is the handbrake.
   */
  drive(input: PlayerInput | null, dt: number) {
    const d = TUNING.drive, c = this.controller;
    this.applyTuning();
    const speed = this.speed;
    const pedal = input ? clamp(-input.moveZ, -1, 1) : 0;
    const steerIn = input ? clamp(input.moveX, -1, 1) : 0;
    const handbrake = !!input?.jump;

    // Steering: less lock at speed, wheels turn at a limited rate.
    const maxSteer = lerp(d.steerLow, d.steerHigh, clamp(Math.abs(speed) / d.topSpeed, 0, 1));
    const target = -steerIn * maxSteer; // stick right = turn right
    this.steer += clamp(target - this.steer, -d.steerRate * dt, d.steerRate * dt);

    // Pedals: accelerate forward; the brake pedal brakes, then reverses once stopped.
    let engine = 0, brake = 0;
    if (pedal > 0.05) {
      if (speed < -0.5) brake = d.brakeForce * pedal;
      else if (speed < d.topSpeed) engine = d.engineForce * pedal * (1 - 0.6 * clamp(speed / d.topSpeed, 0, 1));
    } else if (pedal < -0.05) {
      if (speed > 0.5) brake = d.brakeForce * -pedal;
      else if (speed > -d.reverseSpeed) engine = -d.reverseForce * -pedal;
    } else {
      brake = input ? d.rollingBrake : d.brakeForce;
    }
    this.view.throttle = engine > 0 ? pedal : engine < 0 ? pedal : 0;
    this.view.braking = brake > d.rollingBrake;

    for (let i = 0; i < 4; i++) {
      const front = i < 2;
      c.setWheelSteering(i, front ? this.steer : 0);
      c.setWheelEngineForce(i, front ? 0 : -engine); // forward is -Z in the van frame
      let b = brake;
      if (handbrake && !front) b = Math.max(b, d.handbrakeForce);
      c.setWheelBrake(i, b);
      if (!front) c.setWheelFrictionSlip(i, handbrake ? d.frictionSlip * 0.5 : d.frictionSlip);
    }

    // A little downforce while the wheels are on the road.
    let contacts = 0;
    for (let i = 0; i < 4; i++) if (c.wheelIsInContact(i)) contacts++;
    if (contacts >= 2) {
      const up = rotate(this.body.rotation(), { x: 0, y: 1, z: 0 });
      const k = -d.downforce * Math.abs(speed) * this.body.mass() * dt;
      this.body.applyImpulse({ x: up.x * k, y: up.y * k, z: up.z * k }, true);
    }
  }

  /** Run the wheel rays and suspension (before world.step). `ground` filters what wheels can touch. */
  update(dt: number, ground: (c: RAPIER.Collider) => boolean) {
    this.controller.updateVehicle(dt, undefined, undefined, ground);
  }

  /** After world.step: flip recovery and the view for rendering. */
  after(dt: number) {
    const d = TUNING.drive, c = this.controller;
    this.recovered = false;
    const q = this.body.rotation();
    const up = rotate(q, { x: 0, y: 1, z: 0 });
    if (up.y < 0.4 && Math.abs(this.speed) < 4) this.flipTime += dt;
    else this.flipTime = 0;
    if (this.flipTime > d.flipRecoverTime) {
      const fwd = rotate(q, { x: 0, y: 0, z: 1 });
      const yaw = Math.atan2(fwd.x, fwd.z);
      const t = this.body.translation();
      this.body.setTranslation({ x: t.x, y: t.y + 1.5, z: t.z }, true);
      this.body.setRotation(qYaw(yaw), true);
      this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.flipTime = 0;
      this.recovered = true;
    }

    const v = this.view;
    v.speed = this.speed;
    v.steer = this.steer;
    let side = 0;
    v.wheels.length = 0;
    for (let i = 0; i < 4; i++) {
      const cp = c.wheelChassisConnectionPointCs(i)!;
      const len = c.wheelSuspensionLength(i) ?? d.suspensionRest;
      v.wheels.push({ x: cp.x, y: cp.y - len, z: cp.z, spin: c.wheelRotation(i) ?? 0, steer: c.wheelSteering(i) ?? 0, contact: c.wheelIsInContact(i) });
      side += Math.abs(c.wheelSideImpulse(i) ?? 0);
    }
    v.slip = clamp(side / (this.body.mass() * 0.08) - 0.4, 0, 1);
  }

  /** Where the driver sits, in world space. */
  seat() {
    const t = this.body.translation();
    const o = rotate(this.body.rotation(), { x: DRIVER_SEAT.x, y: DRIVER_SEAT.y, z: this.seatZ });
    return { x: t.x + o.x, y: t.y + o.y, z: t.z + o.z };
  }

  /** Is this body the van? */
  is(b: RAPIER.RigidBody | null | undefined) { return !!b && b.handle === this.body.handle; }
}
