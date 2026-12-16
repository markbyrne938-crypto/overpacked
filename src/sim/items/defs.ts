/**
 * Items are pure data. To add an item, append an ItemDef: the simulation builds
 * colliders from parts with collide !== false, and the client builds meshes from
 * every part. Local frame: +X right, +Y up, +Z front. Origin = body centre.
 *
 * size is the part's bounding dimensions [x, y, z]:
 *   box: full extents; cyl / cone: [diameter, height, diameter]; ball: [diameter, *, *]
 */
export type PartShape = 'box' | 'cyl' | 'ball' | 'cone';

export interface ItemPart {
  shape: PartShape;
  size: [number, number, number];
  pos?: [number, number, number];
  rot?: [number, number, number]; // Euler XYZ, radians
  color: string;
  collide?: boolean; // default true. Decorative parts set false.
  round?: number; // rounded box corner radius (render + collider)
}

export type CarryMode = 'one' | 'two';

export interface ItemDef {
  id: string;
  name: string;
  /** Simulation mass (kg). Kept within a ~1:15 ratio to stay stable. */
  mass: number;
  /** Weight shown on the invoice, purely cosmetic. */
  displayKg: number;
  value: number; // pounds
  /** Contact force (N) above which the item takes damage. Lower = more fragile. */
  fragility: number;
  carry: CarryMode;
  friction: number;
  restitution: number;
  /** Physical quirk, implemented in milestone 3. */
  quirk: string;
  parts: ItemPart[];
}

export const ITEM_DEFS: ItemDef[] = [
  {
    id: 'sofa',
    name: 'Sofa',
    mass: 55,
    displayKg: 70,
    value: 450,
    fragility: 9000,
    carry: 'two',
    friction: 0.75,
    restitution: 0.05,
    quirk: 'cushions-pop',
    parts: [
      { shape: 'box', size: [2.0, 0.42, 0.9], pos: [0, -0.21, 0], color: '#e0a526', round: 0.08 },
      { shape: 'box', size: [2.0, 0.5, 0.24], pos: [0, 0.25, -0.33], color: '#d39418', round: 0.08 },
      { shape: 'box', size: [0.22, 0.3, 0.9], pos: [-0.89, 0.13, 0], color: '#d39418', round: 0.06 },
      { shape: 'box', size: [0.22, 0.3, 0.9], pos: [0.89, 0.13, 0], color: '#d39418', round: 0.06 },
      { shape: 'box', size: [0.75, 0.12, 0.6], pos: [-0.4, 0.05, 0.1], color: '#f2c14e', collide: false, round: 0.05 },
      { shape: 'box', size: [0.75, 0.12, 0.6], pos: [0.4, 0.05, 0.1], color: '#f2c14e', collide: false, round: 0.05 },
    ],
  },
  {
    id: 'fridge',
    name: 'Fridge',
    mass: 70,
    displayKg: 95,
    value: 800,
    fragility: 11000,
    carry: 'two',
    friction: 0.55,
    restitution: 0.05,
    quirk: 'door-swings',
    parts: [
      { shape: 'box', size: [0.8, 1.8, 0.72], color: '#e8f1f5', round: 0.06 },
      { shape: 'box', size: [0.05, 0.4, 0.06], pos: [0.3, 0.45, 0.38], color: '#8a9aa6', collide: false },
      { shape: 'box', size: [0.05, 0.25, 0.06], pos: [0.3, -0.35, 0.38], color: '#8a9aa6', collide: false },
      { shape: 'box', size: [0.78, 0.02, 0.02], pos: [0, 0.12, 0.365], color: '#b8c6cf', collide: false },
    ],
  },
  {
    id: 'mattress',
    name: 'Mattress',
    mass: 14,
    displayKg: 25,
    value: 300,
    fragility: 20000,
    carry: 'one',
    friction: 0.9,
    restitution: 0.25,
    quirk: 'floppy',
    parts: [
      { shape: 'box', size: [1.4, 0.24, 1.95], color: '#f4f0f8', round: 0.1 },
      { shape: 'box', size: [1.3, 0.02, 1.85], pos: [0, 0.12, 0], color: '#b9a7e0', collide: false },
    ],
  },
  {
    id: 'lamp',
    name: 'Floor lamp',
    mass: 5,
    displayKg: 6,
    value: 120,
    fragility: 900,
    carry: 'one',
    friction: 0.6,
    restitution: 0.1,
    quirk: 'topples',
    parts: [
      { shape: 'cyl', size: [0.46, 0.06, 0.46], pos: [0, -0.8, 0], color: '#333a45' },
      { shape: 'cyl', size: [0.07, 1.45, 0.07], pos: [0, -0.05, 0], color: '#5a6270' },
      { shape: 'cyl', size: [0.56, 0.36, 0.56], pos: [0, 0.68, 0], color: '#ffe08a' },
    ],
  },
  {
    id: 'gnome',
    name: 'Giant garden gnome',
    mass: 18,
    displayKg: 40,
    value: 200,
    fragility: 2500,
    carry: 'one',
    friction: 0.6,
    restitution: 0.15,
    quirk: 'indestructible-smile',
    parts: [
      { shape: 'cyl', size: [0.62, 0.55, 0.62], pos: [0, -0.28, 0], color: '#2f7de1' },
      { shape: 'ball', size: [0.42, 0.42, 0.42], pos: [0, 0.14, 0], color: '#ffd2a6' },
      { shape: 'cone', size: [0.48, 0.5, 0.48], pos: [0, 0.5, 0], color: '#e23b3b' },
      { shape: 'cone', size: [0.36, 0.3, 0.36], pos: [0, -0.02, 0.1], rot: [Math.PI, 0, 0], color: '#ffffff', collide: false },
      { shape: 'ball', size: [0.1, 0.1, 0.1], pos: [0, 0.14, 0.21], color: '#ff9a8a', collide: false },
    ],
  },
];

export const MILESTONE1_ITEMS = ['sofa', 'fridge', 'mattress', 'lamp', 'gnome'];

export function getItemDef(id: string): ItemDef {
  const d = ITEM_DEFS.find((i) => i.id === id);
  if (!d) throw new Error(`Unknown item: ${id}`);
  return d;
}
