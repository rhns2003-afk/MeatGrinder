// Central place to tune the Tiger H1's movement feel. Distances use metres;
// speeds use metres per second; acceleration uses metres per second squared.
export const TIGER_TUNING = Object.freeze({
  forwardTopSpeed: 6.0,
  reverseTopSpeed: 2.2,
  forwardAcceleration: 2.0,
  reverseAcceleration: 1.2,
  coastingDeceleration: 1.2,
  hullTurnRate: 0.45, // radians per second
  turretTurnRate: 0.22, // radians per second, about 6 degrees per second
  turretTurnRateEngineOffMultiplier: 0.5,
});
