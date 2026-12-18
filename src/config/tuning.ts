/**
 * Every tunable number lives here. The debug panel (backtick key) edits this
 * object live; the simulation reads it every step, so most changes apply at once.
 * Units: metres, seconds, kilograms (simulation mass, not display weight).
 */
export const TUNING = {
  round: {
    countdown: 3, // "3, 2, 1, GO!" before the clock starts (s); players can't move yet
    packTime: 60, // time to load the van (s)
    allPackedHold: 1, // everything must stay in the van this long to finish early (s)
    loadedPause: 2.5, // "Van loaded!" before the drive starts (s)
    driveTime: 75, // the customer expects you within this (s); after that you're late
    lateLimit: 45, // give up this long after the deadline (s)
    laps: 1, // laps of the test track to the delivery (the real route comes later)
    arriveHold: 2.5, // after crossing the line: the van stops and things settle before the invoice (s)
  },
  damage: {
    perHit: 0.25, // damage per hit at twice the item's fragility force (0..1 of its value)
    maxPerHit: 0.6, // one hit never does more than this
    cooldown: 0.4, // s between counted hits on one item (a steady squeeze isn't a new hit each tick)
  },
  pay: {
    lateFeePerSecond: 4, // £ off for each second late
    leftBehindRate: 0.5, // £ off per item never packed, as a share of its value ("second trip")
  },
  drive: {
    chassisMass: 650, // van alone (players weigh 55, the fridge 70)
    groundClearance: 0.3, // chassis bottom above the road at rest (van frame)
    comDrop: 0.45, // lower the centre of mass this far below the geometric one: hard to roll, still leans
    engineForce: 1600, // per driven (rear) wheel
    reverseForce: 1300,
    brakeForce: 34, // per wheel (impulse per tick)
    handbrakeForce: 60, // rear wheels only
    rollingBrake: 3, // gentle slow-down with no pedal pressed
    topSpeed: 17, // m/s (about 60 km/h)
    reverseSpeed: 5,
    steerLow: 0.6, // max steering angle at walking pace (rad)
    steerHigh: 0.2, // ...and at top speed
    steerRate: 3.2, // how fast the wheels turn (rad/s)
    wheelRadius: 0.38,
    suspensionRest: 0.35,
    suspensionTravel: 0.32,
    suspensionStiffness: 30, // per kg of van
    suspensionCompression: 2.2,
    suspensionRelaxation: 2.8,
    maxSuspensionForce: 100000,
    frictionSlip: 1.6, // tyre grip; lower = more sliding
    sideFrictionStiffness: 1,
    angularDamping: 0.6,
    downforce: 0.15, // extra push into the road (m/s² per m/s of speed), so it doesn't float off every bump
    flipRecoverTime: 2, // seconds on its side before it's put back on its wheels
  },
  ride: {
    footingAccel: 7, // how hard you can follow the van floor (m/s²): brake harder and you stumble
    braceAccel: 48, // ...while holding BRACE
    rescueDistance: 22, // fell out and this far from the van...
    rescueTime: 4, // ...for this long: put back in the van
    airRefFade: 1.2, // s: while airborne you keep the van's motion, fading over this time
  },
  world: {
    gravity: 20, // stronger than Earth for a snappy, toy-like feel
    solverIterations: 6,
    killY: -6, // anything below this is recovered
    maxLinearSpeed: 28, // hard cap for any dynamic body (m/s)
    maxAngularSpeed: 18, // rad/s
  },
  player: {
    radius: 0.38,
    halfHeight: 0.32, // capsule cylinder half-height
    mass: 55,
    moveSpeed: 5.2,
    groundAccel: 38, // how fast we reach target speed on the ground
    airAccel: 9,
    jumpSpeed: 7.2,
    groundRayExtra: 0.14, // ground check reaches this far below the feet
    linearDamping: 0.05,
    turnRate: 14, // rad/s towards move direction
    carryHeavySpeedMul: 0.55, // speed with a two-player item held
    carryDragSpeedMul: 0.3, // speed when dragging a two-player item alone
    tugReaction: 0.6, // share of hold force pushed back onto the holder
  },
  grab: {
    reach: 0.95, // from the hand point to the item surface
    handForward: 0.55,
    handHeight: 0.15,
    holdForward: 0.62, // where the grabbed point is pulled to, in front of the chest
    holdHeight: 0.35,
    stiffness: 140, // spring accel per metre of error (scaled by item mass)
    damping: 18,
    oneHandAccel: 55, // max accel a holder can give a one-player item
    twoItemLiftShare: 0.68, // each holder supplies this * m * g on a two-player item
    twoItemHorizAccel: 7, // max horizontal accel per holder on a two-player item
    breakDistance: 1.25, // grip lost when grab point is this far from its target
    rotStiffness: 60,
    rotDamping: 9,
    rotMaxAccel: 40,
    twoHolderUprightStiffness: 10,
    twoCarryLift: 0.05, // extra hold height when two players share a heavy item
  },
  throw: {
    chargeTime: 0.8, // seconds to full charge
    minSpeed: 4,
    maxSpeed: 13,
    upAngle: 0.45, // radians above horizontal
    heavyMassRef: 20, // items heavier than this fly proportionally slower
    shoveImpulse: 260, // empty-handed throw = shove
    shoveRange: 1.3,
  },
  van: {
    // Geometry changes apply on restart (Backspace).
    cargoLength: 3.2,
    cargoWidth: 2.1,
    cargoHeight: 1.8,
    floorHeight: 0.62,
    wall: 0.1,
    cabLength: 1.6,
    rampLength: 1.7,
    posZ: -3.5, // rear opening position along Z (van points to -Z)
  },
  items: {
    linearDamping: 0.05,
    angularDamping: 0.4,
    ccdMaxSize: 0.6, // items with a smallest dimension under this get CCD
  },
  impacts: {
    eventThreshold: 900, // contact force (N) before we report an impact
    shakeForce: 9000,
  },
  camera: {
    fov: 50,
    pitch: 0.95, // radians below horizontal
    minDistance: 11,
    distancePerMetre: 0.9, // extra distance per metre of player spread
    follow: 4, // smoothing rate
    vanBias: 0.35, // how much the van pulls the framing towards it
  },
  render: {
    shadowMapSize: 2048,
    shadowArea: 16,
    pixelRatioMax: 2,
    squash: 0.18,
    // Phones/tablets (coarse pointer) start lower and adapt to hold 60 fps.
    mobilePixelRatioMax: 1.5,
    mobileShadowMapSize: 1024,
    adaptiveResolution: 1, // 1 = on: lower resolution when fps drops, raise it when there's headroom
    minPixelRatio: 0.75,
    targetFps: 55,
  },
};

export type Tuning = typeof TUNING;

/** Returns a deep copy of the defaults, used by "reset" in the debug panel. */
export const TUNING_DEFAULTS: Tuning = JSON.parse(JSON.stringify(TUNING));
