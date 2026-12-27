import type { Body, FluidCell, Qubit, UniverseParams } from "./types";
import {
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationEvent
} from "../simulation/core";
import {
  createLiveSimulationDefinition,
  toLiveBodies
} from "../simulation/liveAdapter";

export interface StepResult {
  bodies: Body[];
  diagnostics: {
    totalKineticEnergy: number;
    totalPotentialEnergy: number;
    totalAngularMomentum: number;
  };
  /** Deterministic events emitted by the pure simulation core for this step. */
  events: readonly SimulationEvent[];
  /** Core collision resolution preserves selection through merges and absorption. */
  selectedBodyIds: readonly string[];
}

/**
 * Compatibility entry point retained for existing experiment and comparison
 * callers. It now executes the production deterministic core for one logical
 * fixed step rather than maintaining a second physics implementation.
 */
export function stepUniverse(
  bodies: Body[],
  params: UniverseParams,
  selectedBodyIds: readonly string[] = []
): StepResult {
  const definition = createLiveSimulationDefinition(bodies, params, "compatibility-step");
  const snapshot = createSimulationSnapshot(definition, selectedBodyIds);
  const result = advanceSimulation(snapshot, definition, 1);
  const metrics = result.snapshot.metrics.conservation;

  return {
    bodies: toLiveBodies(result.snapshot.bodies, bodies),
    diagnostics: {
      totalKineticEnergy: metrics.kineticEnergy,
      totalPotentialEnergy: metrics.potentialEnergy,
      totalAngularMomentum: metrics.angularMomentum
    },
    events: result.events,
    selectedBodyIds: result.snapshot.selectedBodyIds
  };
}

export function stepQuantum(qubits: Qubit[], params: UniverseParams) {
  const nextQubits: Qubit[] = qubits.map((qubit) => ({ ...qubit }));

  for (const qubit of nextQubits) {
    if (params.decoherenceRate && params.decoherenceRate > 0) {
      const decay = Math.exp(-params.decoherenceRate * params.dt);
      qubit.alpha *= decay;
      qubit.beta *= decay;
    }

    const norm = Math.sqrt(
      qubit.alpha * qubit.alpha + qubit.beta * qubit.beta
    );
    if (norm > 0) {
      qubit.alpha /= norm;
      qubit.beta /= norm;
    }

    qubit.phase += params.dt;
  }

  return {
    qubits: nextQubits,
    diagnostics: {
      totalKineticEnergy: 0,
      totalPotentialEnergy: 0,
      totalAngularMomentum: 0
    }
  };
}

export function stepFluid(grid: FluidCell[][], params: UniverseParams) {
  const nextGrid: FluidCell[][] = grid.map((row) =>
    row.map((cell) => ({ ...cell }))
  );

  if (params.diffusion) {
    for (let y = 1; y < grid.length - 1; y++) {
      for (let x = 1; x < grid[y].length - 1; x++) {
        const cell = nextGrid[y][x];
        const neighbors = [
          grid[y - 1][x],
          grid[y + 1][x],
          grid[y][x - 1],
          grid[y][x + 1]
        ];

        let averageVelocityX = 0;
        let averageVelocityY = 0;
        let averagePressure = 0;
        let averageDensity = 0;

        for (const neighbor of neighbors) {
          averageVelocityX += neighbor.velocityX;
          averageVelocityY += neighbor.velocityY;
          averagePressure += neighbor.pressure;
          averageDensity += neighbor.density;
        }

        cell.velocityX +=
          params.diffusion * (averageVelocityX / 4 - cell.velocityX);
        cell.velocityY +=
          params.diffusion * (averageVelocityY / 4 - cell.velocityY);
        cell.pressure +=
          params.diffusion * (averagePressure / 4 - cell.pressure);
        cell.density +=
          params.diffusion * (averageDensity / 4 - cell.density);
      }
    }
  }

  if (params.viscosity) {
    for (let y = 1; y < grid.length - 1; y++) {
      for (let x = 1; x < grid[y].length - 1; x++) {
        const cell = nextGrid[y][x];
        const neighbors = [
          grid[y - 1][x],
          grid[y + 1][x],
          grid[y][x - 1],
          grid[y][x + 1]
        ];

        let velocityLaplacianX = 0;
        let velocityLaplacianY = 0;
        for (const neighbor of neighbors) {
          velocityLaplacianX += neighbor.velocityX - cell.velocityX;
          velocityLaplacianY += neighbor.velocityY - cell.velocityY;
        }

        cell.velocityX +=
          params.viscosity * velocityLaplacianX * params.dt;
        cell.velocityY +=
          params.viscosity * velocityLaplacianY * params.dt;
      }
    }
  }

  return {
    fluidGrid: nextGrid,
    diagnostics: {
      totalKineticEnergy: 0,
      totalPotentialEnergy: 0,
      totalAngularMomentum: 0
    }
  };
}
