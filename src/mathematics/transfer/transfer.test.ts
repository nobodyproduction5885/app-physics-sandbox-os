import { describe, expect, it } from "vitest";
import { createSimulationSnapshot, DEFAULT_SIMULATION_DEFINITION, type SimulationDefinition } from "../../simulation/core";
import { calculateBiEllipticTransfer, planBiEllipticTransfer } from "./biElliptic";
import { assessTransferAvailability } from "./availability";
import { planCircularization } from "./circularization";
import { calculateCaptureBurn, calculateEscapeBurn, planEscapeBurn } from "./escapeCapture";
import { calculateHohmannTransfer, planHohmannTransfer } from "./hohmann";
import { calculateCircularHohmannRendezvousPhase, planCircularHohmannRendezvous } from "./rendezvous";

function definition(overrides: Partial<SimulationDefinition> = {}): SimulationDefinition {
  const primary = { id: "primary", mass: 1_000_000_000, radius: 0.1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true };
  const radius = 10;
  const vehicle = { id: "vehicle", mass: 100, radius: 0.01, position: { x: radius, y: 0 }, velocity: { x: 0, y: Math.sqrt(1_000_000_100 / radius) } };
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "transfer-fixture",
    bodies: [primary, vehicle],
    ...overrides,
  };
}

describe("qualified planar transfer mathematics", () => {
  it("matches canonical Hohmann references", () => {
    expect(calculateHohmannTransfer(1, 1, 2)).toMatchObject({
      firstBurnDeltaV: expect.closeTo(0.15470053837925168, 12),
      secondBurnDeltaV: expect.closeTo(0.12975651199692173, 12),
      totalDeltaV: expect.closeTo(0.2844570503761734, 12),
      transferTime: expect.closeTo(5.771474235728388, 12),
    });
    expect(calculateHohmannTransfer(398_600.4418, 7_000, 42_164)).toMatchObject({
      totalDeltaV: expect.closeTo(3.7707272333041297, 12),
      transferTime: expect.closeTo(19_178.15420570903, 8),
    });
    expect(calculateHohmannTransfer(398_600.4418, 42_164, 7_000)).toMatchObject({
      firstBurnDeltaV: expect.closeTo(1.4339314509179262, 12),
      secondBurnDeltaV: expect.closeTo(2.3367957823862033, 12),
      totalDeltaV: expect.closeTo(3.7707272333041297, 12),
      transferTime: expect.closeTo(19_178.15420570903, 8),
    });
  });

  it("matches bi-elliptic, escape, and circular rendezvous references", () => {
    expect(calculateBiEllipticTransfer(1, 1, 15, 30)).toMatchObject({
      totalDeltaV: expect.closeTo(0.5338575034572847, 12),
      transferTime: expect.closeTo(527.003524978222, 10),
    });
    expect(calculateEscapeBurn(1, 1)).toMatchObject({
      circularSpeed: 1,
      periapsisSpeed: expect.closeTo(Math.SQRT2, 14),
      deltaV: expect.closeTo(Math.SQRT2 - 1, 14),
    });
    expect(calculateEscapeBurn(1, 1, 0.5).periapsisSpeed).toBeCloseTo(1.5, 14);
    expect(calculateCircularHohmannRendezvousPhase(1, 1, 2)).toMatchObject({
      requiredTargetPhaseAngle: expect.closeTo(1.101068368826298, 12),
      synodicPeriod: expect.closeTo(9.71957345858145, 12),
    });
  });

  it("gates non-Newtonian, softened, dissipative, thrusting, massive, and third-body states", () => {
    const base = definition();
    const available = assessTransferAvailability({ definition: base, snapshot: createSimulationSnapshot(base), primaryBodyId: "primary", vehicleBodyId: "vehicle" }, { requireCircular: true });
    expect(available.reliability).toBe("analytical-estimate");

    for (const changed of [
      { ...base, forceModel: { gravity: { ...base.forceModel.gravity, exponent: 1.9 } } },
      { ...base, forceModel: { gravity: { ...base.forceModel.gravity, softening: 1 } } },
      { ...base, forceModel: { ...base.forceModel, drag: { kind: "drag" as const, coefficient: 0.1, model: "linear" as const } } },
      { ...base, bodies: base.bodies.map((body) => body.id === "vehicle" ? { ...body, thrust: { x: 1, y: 0 } } : body) },
      { ...base, bodies: base.bodies.map((body) => body.id === "vehicle" ? { ...body, fixed: true } : body) },
    ]) {
      expect(assessTransferAvailability({ definition: changed, snapshot: createSimulationSnapshot(changed), primaryBodyId: "primary", vehicleBodyId: "vehicle" }).reliability).toBe("unavailable");
    }

    const equalMass = { ...base, bodies: base.bodies.map((body) => ({ ...body, mass: 100 })) };
    expect(assessTransferAvailability({ definition: equalMass, snapshot: createSimulationSnapshot(equalMass), primaryBodyId: "primary", vehicleBodyId: "vehicle" }).reliability).toBe("outside-reliable-conditions");
    const third = { ...base, bodies: [...base.bodies, { id: "third", mass: 1e9, radius: 1, position: { x: 12, y: 0 }, velocity: { x: 0, y: 0 } }] };
    expect(assessTransferAvailability({ definition: third, snapshot: createSimulationSnapshot(third), primaryBodyId: "primary", vehicleBodyId: "vehicle" }).reliability).toBe("outside-reliable-conditions");
  });

  it("withholds circular-transfer numbers for eccentric or radially moving states", () => {
    const base = definition();
    for (const velocity of [{ x: 100, y: 1 }, { x: 0, y: 1 }, { x: 0, y: 20_000 }]) {
      const changed = { ...base, bodies: base.bodies.map((body) => body.id === "vehicle" ? { ...body, velocity } : body) };
      const result = planHohmannTransfer({ definition: changed, snapshot: createSimulationSnapshot(changed), primaryBodyId: "primary", vehicleBodyId: "vehicle", targetRadius: 20 });
      expect(result.reliability).toBe("outside-reliable-conditions");
      expect(result.value).toBeNull();
    }
  });

  it("returns qualified circularization, escape, and bi-elliptic plans", () => {
    const base = definition();
    const snapshot = createSimulationSnapshot(base);
    const input = { definition: base, snapshot, primaryBodyId: "primary", vehicleBodyId: "vehicle" };
    expect(planCircularization(input)).toMatchObject({
      reliability: "analytical-estimate",
      value: { direction: "prograde", deltaV: expect.closeTo(0, 10) },
    });
    expect(planCircularization({ ...input, direction: "retrograde" })).toMatchObject({
      reliability: "analytical-estimate",
      value: { direction: "retrograde", deltaV: expect.any(Number) },
    });
    expect(planEscapeBurn({ ...input, hyperbolicExcessSpeed: 1 })).toMatchObject({
      reliability: "analytical-estimate",
      value: { hyperbolicExcessSpeed: 1, deltaV: expect.any(Number) },
    });
    expect(planBiEllipticTransfer({
      ...input,
      targetRadius: 20,
      intermediateApoapsisRadius: 40,
    })).toMatchObject({ reliability: "analytical-estimate", value: { totalDeltaV: expect.any(Number) } });
    expect(calculateCaptureBurn(1, 1, 0.5)).toEqual(calculateEscapeBurn(1, 1, 0.5));
  });

  it("returns explicit unavailable results when qualified planners receive invalid numeric inputs", () => {
    const base = definition();
    const input = {
      definition: base,
      snapshot: createSimulationSnapshot(base),
      primaryBodyId: "primary",
      vehicleBodyId: "vehicle",
    };
    expect(planHohmannTransfer({ ...input, targetRadius: -1 })).toMatchObject({
      reliability: "unavailable",
      value: null,
      explanation: expect.stringMatching(/positive/u),
    });
    expect(planBiEllipticTransfer({
      ...input,
      targetRadius: 20,
      intermediateApoapsisRadius: 15,
    })).toMatchObject({ reliability: "unavailable", value: null });
    expect(planEscapeBurn({ ...input, hyperbolicExcessSpeed: -1 })).toMatchObject({
      reliability: "unavailable",
      value: null,
    });
    const unavailable = { ...base, forceModel: { gravity: { ...base.forceModel.gravity, strength: 0 } } };
    expect(planCircularization({
      definition: unavailable,
      snapshot: createSimulationSnapshot(unavailable),
      primaryBodyId: "primary",
      vehicleBodyId: "vehicle",
    })).toMatchObject({ reliability: "unavailable", value: null });
  });

  it("plans circular rendezvous only between two independently qualified bodies", () => {
    const base = definition();
    const primary = base.bodies[0];
    const tinyVehicle = { ...base.bodies[1], mass: 1e-6 };
    const target = {
      ...tinyVehicle,
      id: "target",
      position: { x: 20, y: 0 },
      velocity: { x: 0, y: Math.sqrt((primary.mass + tinyVehicle.mass) / 20) },
    };
    const rendezvousDefinition = { ...base, bodies: [primary, tinyVehicle, target] };
    const input = {
      definition: rendezvousDefinition,
      snapshot: createSimulationSnapshot(rendezvousDefinition),
      primaryBodyId: "primary",
      vehicleBodyId: "vehicle",
      targetBodyId: "target",
    };
    expect(planCircularHohmannRendezvous(input)).toMatchObject({
      reliability: "analytical-estimate",
      value: { initialRadius: 10, targetRadius: 20 },
    });
    expect(planCircularHohmannRendezvous({ ...input, targetBodyId: "vehicle" })).toMatchObject({
      reliability: "unavailable",
      value: null,
      explanation: expect.stringMatching(/distinct/u),
    });
    expect(calculateCircularHohmannRendezvousPhase(1, 1, 1).synodicPeriod).toBeNull();
  });

  it("rejects nonfinite or nonpositive analytical scalar inputs", () => {
    expect(() => calculateHohmannTransfer(0, 1, 2)).toThrow(/Gravitational parameter/u);
    expect(() => calculateHohmannTransfer(1, 0, 2)).toThrow(/Initial radius/u);
    expect(() => calculateHohmannTransfer(1, 1, Number.NaN)).toThrow(/Target radius/u);
    expect(() => calculateBiEllipticTransfer(1, 1, 2, 2)).toThrow(/exceed/u);
    expect(() => calculateBiEllipticTransfer(1, 1, 2, Number.POSITIVE_INFINITY)).toThrow(/finite/u);
    expect(() => calculateEscapeBurn(0, 1)).toThrow(/Gravitational parameter/u);
    expect(() => calculateEscapeBurn(1, 0)).toThrow(/Periapsis/u);
    expect(() => calculateEscapeBurn(1, 1, -1)).toThrow(/non-negative/u);
    expect(() => calculateCircularHohmannRendezvousPhase(1, -1, 2)).toThrow(/Initial radius/u);
  });
});
