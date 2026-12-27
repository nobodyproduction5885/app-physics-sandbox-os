import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../simulation/core";

function benchmarkDefinition(count: number): SimulationDefinition {
  const bodies = Array.from({ length: count }, (_, index) => {
    if (index === 0) {
      return {
        id: "primary",
        mass: 2_000,
        radius: 4,
        fixed: true,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 }
      };
    }
    const angle = (index / Math.max(1, count - 1)) * Math.PI * 2;
    const radius = 30 + (index % 7) * 9;
    return {
      id: `body-${index.toString().padStart(3, "0")}`,
      mass: 1 + (index % 3),
      radius: 0.35,
      position: { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius },
      velocity: { x: -Math.sin(angle) * 3.2, y: Math.cos(angle) * 3.2 }
    };
  });
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: `benchmark-${count}`,
    bodies,
    forceModel: {
      gravity: { kind: "gravity", strength: 0.08, exponent: 2, softening: 0.2 }
    },
    collisionPolicy: { type: "pass-through" },
    trails: { capacity: 240, sampleEverySteps: 2 }
  };
}

describe("orbital laboratory representative CPU benchmark", () => {
  for (const bodyCount of [10, 100]) {
    it(`${bodyCount}-body deterministic run stays finite and reports throughput`, () => {
      const definition = benchmarkDefinition(bodyCount);
      const start = performance.now();
      const result = advanceSimulation(createSimulationSnapshot(definition), definition, 40);
      const elapsedMilliseconds = performance.now() - start;
      const stepsPerSecond = (40 / Math.max(elapsedMilliseconds, 0.001)) * 1_000;
      // This is a smoke budget, deliberately loose enough for shared CI while
      // catching pathological O(n³) or runaway-allocation regressions.
      expect(elapsedMilliseconds).toBeLessThan(5_000);
      expect(result.snapshot.bodies).toHaveLength(bodyCount);
      expect(Number.isFinite(result.snapshot.metrics.conservation.totalEnergy)).toBe(true);
      console.info(
        `[benchmark] bodies=${bodyCount} steps=40 elapsed_ms=${elapsedMilliseconds.toFixed(2)} steps_per_s=${stepsPerSecond.toFixed(1)} trail_capacity=240`
      );
    });
  }
});
