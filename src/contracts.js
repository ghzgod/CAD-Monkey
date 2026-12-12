// Shapes passed between the modules. Types only, no code. Every unit is SI (m, kg, s, N, K, Pa, rad) unless a
// name says otherwise.
//
// Frames
//   World:  y up, x east, z south, metres. Launch pad base at the origin, ground at y = 0. Field altitude above
//           sea level is separate (Environment.altitude) and only feeds the atmosphere.
//   Model:  the assembled rocket in its flight configuration. +Y points along the axis toward the nose, the axis
//           runs through x = z = 0, and y = 0 is the aft-most point. The body frame of the 6-DOF sim is this same
//           frame. The attitude quaternion maps model to world.
//   Station s: distance from the nose tip, aft positive (Barrowman convention). s = length - y.

/**
 * @typedef {Object} Part  one printed piece (or a sub-assembly of touching pieces)
 * @property {string} id
 * @property {string} name                 shown in the parts list
 * @property {'nose'|'body'|'transition'|'coupler'|'ring'|'mount'|'fin'|'fincan'|'lug'|'leg'|'gridfin'|'engine'|'cover'|'decor'|'unknown'} role
 * @property {number} triCount
 * @property {Float32Array} positions      xyz per vertex, metres, in the part's own frame
 * @property {Float32Array} normals
 * @property {Uint32Array} indices
 * @property {Float32Array} display        4x4 column-major, part frame to the file's layout (metres)
 * @property {Float32Array} assembled      4x4 column-major, part frame to model frame (stowed pose)
 * @property {number} confidence           0..1 for the assembled placement
 * @property {number} volume               solid volume, m^3
 * @property {number} area                 surface area, m^2
 * @property {number[]} centroid           solid centroid in the part frame
 * @property {{ n: number, index: number } | null} symmetry   member index of an n-fold set
 * @property {FlightState} flight
 */

/**
 * @typedef {Object} FlightState  how a part sits when the rocket flies
 * @property {boolean} removed                         taken off before flight (twist-off cover, display stand)
 * @property {{ pivot: number[], axis: number[], stowed: number, deployed: number } | null} hinge
 *           pivot and axis in the model frame; angles in rad; flight uses `deployed`
 */

/**
 * @typedef {Object} Problem  a missing-part or assembly finding
 * @property {'no-nose'|'no-mount'|'loose-fit'|'unstable'|'no-recovery-bay'|'no-launch-guide'|'unmated'|'outlier'|'thin-wall'} code
 * @property {'block'|'warn'|'info'} severity
 * @property {string} message              short, plain words
 * @property {string[]} partIds            parts to highlight
 * @property {Fix | null} fix
 */

/**
 * @typedef {Object} Fix  a virtual part the user can add; drawn translucent, counted by physics
 * @property {'fins'|'mount'|'lug'|'noseWeight'} kind
 * @property {Object} params               kind-specific dimensions (fins: n, rootChord, tipChord, span, sweep, thickness, s0)
 */

/**
 * @typedef {Object} RocketModel  output of src/import, input to hangar and field
 * @property {string} fileHash             sha-256 of the dropped bytes; key for saved assembly configs
 * @property {string} fileName
 * @property {number} unitScale            file units to metres (0.001 for mm)
 * @property {Part[]} parts
 * @property {string[]} ignored            part ids rejected as outliers (restorable)
 * @property {Problem[]} problems
 * @property {Fix[]} fixes                 fixes the user accepted
 * @property {RocketSpec} spec             aero and mass description of the flight configuration
 */

/**
 * @typedef {Object} RocketSpec  what the physics needs, derived from the flight configuration
 * @property {number} length                               nose tip to aft end, m
 * @property {number} refRadius                            max body radius, m (reference area = pi r^2)
 * @property {BodySegment[]} body                          nose first, contiguous
 * @property {FinSet[]} finSets                            includes unfolded legs and accepted fin fixes
 * @property {Protuberance[]} protuberances                lugs, rail buttons, grid fins, stowed decor
 * @property {{ mass: number, cg: number, Ixx: number, Iyy: number }} dry
 *           without motor and recovery. cg is a station. Ixx about the long axis, Iyy transverse about the cg
 * @property {{ sAft: number, innerDiameter: number, length: number, wall: number } | null} mount
 * @property {number} roughness                            equivalent sand-grain roughness, m (from layer height)
 * @property {{ bayLength: number, bayDiameter: number, sBay: number } | null} recoveryBay
 * @property {{ mass: number, cg: number, Ia: number, It: number, partId: string } | null} [noseCone]   the nose cone as its own body: mass, cg station from the tip, axial and transverse inertia about its cg
 * @property {{ cordLength?: number, cordDiameter?: number, chuteFromNose?: number }} [recovery]   shock cord: length (default 3 x the airframe length), nylon diameter (default 3 mm), canopy attachment as a fraction of the cord measured from the nose (default 0.25)
 * @property {Print} print
 */

/**
 * @typedef {Object} BodySegment
 * @property {'nose'|'tube'|'transition'} type
 * @property {number} s0                                   start station
 * @property {number} length
 * @property {number} r0                                   radius at s0
 * @property {number} r1                                   radius at s0 + length
 * @property {'cone'|'ogive'|'parabolic'|'haack'|'elliptical'|'profile'} shape
 * @property {number[][]} [profile]                        [[s, r], ...] measured from the mesh when shape is 'profile'
 */

/**
 * @typedef {Object} FinSet  trapezoidal planform (legs and grid fins are fitted to the closest trapezoid)
 * @property {number} n
 * @property {number} s0                                   root leading-edge station
 * @property {number} rootChord
 * @property {number} tipChord
 * @property {number} span
 * @property {number} sweep                                leading-edge sweep length, m
 * @property {number} thickness
 * @property {number} bodyRadius                           body radius at the root
 * @property {number} cant                                 rad
 * @property {number} misalignment                         rad, 1-sigma, per fin
 * @property {'square'|'rounded'|'airfoil'} crossSection
 * @property {string} [partId]
 */

/**
 * @typedef {Object} Protuberance
 * @property {number} s
 * @property {number} frontalArea
 * @property {number} wetArea
 * @property {number} length
 */

/**
 * @typedef {Object} Print  how the parts are printed
 * @property {string} filament                             key into data/filaments.json
 * @property {number} layerHeight                          m
 * @property {number} walls                                perimeter count
 * @property {number} lineWidth                            m
 * @property {number} infill                               0..1
 */

/**
 * @typedef {Object} Launch  everything the user sets on the launch screen
 * @property {string} motorId                              key into data/motors/index.json
 * @property {number} delay                                ejection delay chosen, s (from the motor's options)
 * @property {'ejection'|'apogee'} deploy                  motor ejection charge or an altimeter
 * @property {{ diameter: number, cd: number, mass: number }} parachute
 * @property {{ length: number, angle: number, heading: number }} rail   rod or rail; angle from vertical, rad
 * @property {Environment} env
 * @property {MonkeyPlan} monkey
 * @property {number} seed                                 uint32; same seed, same flight
 */

/**
 * @typedef {Object} Environment
 * @property {number} altitude                             field elevation above sea level, m
 * @property {number} temperature                          ground air, K
 * @property {number} pressure                             ground station pressure, Pa
 * @property {number} humidity                             0..1 relative
 * @property {number} windSpeed                            at 10 m, m/s
 * @property {number} windFrom                             direction the wind blows from, rad clockwise from north
 * @property {number} gustiness                            turbulence intensity 0..1
 * @property {number} cloud                                cover 0..1 (render only)
 * @property {number} rain                                 0..1 (render; also wets the grass)
 * @property {{ latitude: number, dayOfYear: number, hour: number }} sun
 */

/**
 * @typedef {Object} MonkeyPlan
 * @property {boolean} ride                                holds on to the side at launch
 * @property {'umbrella'|'parachute'} canopy
 */

/**
 * @typedef {Object} FlightResult  output of src/physics/simulate
 * @property {number} dt                                   sample spacing of `samples`, s
 * @property {Float32Array} samples                        packed, SAMPLE_STRIDE floats per sample (see src/physics/sample.js)
 * @property {FlightEvent[]} events
 * @property {Failure[]} failures
 * @property {Thermal} thermal
 * @property {MonkeyFlight | null} monkey
 * @property {Rating} rating
 * @property {{ apogee: number, maxSpeed: number, maxMach: number, maxAccel: number, railExitSpeed: number,
 *              timeToApogee: number, flightTime: number, landing: number[], landingDistance: number,
 *              descentRate: number, staticMargin: number }} summary
 */

/**
 * @typedef {Object} FlightEvent
 * @property {'ignition'|'railExit'|'burnout'|'apogee'|'ejection'|'deploy'|'monkeyRelease'|'landing'} type
 * @property {number} t
 * @property {string} [detail]
 */

/**
 * @typedef {Object} Failure  something real physics broke
 * @property {'flutter'|'mountSoftening'|'motorKickout'|'buckling'|'couplerShear'|'unstable'|'noDeploy'|'landingDamage'|'cato'} type
 * @property {number} t
 * @property {string[]} partIds
 * @property {number} [angle]                              rad around the axis where it happened
 * @property {number} [s]                                  station where it happened
 * @property {string} message
 */

/**
 * @typedef {Object} Thermal  mount wall temperature around and along the motor, for the melt visual
 * @property {number[]} stations                           m
 * @property {number} bins                                 angular bins around the axis
 * @property {number} dt
 * @property {Float32Array} T                              [time][station][bin], K
 * @property {{ s0: number, s1: number, a0: number, a1: number, peak: number }[]} softened
 */

/**
 * @typedef {Object} MonkeyFlight
 * @property {number} dt
 * @property {Float32Array} samples                        x, y, z, vx, vy, vz, canopyOpen 0..1, per sample
 * @property {number} tRelease
 * @property {'hypoxia'|'apogee'|'ground'} reason
 * @property {number} tCanopy
 * @property {number} tLanding
 * @property {number[]} landing
 */

/**
 * @typedef {Object} Rating  0..100 per category; grade A..F overall
 * @property {number} stability
 * @property {number} structure
 * @property {number} heat
 * @property {number} recovery
 * @property {number} performance
 * @property {number} overall
 * @property {string} grade
 * @property {string[]} notes                              one short line per finding
 */

export {};
