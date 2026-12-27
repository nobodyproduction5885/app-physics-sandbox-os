export interface Vec2 {
  x: number;
  y: number;
}

export interface Body {
  id: string;
  position: Vec2;
  velocity: Vec2;
  mass: number;
  radius: number;
  color: string;
  dragCoefficient?: number; // For aero simulation
  /** Anchored bodies exert force but do not advance in the upgraded orbital model. */
  fixed?: boolean;
  /** Enables this body to consume collisions under the absorb policy. */
  absorber?: boolean;
  /** Optional display/model density when a radius is derived from mass. */
  density?: number;
  restitution?: number;
  /** Continuous force in simulation units; distinct from an impulse edit. */
  thrust?: Vec2;
}

export interface Qubit {
  id: string;
  alpha: number; // |0⟩ amplitude
  beta: number;  // |1⟩ amplitude
  phase: number; // relative phase
  position: Vec2; // For visualization
}

export interface FluidCell {
  x: number;
  y: number;
  velocityX: number;
  velocityY: number;
  pressure: number;
  density: number;
}

export interface UniverseParams {
  G: number;
  gravityExponent: number;
  dt: number;
  softening: number;
  airDensity?: number; // For aero simulation
  collisionPolicy?: "pass-through" | "merge" | "elastic" | "inelastic" | "absorb";
  restitution?: number;
  /** The production orbital runtime defaults to the symplectic option. */
  integrator?: "velocity-verlet" | "rk4";
  /** Honest execution budget selected by the learner; it never changes a force law. */
  accuracyMode?: "interactive" | "precision" | "large-system" | "analysis";
  /** Optional explicit override for deterministic integration substeps. */
  substeps?: number;
  // Quantum params
  decoherenceRate?: number;
  // Fluid params
  viscosity?: number;
  diffusion?: number;
}

export type SimulationType = 'nbody' | 'quantum' | 'fluid';

export interface UniverseState {
  simulationType: SimulationType;
  params: UniverseParams;
  bodies?: Body[]; // For nbody
  qubits?: Qubit[]; // For quantum
  fluidGrid?: FluidCell[][]; // For fluid
}
