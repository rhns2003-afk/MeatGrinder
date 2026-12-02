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
  aimingGunMinElevation: -0.14, // radians
  aimingGunMaxElevation: 0.26, // radians
  aimingGunElevationRate: 0.35, // radians per second
  aimingStationarySpeedThreshold: 0.12, // m/s; below this, accuracy is highest
  aimingSlowSpeedThreshold: 2.4, // m/s; includes the tank's reverse speed
  aimingBracketStillScale: 0.65,
  aimingBracketSlowScale: 1.0,
  aimingBracketMovingScale: 1.6,
  aimingBracketScaleResponse: 3.5, // higher values settle to each size faster
  aimingSpreadStationary: 0.0017, // radians
  aimingSpreadSlow: 0.012, // radians
  aimingSpreadMoving: 0.045, // radians
  baseReloadSeconds: 5.0,
  barrelRecoilImpulse: 4.2, // metres per second added to the barrel's spring
  barrelRecoilSpring: 110,
  barrelRecoilDamping: 20,
  hullRecoilImpulse: 0.55, // subtle visual-only body kick
  hullRecoilSpring: 55,
  hullRecoilDamping: 13,
});
