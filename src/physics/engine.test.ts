import { describe, it, expect } from "vitest";
import { stepFluid, stepQuantum, stepUniverse } from "./engine";
import type { Body, FluidCell, Qubit, UniverseParams } from "./types";

describe("stepUniverse", () => {
  it("does not produce NaN positions for simple case", () => {
    const params: UniverseParams = {
      G: 0.1,
      gravityExponent: 2,
      dt: 0.01,
      softening: 0.1
    };

    const bodies: Body[] = [
      {
        id: "a",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 10,
        radius: 4,
        color: "#fff"
      },
      {
        id: "b",
        position: { x: 10, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 10,
        radius: 4,
        color: "#fff"
      }
    ];

    const result = stepUniverse(bodies, params);
    for (const b of result.bodies) {
      expect(Number.isFinite(b.position.x)).toBe(true);
      expect(Number.isFinite(b.position.y)).toBe(true);
    }
  });

  it("normalizes independent quantum amplitudes after bounded decoherence", () => {
    const qubits: Qubit[] = [
      { id: "q:zero", alpha: 0, beta: 0, phase: 1, position: { x: 0, y: 0 } },
      { id: "q:state", alpha: 3, beta: 4, phase: 2, position: { x: 1, y: 1 } },
    ];
    const params: UniverseParams = {
      G: 1,
      gravityExponent: 2,
      dt: 0.25,
      softening: 0,
      decoherenceRate: 0.5,
    };

    const result = stepQuantum(qubits, params);
    expect(result.qubits).not.toBe(qubits);
    expect(result.qubits[0]).toMatchObject({ alpha: 0, beta: 0, phase: 1.25 });
    expect(Math.hypot(result.qubits[1].alpha, result.qubits[1].beta)).toBeCloseTo(1, 14);
    expect(result.qubits[1].phase).toBe(2.25);
    expect(qubits[1]).toMatchObject({ alpha: 3, beta: 4, phase: 2 });
    expect(result.diagnostics).toEqual({
      totalKineticEnergy: 0,
      totalPotentialEnergy: 0,
      totalAngularMomentum: 0,
    });
  });

  it("diffuses and viscosifies only interior fluid cells without mutating input", () => {
    const grid: FluidCell[][] = Array.from({ length: 3 }, (_, y) =>
      Array.from({ length: 3 }, (_, x) => ({
        x,
        y,
        velocityX: x + y,
        velocityY: x - y,
        pressure: x === 1 && y === 1 ? 8 : 0,
        density: x === 1 && y === 1 ? 4 : 2,
      })),
    );
    const centerBefore = { ...grid[1][1] };
    const result = stepFluid(grid, {
      G: 1,
      gravityExponent: 2,
      dt: 0.5,
      softening: 0,
      diffusion: 0.25,
      viscosity: 0.1,
    });

    expect(result.fluidGrid).not.toBe(grid);
    expect(result.fluidGrid[0][0]).toEqual(grid[0][0]);
    expect(result.fluidGrid[1][1].pressure).toBe(6);
    expect(result.fluidGrid[1][1].density).toBe(3.5);
    expect(Number.isFinite(result.fluidGrid[1][1].velocityX)).toBe(true);
    expect(Number.isFinite(result.fluidGrid[1][1].velocityY)).toBe(true);
    expect(grid[1][1]).toEqual(centerBefore);
  });

  it("leaves cloned fluid values unchanged when both optional models are disabled", () => {
    const grid: FluidCell[][] = [[{
      x: 0,
      y: 0,
      velocityX: 1,
      velocityY: -1,
      pressure: 2,
      density: 3,
    }]];
    const result = stepFluid(grid, { G: 1, gravityExponent: 2, dt: 1, softening: 0 });
    expect(result.fluidGrid).toEqual(grid);
    expect(result.fluidGrid[0][0]).not.toBe(grid[0][0]);
  });
});
