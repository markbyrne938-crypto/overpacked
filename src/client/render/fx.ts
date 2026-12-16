import * as THREE from 'three';

/** Pooled dust puffs and a decaying screen shake. */
export class Fx {
  private puffs: { mesh: THREE.Mesh; life: number; max: number; vel: THREE.Vector3; size: number }[] = [];
  private next = 0;
  shake = 0;

  constructor(scene: THREE.Scene, count = 48) {
    const geo = new THREE.IcosahedronGeometry(0.5, 0);
    for (let i = 0; i < count; i++) {
      const mat = new THREE.MeshLambertMaterial({ color: '#f4ecdf', transparent: true, opacity: 0, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.puffs.push({ mesh, life: 0, max: 1, vel: new THREE.Vector3(), size: 1 });
    }
  }

  /** A ring of dust at ground contact; strength ~0..1. */
  dust(x: number, y: number, z: number, strength: number) {
    const n = Math.round(3 + strength * 6);
    for (let i = 0; i < n; i++) {
      const p = this.puffs[this.next];
      this.next = (this.next + 1) % this.puffs.length;
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.5;
      const sp = 0.8 + strength * 2.2;
      p.vel.set(Math.cos(a) * sp, 0.4 + Math.random() * 0.6, Math.sin(a) * sp);
      p.mesh.position.set(x, y + 0.05, z);
      p.size = 0.18 + strength * 0.3 + Math.random() * 0.1;
      p.max = p.life = 0.45 + strength * 0.35;
      p.mesh.visible = true;
      p.mesh.rotation.set(Math.random() * 3, Math.random() * 3, 0);
    }
  }

  addShake(amount: number) {
    this.shake = Math.min(0.6, this.shake + amount);
  }

  update(dt: number) {
    this.shake = Math.max(0, this.shake - dt * 2.2);
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.mesh.visible = false; continue; }
      const k = p.life / p.max;
      p.mesh.position.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(1 - dt * 4);
      const s = p.size * (1.6 - k * 0.8);
      p.mesh.scale.setScalar(s);
      (p.mesh.material as THREE.MeshLambertMaterial).opacity = k * 0.8;
    }
  }
}
