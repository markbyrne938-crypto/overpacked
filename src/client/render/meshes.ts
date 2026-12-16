import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ItemPart } from '../../sim/items/defs';

// Shared caches: identical parts reuse geometry and material.
const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.MeshStandardMaterial>();

export function material(color: string, opts: { transparent?: boolean } = {}): THREE.MeshStandardMaterial {
  const key = color + (opts.transparent ? 't' : '');
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.0, flatShading: false });
    if (opts.transparent) m.transparent = true;
    matCache.set(key, m);
  }
  return m;
}

export function partGeometry(p: ItemPart): THREE.BufferGeometry {
  const [x, y, z] = p.size;
  const key = `${p.shape}:${x}:${y}:${z}:${p.round ?? 0}`;
  let g = geoCache.get(key);
  if (g) return g;
  switch (p.shape) {
    case 'box':
      g = p.round ? new RoundedBoxGeometry(x, y, z, 2, Math.min(p.round, x / 2, y / 2, z / 2)) : new THREE.BoxGeometry(x, y, z);
      break;
    case 'cyl':
      g = new THREE.CylinderGeometry(x / 2, x / 2, y, 14);
      break;
    case 'cone':
      g = new THREE.ConeGeometry(x / 2, y, 14);
      break;
    case 'ball':
      g = new THREE.SphereGeometry(x / 2, 14, 10);
      break;
  }
  geoCache.set(key, g);
  return g;
}

export function partMesh(p: ItemPart): THREE.Mesh {
  const mesh = new THREE.Mesh(partGeometry(p), material(p.color));
  const [px, py, pz] = p.pos ?? [0, 0, 0];
  mesh.position.set(px, py, pz);
  if (p.rot) mesh.rotation.set(p.rot[0], p.rot[1], p.rot[2]);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** A group of meshes from a list of parts (items, the van, props). */
export function partsGroup(parts: ItemPart[]): THREE.Group {
  const g = new THREE.Group();
  for (const p of parts) g.add(partMesh(p));
  return g;
}

const _col = new THREE.Color();

/**
 * Bake every mesh under `root` into one geometry with per-vertex colours, in
 * root's local space. Turns dozens of draw calls into one (important on phones).
 */
export function bakeGroup(root: THREE.Object3D): THREE.BufferGeometry {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const geos: THREE.BufferGeometry[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    let g = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
    _col.copy((m.material as THREE.MeshStandardMaterial).color);
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { c[i * 3] = _col.r; c[i * 3 + 1] = _col.g; c[i * 3 + 2] = _col.b; }
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    geos.push(g);
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  if (!merged) throw new Error('bakeGroup: could not merge geometries');
  return merged;
}

/** One mesh, one draw call, for a whole parts list (items, props). */
export function bakedMesh(parts: ItemPart[] | THREE.Object3D, mat?: THREE.MeshStandardMaterial): THREE.Mesh {
  const root = Array.isArray(parts) ? partsGroup(parts) : parts;
  const mesh = new THREE.Mesh(bakeGroup(root), mat ?? vertexColorMaterial());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function vertexColorMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 });
}
