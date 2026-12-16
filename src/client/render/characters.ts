import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { TUNING } from '../../config/tuning';
import { material } from './meshes';

export const PLAYER_STYLE = [
  { name: 'Pip', color: '#ff8a3d', dark: '#d9601a', hat: '#e2471b', label: 'P1' },
  { name: 'Bruno', color: '#3db7c4', dark: '#1f8792', hat: '#ffd23f', label: 'P2' },
];

/**
 * Chunky, readable characters. P1 is a round bean with a beanie,
 * P2 a boxy block with a flat cap, so they differ by shape as well as colour.
 */
export class CharacterView {
  readonly root = new THREE.Group(); // positioned at capsule centre, yaw = facing
  private body = new THREE.Group(); // squash/stretch pivot at the feet
  private armL: THREE.Mesh;
  private armR: THREE.Mesh;
  private footL: THREE.Mesh;
  private footR: THREE.Mesh;
  private walkPhase = 0;
  private squash = 0; // spring state for squash and stretch
  private squashVel = 0;

  constructor(readonly id: number) {
    const s = PLAYER_STYLE[id];
    const t = TUNING.player;
    const h = 2 * (t.halfHeight + t.radius);
    const feetY = -h / 2;
    this.body.position.y = feetY;
    this.root.add(this.body);

    const main = material(s.color);
    const dark = material(s.dark);
    let torso: THREE.Mesh;
    if (id === 0) {
      torso = new THREE.Mesh(new THREE.CapsuleGeometry(t.radius, t.halfHeight * 2, 6, 14), main);
      torso.position.y = h / 2;
      const hat = new THREE.Mesh(new THREE.SphereGeometry(t.radius * 0.92, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2), material(s.hat));
      hat.position.y = h - t.radius * 0.75;
      const pom = new THREE.Mesh(new THREE.SphereGeometry(0.09, 8, 6), material('#ffffff'));
      pom.position.y = h - t.radius * 0.75 + t.radius * 0.9;
      this.body.add(hat, pom);
    } else {
      torso = new THREE.Mesh(new RoundedBoxGeometry(t.radius * 2, h * 0.95, t.radius * 1.7, 3, 0.12), main);
      torso.position.y = (h * 0.95) / 2;
      const cap = new THREE.Mesh(new THREE.BoxGeometry(t.radius * 2.05, 0.1, t.radius * 1.8), material(s.hat));
      cap.position.y = h * 0.95;
      const brim = new THREE.Mesh(new THREE.BoxGeometry(t.radius * 1.6, 0.04, 0.3), material(s.hat));
      brim.position.set(0, h * 0.95 - 0.03, t.radius * 0.95);
      const tash = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.06), material('#3a2a1e'));
      tash.position.set(0, h * 0.62, t.radius * 0.88);
      this.body.add(cap, brim, tash);
    }
    torso.castShadow = true;
    this.body.add(torso);

    // Eyes: big and forward-facing so you can read which way they face.
    const eyeWhite = material('#ffffff');
    const pupil = material('#1b1b1b');
    for (const side of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.095, 10, 8), eyeWhite);
      eye.position.set(side * 0.13, h * 0.72, t.radius * (id === 0 ? 0.86 : 0.86));
      const p = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), pupil);
      p.position.set(0, 0, 0.065);
      eye.add(p);
      this.body.add(eye);
    }

    const armGeo = new THREE.SphereGeometry(0.12, 10, 8);
    this.armL = new THREE.Mesh(armGeo, dark);
    this.armR = new THREE.Mesh(armGeo, dark);
    this.armL.castShadow = this.armR.castShadow = true;
    this.body.add(this.armL, this.armR);

    const footGeo = new THREE.SphereGeometry(0.13, 10, 6);
    footGeo.scale(1, 0.55, 1.35);
    this.footL = new THREE.Mesh(footGeo, material('#2b2d42'));
    this.footR = new THREE.Mesh(footGeo, material('#2b2d42'));
    this.footL.castShadow = this.footR.castShadow = true;
    this.root.add(this.footL, this.footR);
  }

  kick(amount: number) {
    this.squashVel += amount;
  }

  update(dt: number, speed: number, vy: number, grounded: boolean, holding: boolean, charge: number) {
    const t = TUNING.player;
    const h = 2 * (t.halfHeight + t.radius);
    // Squash and stretch spring, plus stretch from vertical speed in the air.
    this.squashVel += (-this.squash * 160 - this.squashVel * 12) * dt;
    this.squash += this.squashVel * dt;
    const airStretch = grounded ? 0 : THREE.MathUtils.clamp(vy * 0.02, -0.12, 0.15);
    const s = THREE.MathUtils.clamp(this.squash * TUNING.render.squash * 5 + airStretch, -0.35, 0.35);
    this.body.scale.set(1 - s * 0.5, 1 + s, 1 - s * 0.5);

    // Waddle
    const moving = grounded && speed > 0.4;
    this.walkPhase += dt * (moving ? 6 + speed * 2.2 : 0);
    const swing = moving ? Math.sin(this.walkPhase) : 0;
    this.body.rotation.z = swing * 0.08;
    this.footL.position.set(-0.17, -h / 2 + 0.07 + Math.max(0, swing) * 0.12, swing * 0.18);
    this.footR.position.set(0.17, -h / 2 + 0.07 + Math.max(0, -swing) * 0.12, -swing * 0.18);

    // Arms: out front when holding, lifted back when winding up a throw.
    const armY = holding ? h * 0.62 : h * 0.42 + Math.abs(swing) * 0.05;
    const armZ = holding ? t.radius + 0.18 - charge * 0.45 : 0.05 + swing * 0.1;
    const armX = t.radius + 0.06 - (holding ? 0.05 : 0);
    this.armL.position.set(-armX, armY + charge * 0.25, armZ);
    this.armR.position.set(armX, armY + charge * 0.25, holding ? armZ : -armZ + 0.1);
  }
}
