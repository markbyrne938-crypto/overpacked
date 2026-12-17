import * as THREE from 'three';
import { ConvexGeometry } from 'three/examples/jsm/geometries/ConvexGeometry.js';
import {
  TRACK, SECTIONS, START, POTHOLES, KICKER, HILL,
  pointAt, zoneAt, groundHeight, distToRoad, bumps, kickerPoints,
} from '../../sim/track';
import { Rng } from '../../sim/rng';
import { partsGroup, material, bakedMesh, vertexColorMaterial } from './meshes';

/**
 * The driving prototype's world, built once from the same height function and
 * layout data the physics uses, so what you see is what you hit:
 *  - one ground mesh (heightfield with painted road, verges, potholes),
 *  - road markings and corner kerbs as thin ribbons that follow the ground,
 *  - speed bumps, the ramp, and props (trees, cones, hay bales, a start gantry).
 * Everything static is baked into a handful of draw calls.
 */
export function buildTrackWorld(): THREE.Group {
  const root = new THREE.Group();
  root.name = 'track';
  root.add(groundMesh());
  const marks = new THREE.Group();
  roadMarkings(marks);
  const m = bakedMesh(marks);
  m.castShadow = false;
  root.add(m);
  const props = new THREE.Group();
  buildBumps(props);
  buildKicker(props);
  buildProps(props);
  root.add(bakedMesh(props));
  root.add(startBanner());
  return root;
}

// ------------------------------------------------------------------ ground

const C = {
  asphalt: new THREE.Color('#5d636e'),
  asphaltDark: new THREE.Color('#4a4f58'),
  hole: new THREE.Color('#34373d'),
  gravel: new THREE.Color('#bfae8c'),
  grass: new THREE.Color('#7fbf55'),
  grassDark: new THREE.Color('#6aa847'),
  berm: new THREE.Color('#9bb565'),
  hill: new THREE.Color('#8cc35d'),
};

function groundMesh(): THREE.Mesh {
  const cell = TRACK.cell;
  const nx = Math.round((2 * TRACK.areaX) / cell), nz = Math.round((2 * TRACK.areaZ) / cell);
  const pos = new Float32Array((nx + 1) * (nz + 1) * 3);
  const col = new Float32Array((nx + 1) * (nz + 1) * 3);
  const c = new THREE.Color();
  const hw = TRACK.roadWidth / 2;
  let i = 0;
  for (let r = 0; r <= nz; r++) {
    for (let q = 0; q <= nx; q++) {
      const x = -TRACK.areaX + q * cell, z = -TRACK.areaZ + r * cell;
      const h = groundHeight(x, z);
      pos[i] = x; pos[i + 1] = h; pos[i + 2] = z;
      const d = distToRoad(x, z);
      // Cheap deterministic noise for texture.
      const n = Math.sin(x * 1.7 + z * 0.3) * Math.sin(z * 1.3 - x * 0.4) * 0.5 + Math.sin(x * 0.21 + z * 0.17) * 0.5;
      if (d < hw) {
        c.copy(C.asphalt).lerp(C.asphaltDark, 0.35 + 0.3 * n);
        let hole = 0;
        for (const p of POTHOLES) { const dd = Math.hypot(x - p.x, z - p.z); if (dd < p.r + 0.15) hole = Math.max(hole, 1 - dd / (p.r + 0.15)); }
        if (hole > 0) c.lerp(C.hole, Math.min(1, hole * 1.6));
      } else if (d < hw + 0.9) {
        c.copy(C.gravel).lerp(C.asphaltDark, 0.15 + 0.15 * n);
      } else {
        c.copy(C.grass).lerp(C.grassDark, 0.5 + 0.5 * n);
        const edge = Math.max(Math.abs(x) - (TRACK.areaX - 10), Math.abs(z) - (TRACK.areaZ - 10));
        if (edge > 0) c.lerp(C.berm, Math.min(1, edge / 6));
        if (h > 0.6 && Math.abs(z - HILL.z) < 16) c.lerp(C.hill, 0.5);
      }
      col[i] = c.r; col[i + 1] = c.g; col[i + 2] = c.b;
      i += 3;
    }
  }
  const idx: number[] = [];
  for (let r = 0; r < nz; r++) {
    for (let q = 0; q < nx; q++) {
      const a = r * (nx + 1) + q, b = a + 1, cc = a + nx + 1, dd = cc + 1;
      idx.push(a, cc, b, b, cc, dd);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, vertexColorMaterial());
  mesh.receiveShadow = true;
  mesh.name = 'ground';
  return mesh;
}

// ------------------------------------------------------------------ markings

/** A flat strip following the road from s0 to s1, offset sideways by o0..o1 (+ = left of travel). */
function ribbon(s0: number, s1: number, o0: number, o1: number, color: string, lift = 0.025): THREE.Mesh {
  const pos: number[] = [];
  const step = 0.5;
  const n = Math.max(1, Math.ceil((s1 - s0) / step));
  for (let k = 0; k <= n; k++) {
    const s = s0 + ((s1 - s0) * k) / n;
    const p = pointAt(s);
    const lx = p.dz, lz = -p.dx; // left of the direction of travel
    for (const o of [o0, o1]) {
      const x = p.x + lx * o, z = p.z + lz * o;
      pos.push(x, groundHeight(x, z) + lift, z);
    }
  }
  const idx: number[] = [];
  // o1 > o0 (left of o0), so this winding faces up.
  for (let k = 0; k < n; k++) { const a = k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, material(color));
  mesh.receiveShadow = true;
  return mesh;
}

function roadMarkings(s: THREE.Group) {
  const hw = TRACK.roadWidth / 2, L = SECTIONS.length;
  // Edge lines all the way round.
  s.add(ribbon(0, L, hw - 0.35, hw - 0.2, '#f1efe6'));
  s.add(ribbon(0, L, -hw + 0.2, -hw + 0.35, '#f1efe6'));
  // Centre dashes on the straights.
  for (let d = 0; d < L; d += 4) {
    if (zoneAt(d) === 'corner' || zoneAt(d + 2) === 'corner') continue;
    s.add(ribbon(d, d + 2, -0.08, 0.08, '#f4f1e6'));
  }
  // Red and white kerbs on the inside and outside of every bend.
  for (const k of ['sw', 'nw', 'ne', 'se']) {
    const [a, b] = SECTIONS[k];
    for (let d = a - 3, j = 0; d < b + 3; d += 1.2, j++) {
      const color = j % 2 ? '#ffffff' : '#e2524a';
      s.add(ribbon(d, d + 1.2, hw, hw + 0.55, color, 0.05));
      s.add(ribbon(d, d + 1.2, -hw - 0.55, -hw, color, 0.05));
    }
  }
  // Chequered start line.
  const sq = 0.5;
  for (let col = 0; col < TRACK.roadWidth / sq; col++) {
    for (let row = 0; row < 2; row++) {
      const s0 = 6 + row * sq, o = -hw + col * sq;
      s.add(ribbon(s0, s0 + sq, o, o + sq, (row + col) % 2 ? '#222' : '#fff', 0.03));
    }
  }
  // Warning chevrons before the bumps and the hill.
  for (const [s0, label] of [[SECTIONS.south[0] + 20, 'bump'], [SECTIONS.north[0] + 22, 'hill']] as const) {
    for (let j = 0; j < 3; j++) s.add(ribbon(s0 + j * 1.4, s0 + j * 1.4 + 0.5, -hw + 0.6, hw - 0.6, label === 'bump' ? '#ffd23f' : '#ff9f1c', 0.03));
  }
}

// ------------------------------------------------------------------ solids

function buildBumps(s: THREE.Group) {
  const r = TRACK.bumpRadius, w = TRACK.roadWidth, segs = 8;
  for (const b of bumps()) {
    const yaw = Math.atan2(b.ax, b.az);
    const y = groundHeight(b.x, b.z) - r + TRACK.bumpHeight;
    for (let k = 0; k < segs; k++) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, w / segs, 18), material(k % 2 ? '#2b2d42' : '#ffd23f'));
      // Cylinder axis Y -> across the road.
      m.rotation.set(Math.PI / 2, 0, 0, 'XYZ');
      const holder = new THREE.Group();
      holder.rotation.y = yaw;
      holder.position.set(b.x, y, b.z);
      m.position.z = -w / 2 + (k + 0.5) * (w / segs);
      holder.add(m);
      s.add(holder);
    }
  }
}

function buildKicker(s: THREE.Group) {
  const k = KICKER;
  const geo = new ConvexGeometry(kickerPoints().map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const ramp = new THREE.Mesh(geo, material('#c98d4e'));
  ramp.position.set(k.x, groundHeight(k.x, k.z), k.z);
  s.add(ramp);
  // Planks and hazard stripes on the lip, so it reads as a ramp at a glance.
  const ang = Math.atan2(k.height, k.length);
  for (let j = 1; j < 6; j++) {
    const t = j / 6;
    const plank = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.03, k.width * 0.98), material('#a46c35'));
    plank.position.set(k.x + k.length / 2 - t * k.length, groundHeight(k.x, k.z) + t * k.height + 0.03, k.z);
    plank.rotation.z = -ang;
    s.add(plank);
  }
  for (let j = 0; j < 6; j++) {
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, k.width / 6), material(j % 2 ? '#2b2d42' : '#ffd23f'));
    stripe.position.set(k.x - k.length / 2 - 0.02, groundHeight(k.x, k.z) + k.height - 0.12, k.z - k.width / 2 + (j + 0.5) * (k.width / 6));
    s.add(stripe);
  }
}

function placeProp(s: THREE.Group, g: THREE.Object3D, x: number, z: number, yaw = 0, scale = 1) {
  g.position.set(x, groundHeight(x, z), z);
  g.rotation.y = yaw;
  g.scale.setScalar(scale);
  s.add(g);
}

function buildProps(s: THREE.Group) {
  const rng = new Rng(77);
  const tree = (k: number) => partsGroup([
    { shape: 'cyl', size: [0.35, 1.6, 0.35], pos: [0, 0.8, 0], color: '#7a5434' },
    { shape: 'ball', size: [2.4, 2.4, 2.4], pos: [0, 2.6, 0], color: k ? '#4fa64a' : '#5aa44a' },
    { shape: 'ball', size: [1.6, 1.6, 1.6], pos: [0.6, 3.4, 0.3], color: '#5cb655' },
  ]);
  const pine = () => partsGroup([
    { shape: 'cyl', size: [0.3, 1.2, 0.3], pos: [0, 0.6, 0], color: '#6d4a2c' },
    { shape: 'cone', size: [2.2, 2.4, 2.2], pos: [0, 2.0, 0], color: '#3f8f4a' },
    { shape: 'cone', size: [1.6, 2.0, 1.6], pos: [0, 3.2, 0], color: '#47a052' },
  ]);
  // Trees: outside the loop and scattered in the infield, never on the road or the ramp.
  let placed = 0;
  for (let tries = 0; tries < 900 && placed < 85; tries++) {
    const x = rng.range(-TRACK.areaX + 4, TRACK.areaX - 4), z = rng.range(-TRACK.areaZ + 4, TRACK.areaZ - 4);
    if (distToRoad(x, z) < TRACK.roadWidth / 2 + 5) continue;
    if (Math.hypot(x - KICKER.x, z - KICKER.z) < 9) continue;
    if (Math.abs(x - START.x) < 6 && Math.abs(z - START.z) < 9) continue;
    placeProp(s, rng.next() < 0.4 ? pine() : tree(placed % 2), x, z, rng.range(0, 6.28), rng.range(0.8, 1.4));
    placed++;
  }
  // Cones on the inside of each bend.
  for (const k of ['sw', 'nw', 'ne', 'se']) {
    const [a, b] = SECTIONS[k];
    for (let d = a; d <= b; d += (b - a) / 4) {
      const p = pointAt(d);
      const lx = p.dz, lz = -p.dx;
      // Cones on the side nearer the middle of the loop, bales on the other.
      const sx = p.x + lx * (TRACK.roadWidth / 2 + 1.1), sz = p.z + lz * (TRACK.roadWidth / 2 + 1.1);
      const ox = p.x - lx * (TRACK.roadWidth / 2 + 1.1), oz = p.z - lz * (TRACK.roadWidth / 2 + 1.1);
      const [cx, cz] = Math.hypot(sx, sz) < Math.hypot(ox, oz) ? [sx, sz] : [ox, oz];
      placeProp(s, partsGroup([
        { shape: 'box', size: [0.45, 0.04, 0.45], pos: [0, 0.02, 0], color: '#ff7b1c' },
        { shape: 'cone', size: [0.34, 0.6, 0.34], pos: [0, 0.32, 0], color: '#ff7b1c' },
        { shape: 'cyl', size: [0.23, 0.08, 0.23], pos: [0, 0.36, 0], color: '#ffffff' },
      ]), cx, cz);
      // Hay bales on the outside, where you'd fly off.
      const [hx, hz] = cx === sx ? [ox, oz] : [sx, sz];
      const hx2 = hx + (hx - p.x) * 0.25, hz2 = hz + (hz - p.z) * 0.25;
      placeProp(s, partsGroup([
        { shape: 'cyl', size: [1.1, 1.0, 1.1], pos: [0, 0.55, 0], rot: [Math.PI / 2, 0, 0], color: '#e3c069' },
        { shape: 'cyl', size: [0.9, 1.02, 0.9], pos: [0, 0.55, 0], rot: [Math.PI / 2, 0, 0], color: '#d4ad52' },
      ]), hx2, hz2, Math.atan2(p.dx, p.dz));
    }
  }
  // Signs: bumps, potholes, hill.
  const sign = (color: string) => partsGroup([
    { shape: 'cyl', size: [0.08, 1.6, 0.08], pos: [0, 0.8, 0], color: '#9aa3ad' },
    { shape: 'box', size: [0.75, 0.75, 0.05], pos: [0, 1.75, 0], rot: [0, 0, Math.PI / 4], color: '#ffffff' },
    { shape: 'box', size: [0.62, 0.62, 0.06], pos: [0, 1.75, 0], rot: [0, 0, Math.PI / 4], color },
  ]);
  for (const [s0, color] of [[SECTIONS.south[0] + 18, '#ffd23f'], [SECTIONS.west[0] + 1, '#e2524a'], [SECTIONS.north[0] + 20, '#ff9f1c'], [SECTIONS.east[0] + 1, '#ffd23f']] as const) {
    const p = pointAt(s0);
    const lx = p.dz, lz = -p.dx;
    const x = p.x - lx * (TRACK.roadWidth / 2 + 1.6), z = p.z - lz * (TRACK.roadWidth / 2 + 1.6);
    placeProp(s, sign(color), x, z, Math.atan2(-p.dx, -p.dz));
  }
  // Start gantry over the road.
  const p = pointAt(6.5);
  const lx = p.dz, lz = -p.dx, hw = TRACK.roadWidth / 2 + 0.8;
  for (const o of [-hw, hw]) {
    const x = p.x + lx * o, z = p.z + lz * o;
    placeProp(s, partsGroup([{ shape: 'box', size: [0.3, 4.6, 0.3], pos: [0, 2.3, 0], color: '#3b4150' }]), x, z);
  }
  // A couple of houses outside the berm for scale.
  const house = (wall: string, roof: string) => partsGroup([
    { shape: 'box', size: [7, 4.5, 6], pos: [0, 2.25, 0], color: wall },
    { shape: 'cone', size: [7.2, 2.6, 7.2], pos: [0, 5.8, 0], rot: [0, Math.PI / 4, 0], color: roof },
    { shape: 'box', size: [1.2, 2.2, 0.1], pos: [0, 1.1, 3.01], color: '#5b3a29' },
    { shape: 'box', size: [1.4, 1.1, 0.1], pos: [-2, 3.1, 3.01], color: '#a8dcf0' },
    { shape: 'box', size: [1.4, 1.1, 0.1], pos: [2, 3.1, 3.01], color: '#a8dcf0' },
  ]);
  placeProp(s, house('#f2d7b6', '#c4553a'), 30, 44, Math.PI);
  placeProp(s, house('#d8e6f0', '#5c6f8c'), -36, 44, Math.PI);
  placeProp(s, house('#f7e7a8', '#a0483a'), 72, -4, -Math.PI / 2);
  placeProp(s, house('#e9d3c4', '#6b4c3b'), -2, -44, 0);
}

/** The banner across the start gantry (a canvas texture; separate so it keeps its own material). */
function startBanner(): THREE.Mesh {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 96;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#ff6b4a'; g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#fffdf6'; g.fillRect(0, 8, 512, 4); g.fillRect(0, 84, 512, 4);
  g.font = 'bold 52px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('OVERPACKED TEST TRACK', 256, 50);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const w = TRACK.roadWidth + 1.9;
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, w * (96 / 512), 0.12), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 }));
  const p = pointAt(6.5);
  mesh.position.set(p.x, groundHeight(p.x, p.z) + 4.3, p.z);
  mesh.rotation.y = Math.atan2(p.dx, p.dz);
  mesh.castShadow = true;
  return mesh;
}
