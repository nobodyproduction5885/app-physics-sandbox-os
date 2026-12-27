import type { Body, FluidCell, Qubit, UniverseParams, UniverseState } from "./types";
import { v } from "./vector";

function makeBody(
  id: string,
  x: number,
  y: number,
  vx: number,
  vy: number,
  mass: number,
  radius: number,
  color: string,
  dragCoefficient?: number,
  fixed = false,
  absorber = false
): Body {
  return {
    id,
    position: v(x, y),
    velocity: v(vx, vy),
    mass,
    radius,
    color,
    ...(dragCoefficient === undefined ? {} : { dragCoefficient }),
    ...(fixed ? { fixed: true } : {}),
    ...(absorber ? { absorber: true } : {})
  };
}

function makeQubit(
  id: string,
  alpha: number,
  beta: number,
  phase: number,
  x: number,
  y: number
): Qubit {
  return {
    id,
    alpha,
    beta,
    phase,
    position: v(x, y)
  };
}

function makeFluidGrid(width: number, height: number): FluidCell[][] {
  const grid: FluidCell[][] = [];
  for (let y = 0; y < height; y++) {
    grid[y] = [];
    for (let x = 0; x < width; x++) {
      grid[y][x] = {
        x,
        y,
        velocityX: 0,
        velocityY: 0,
        pressure: 0,
        density: 1
      };
    }
  }
  return grid;
}

export const defaultParams: UniverseParams = {
  G: 0.1,
  gravityExponent: 2.0,
  dt: 0.016,
  softening: 0.1,
  collisionPolicy: "elastic",
  restitution: 0.8,
  integrator: "velocity-verlet",
  accuracyMode: "interactive",
  substeps: 1
};

export const supportedPresetIds = [
  "near-newtonian",
  "inverse-cube",
  "repulsive-core",
  "aero-wind-tunnel",
  "circular-two-body",
  "elliptical-orbit",
  "equal-mass-binary",
  "hierarchical-moon-system",
  "binary-star-planet",
  "gravity-assist",
  "three-body-instability",
  "orbital-resonance",
  "controlled-collapse",
  "escape-trajectory",
  "capture-scenario",
  "collision-laboratory",
  "alternative-gravity-law"
] as const;

export type SupportedPresetId = (typeof supportedPresetIds)[number];

export const experimentalPresetIds = [
  "quantum-bell-state",
  "quantum-ghz-state",
  "fluid-flow",
  "fluid-turbulence"
] as const;

export type ExperimentalPresetId = (typeof experimentalPresetIds)[number];
export type PresetId = SupportedPresetId | ExperimentalPresetId;

export interface SupportedPresetDescriptor {
  id: SupportedPresetId;
  title: string;
  summary: string;
  observe: string;
  tryNext: string;
}

export const supportedPresetCatalog: readonly SupportedPresetDescriptor[] = [
  {
    id: "near-newtonian",
    title: "Near-Newtonian Orbits",
    summary: "A stable starting point for exploring orbital speed, mass, and distance.",
    observe: "Watch the two lighter bodies trace different orbital paths around the central mass.",
    tryNext: "Change one planet's velocity and compare how long the orbit remains bounded."
  },
  {
    id: "inverse-cube",
    title: "Inverse-Cube Chaos",
    summary: "A harsher toy gravity law that becomes unstable quickly at close range.",
    observe: "Small differences in position can produce sharply diverging trajectories.",
    tryNext: "Reduce the gravity exponent toward 2 and note when the system becomes less violent."
  },
  {
    id: "repulsive-core",
    title: "Repulsive Core",
    summary: "A speculative system with a negative gravity constant and outward acceleration.",
    observe: "Bodies are pushed away from the central mass instead of being captured by it.",
    tryNext: "Move G toward zero, then positive values, and compare the transition."
  },
  {
    id: "aero-wind-tunnel",
    title: "Drag Race",
    summary: "Three equal bodies begin with the same speed but different drag coefficients.",
    observe: "Higher drag removes speed faster even though mass and launch velocity match.",
    tryNext: "Change air density and predict which body crosses the viewport first."
  },
  {
    id: "circular-two-body",
    title: "Circular Two-Body Orbit",
    summary: "An anchored primary and a single satellite at the analytic circular-speed estimate.",
    observe: "The satellite should stay near a constant separation under the default Verlet integrator.",
    tryNext: "Reduce the tangential speed by ten percent and explain the new periapsis."
  },
  {
    id: "elliptical-orbit",
    title: "Elliptical Orbit",
    summary: "A bound Newtonian orbit started below local circular speed.",
    observe: "Separation, speed, and the osculating orbit guide change between periapsis and apoapsis.",
    tryNext: "Switch between Velocity Verlet and RK4, then compare energy drift."
  },
  {
    id: "equal-mass-binary",
    title: "Equal-Mass Binary",
    summary: "Two equal masses orbit a common barycenter without a fixed primary.",
    observe: "The center-of-mass overlay stays near the origin while both bodies move.",
    tryNext: "Double one mass and predict the barycenter shift before running."
  },
  {
    id: "hierarchical-moon-system",
    title: "Hierarchical Moon System",
    summary: "A planet and moon share a wider orbit around a fixed star.",
    observe: "Fast moon-scale motion is superimposed on the slower star-scale orbit.",
    tryNext: "Increase moon mass and look for the point where the hierarchy breaks down."
  },
  {
    id: "binary-star-planet",
    title: "Binary Star with Planet",
    summary: "A circumbinary planet starts outside a compact two-star pair.",
    observe: "The planet responds to a time-varying central field rather than a single point mass.",
    tryNext: "Move the planet inward and compare its closest approaches."
  },
  {
    id: "gravity-assist",
    title: "Gravity Assist",
    summary: "A lightweight probe flies past a moving planet in a larger system.",
    observe: "The probe's direction can change through momentum exchange with the moving planet.",
    tryNext: "Change the flyby side and compare the outgoing speed vector."
  },
  {
    id: "three-body-instability",
    title: "Three-Body Instability",
    summary: "A deliberately sensitive three-body arrangement.",
    observe: "Small edits can produce divergent paths without implying that every real system is chaotic.",
    tryNext: "Clone a comparison, alter one launch speed slightly, and inspect divergence."
  },
  {
    id: "orbital-resonance",
    title: "Orbital Resonance",
    summary: "Two small bodies begin near a simple period ratio around a fixed star.",
    observe: "Repeated conjunction geometry can be explored with bounded trails and measurements.",
    tryNext: "Nudge the outer speed and compare alignment timing."
  },
  {
    id: "controlled-collapse",
    title: "Controlled Collapse",
    summary: "Low tangential velocity drives bodies toward an anchored central mass.",
    observe: "Collision policy determines whether an impact bounces, merges, or is absorbed.",
    tryNext: "Designate the core as an absorber, then compare against elastic bounce."
  },
  {
    id: "escape-trajectory",
    title: "Escape Trajectory",
    summary: "A probe begins near the local Newtonian escape-speed threshold.",
    observe: "The analysis tray labels bound versus local escape conditions when they are valid.",
    tryNext: "Lower the speed slightly and compare the return path."
  },
  {
    id: "capture-scenario",
    title: "Capture Scenario",
    summary: "A three-body toy setup for studying energy exchange and temporary capture.",
    observe: "Capture markers are numerical model events, not a proof of permanent real-world capture.",
    tryNext: "Remove the assist body and explain the difference."
  },
  {
    id: "collision-laboratory",
    title: "Collision Laboratory",
    summary: "Two equal bodies approach head-on in a zero-gravity test chamber.",
    observe: "Elastic, inelastic, merge, pass-through, and absorber policies have visibly different outcomes.",
    tryNext: "Change restitution and verify the outcome against momentum and energy readings."
  },
  {
    id: "alternative-gravity-law",
    title: "Alternative Gravity Law",
    summary: "A non-inverse-square toy force law with explicit analytic limitations.",
    observe: "The visual path remains meaningful while Newtonian orbital elements report unavailable.",
    tryNext: "Decrease timestep and decide whether the observed behavior converges."
  }
] as const;

export const presets: Record<PresetId, UniverseState> = {
  "near-newtonian": {
    simulationType: "nbody",
    params: { ...defaultParams },
    bodies: [
      makeBody("sun", 0, 0, 0, 0, 2000, 12, "#ffd966", undefined, true),
      makeBody("p1", 40, 0, 0, 2.236, 4, 4, "#66d9ff"),
      makeBody("p2", -70, 0, 0, -1.690, 6, 5, "#ff6e6e")
    ]
  },
  "inverse-cube": {
    simulationType: "nbody",
    params: { ...defaultParams, gravityExponent: 3.0, G: 0.5 },
    bodies: [
      makeBody("c1", -20, 0, 0, 4.0, 800, 8, "#ff9f43"),
      makeBody("c2", 20, 0, 0, -4.0, 800, 8, "#54a0ff"),
      makeBody("test", 0, 60, -4.2, 0, 10, 4, "#1dd1a1")
    ]
  },
  "repulsive-core": {
    simulationType: "nbody",
    params: { ...defaultParams, gravityExponent: 2.0, G: -0.15 },
    bodies: [
      makeBody("core", 0, 0, 0, 0, 1500, 10, "#ff6b6b"),
      makeBody("ring1", 50, 0, 0, 5.5, 5, 5, "#feca57"),
      makeBody("ring2", -50, 0, 0, -5.5, 5, 5, "#48dbfb"),
      makeBody("ring3", 0, 80, -5.5, 0, 5, 5, "#5f27cd")
    ]
  },
  "aero-wind-tunnel": {
    simulationType: "nbody",
    params: { ...defaultParams, G: 0, airDensity: 0.001 },
    bodies: [
      makeBody("drone1", -50, 0, 10, 0, 1, 3, "#66d9ff", 0.5),
      makeBody("drone2", -50, 20, 10, 0, 1, 3, "#ff6e6e", 0.3),
      makeBody("drone3", -50, -20, 10, 0, 1, 3, "#1dd1a1", 0.7)
    ]
  },
  "circular-two-body": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0 },
    bodies: [
      makeBody("primary", 0, 0, 0, 0, 2000, 12, "#ffd966", undefined, true),
      makeBody("satellite", 40, 0, 0, 2.236, 5, 3, "#66d9ff")
    ]
  },
  "elliptical-orbit": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0 },
    bodies: [
      makeBody("primary", 0, 0, 0, 0, 2000, 12, "#ffd966", undefined, true),
      makeBody("satellite", 70, 0, 0, 1.15, 5, 3, "#b197fc")
    ]
  },
  "equal-mass-binary": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0.02 },
    bodies: [
      makeBody("left", -25, 0, 0, 0.707, 500, 8, "#ff6e6e"),
      makeBody("right", 25, 0, 0, -0.707, 500, 8, "#66d9ff")
    ]
  },
  "hierarchical-moon-system": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0.08 },
    bodies: [
      makeBody("star", 0, 0, 0, 0, 6000, 18, "#ffd966", undefined, true),
      makeBody("planet", 105, 0, 0, 2.39, 50, 7, "#54a0ff"),
      makeBody("moon", 119, 0, 0, 2.99, 1, 2.5, "#feca57")
    ]
  },
  "binary-star-planet": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0.08 },
    bodies: [
      makeBody("star-a", -20, 0, 0, 1.58, 1000, 10, "#ffb36b"),
      makeBody("star-b", 20, 0, 0, -1.58, 1000, 10, "#ffe48a"),
      makeBody("planet", 115, 0, 0, 1.34, 5, 4, "#66d9ff")
    ]
  },
  "gravity-assist": {
    simulationType: "nbody",
    params: { ...defaultParams, collisionPolicy: "pass-through", softening: 0.08 },
    bodies: [
      makeBody("sun", 0, 0, 0, 0, 5000, 18, "#ffd966", undefined, true),
      makeBody("planet", 82, 0, 0, 2.47, 80, 7, "#54a0ff"),
      makeBody("probe", -115, -25, 5.6, 1.1, 1, 2, "#feca57")
    ]
  },
  "three-body-instability": {
    simulationType: "nbody",
    params: { ...defaultParams, softening: 0.03 },
    bodies: [
      makeBody("primary", 0, 0, 0, 0, 2800, 14, "#ffd966", undefined, true),
      makeBody("inner", 45, 0, 0, 2.9, 12, 4, "#66d9ff"),
      makeBody("outer", -68, 0, 0, -2.36, 14, 4.5, "#ff6e6e")
    ]
  },
  "orbital-resonance": {
    simulationType: "nbody",
    params: { ...defaultParams, collisionPolicy: "pass-through", softening: 0.04 },
    bodies: [
      makeBody("star", 0, 0, 0, 0, 6000, 18, "#ffd966", undefined, true),
      makeBody("inner", 55, 0, 0, 3.30, 6, 3.5, "#66d9ff"),
      makeBody("outer", -88, 0, 0, -2.61, 8, 4, "#b197fc")
    ]
  },
  "controlled-collapse": {
    simulationType: "nbody",
    params: { ...defaultParams, collisionPolicy: "absorb", softening: 0.04 },
    bodies: [
      makeBody("core", 0, 0, 0, 0, 3500, 16, "#ffd966", undefined, true, true),
      makeBody("infall-a", -80, 20, 1.2, -0.1, 4, 3, "#ff6e6e"),
      makeBody("infall-b", 84, -14, -1.0, 0.3, 4, 3, "#66d9ff")
    ]
  },
  "escape-trajectory": {
    simulationType: "nbody",
    params: { ...defaultParams, collisionPolicy: "pass-through", softening: 0 },
    bodies: [
      makeBody("primary", 0, 0, 0, 0, 3000, 15, "#ffd966", undefined, true),
      makeBody("probe", 52, 0, 0, 3.43, 1, 2, "#feca57")
    ]
  },
  "capture-scenario": {
    simulationType: "nbody",
    params: { ...defaultParams, collisionPolicy: "pass-through", softening: 0.08 },
    bodies: [
      makeBody("planet", 0, 0, 0, 0, 2500, 14, "#54a0ff", undefined, true),
      makeBody("moon", -105, 20, 5.1, -0.2, 2, 2.5, "#feca57"),
      makeBody("assist", 34, -48, -1.3, 2.5, 100, 6, "#ff6e6e")
    ]
  },
  "collision-laboratory": {
    simulationType: "nbody",
    params: { ...defaultParams, G: 0, collisionPolicy: "elastic", restitution: 1 },
    bodies: [
      makeBody("left", -55, 0, 4, 0, 6, 5, "#66d9ff"),
      makeBody("right", 55, 0, -4, 0, 6, 5, "#ff6e6e")
    ]
  },
  "alternative-gravity-law": {
    simulationType: "nbody",
    params: { ...defaultParams, gravityExponent: 2.4, G: 0.13, collisionPolicy: "pass-through" },
    bodies: [
      makeBody("core", 0, 0, 0, 0, 2500, 14, "#b197fc", undefined, true),
      makeBody("test", 62, 0, 0, 3.1, 5, 3, "#67e8f9")
    ]
  },
  "quantum-bell-state": {
    simulationType: "quantum",
    params: { ...defaultParams, decoherenceRate: 0.001 },
    qubits: [
      makeQubit("q0", 1 / Math.sqrt(2), 1 / Math.sqrt(2), 0, -50, 0),
      makeQubit("q1", 1 / Math.sqrt(2), -1 / Math.sqrt(2), 0, 50, 0)
    ]
  },
  "quantum-ghz-state": {
    simulationType: "quantum",
    params: { ...defaultParams, decoherenceRate: 0.001 },
    qubits: [
      makeQubit("q0", 1 / Math.sqrt(2), 1 / Math.sqrt(2), 0, -75, 0),
      makeQubit("q1", 1 / Math.sqrt(2), 1 / Math.sqrt(2), 0, 0, 0),
      makeQubit("q2", 1 / Math.sqrt(2), -1 / Math.sqrt(2), 0, 75, 0)
    ]
  },
  "fluid-flow": {
    simulationType: "fluid",
    params: { ...defaultParams, viscosity: 0.1, diffusion: 0.01 },
    fluidGrid: makeFluidGrid(64, 64)
  },
  "fluid-turbulence": {
    simulationType: "fluid",
    params: { ...defaultParams, viscosity: 0.05, diffusion: 0.005 },
    fluidGrid: makeFluidGrid(128, 128)
  }
};
