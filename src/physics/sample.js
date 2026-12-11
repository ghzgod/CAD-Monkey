/**
 * Packed flight samples. FlightResult.samples is a Float32Array of SAMPLE_STRIDE floats per sample, spaced
 * FlightResult.dt = 1/120 s apart, sample i at t = i * dt (the first sample is t = 0 on the pad).
 *
 * Layout (offsets into one sample):
 *   0        t                   s
 *   1..3     position            x y z of the MODEL ORIGIN (aft end of the rocket), world frame, m
 *   4..7     quaternion          x y z w, model frame to world
 *   8..10    velocity            vx vy vz of the model origin, m/s (rigid body, so origin velocity, not cg velocity)
 *   11..13   angular velocity    wx wy wz in the MODEL frame, rad/s
 *   14       mass                kg
 *   15       cg station          m from the nose tip
 *   16       thrust              N
 *   17       drag                N, aerodynamic force along the air-relative velocity (parachute included)
 *   18       mach
 *   19       alpha               rad, angle between the axis and the air-relative velocity
 *   20       parachute           inflation 0..1
 *   21       motor burning       1 while the motor is burning, else 0
 */
export const SAMPLE_STRIDE = 22;
export const SAMPLE_DT = 1 / 120;

export const S = {
  t: 0, x: 1, y: 2, z: 3, qx: 4, qy: 5, qz: 6, qw: 7, vx: 8, vy: 9, vz: 10, wx: 11, wy: 12, wz: 13,
  mass: 14, cg: 15, thrust: 16, drag: 17, mach: 18, alpha: 19, chute: 20, burning: 21,
};

/** @param {Float32Array} samples @param {number} i @param {number} field offset */
export const get = (samples, i, field) => samples[i * SAMPLE_STRIDE + field];
export const count = (samples) => Math.floor(samples.length / SAMPLE_STRIDE);
