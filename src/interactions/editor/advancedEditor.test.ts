import { describe, expect, it } from "vitest";
import { applyAdvancedEditorOperation, orbitAssistAvailability, validateNamedSelections } from "./advancedEditor";

const bodies = [
  { id: "primary", mass: 100, radius: 1, color: "#fff", position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } },
  { id: "a", mass: 1, radius: 0.1, color: "#0ff", position: { x: 2, y: 1 }, velocity: { x: 0, y: 0 } },
  { id: "b", mass: 1, radius: 0.1, color: "#0ff", position: { x: 4, y: 3 }, velocity: { x: 0, y: 0 } },
  { id: "c", mass: 1, radius: 0.1, color: "#0ff", position: { x: 9, y: 8 }, velocity: { x: 0, y: 0 } }
];

describe("advanced group editor", () => {
  it("aligns, distributes, forms rings, and duplicates atomically", () => {
    const aligned = applyAdvancedEditorOperation(bodies, ["a", "b", "c"], { type: "align-horizontal" });
    expect(new Set(aligned.bodies.slice(1).map((body) => body.position.y)).size).toBe(1);
    const distributed = applyAdvancedEditorOperation(bodies, ["a", "b", "c"], { type: "distribute-horizontal" });
    expect(distributed.bodies.find((body) => body.id === "b")?.position.x).toBe(5.5);
    const ring = applyAdvancedEditorOperation(bodies, ["a", "b", "c"], { type: "arrange-ring", center: { x: 0, y: 0 }, radius: 10, phaseRadians: 0 });
    expect(ring.bodies.filter((body) => ["a", "b", "c"].includes(body.id)).every((body) => Math.abs(Math.hypot(body.position.x, body.position.y) - 10) < 1e-10)).toBe(true);
    const duplicated = applyAdvancedEditorOperation(bodies, ["a", "b"], { type: "duplicate-formation", offset: { x: 5, y: 5 }, idFactory: (id) => `copy:${id}` });
    expect(duplicated.selectedBodyIds).toEqual(["copy:a", "copy:b"]);
    expect(duplicated.bodies).toHaveLength(6);
  });

  it("gates analytic orbit assistance and assigns circular tangential speed", () => {
    const params = { G: 1, gravityExponent: 2, softening: 0, airDensity: 0 };
    expect(orbitAssistAvailability(bodies.slice(0, 2), "primary", params).ok).toBe(true);
    expect(orbitAssistAvailability(bodies, "primary", { ...params, softening: 1 }).ok).toBe(false);
    const result = applyAdvancedEditorOperation(bodies, ["a", "b", "c"], {
      type: "orbit-ring", primaryBodyId: "primary", radius: 10, phaseRadians: 0, clockwise: false
    }, params);
    const satellite = result.bodies.find((body) => body.id === "a")!;
    expect(Math.hypot(satellite.position.x, satellite.position.y)).toBeCloseTo(10);
    expect(Math.hypot(satellite.velocity.x, satellite.velocity.y)).toBeCloseTo(Math.sqrt((100 + 1) / 10));
    expect(result.assumption).toMatch(/sqrt\(G\(M\+m\)\/r\)/i);
  });

  it("rejects nondominant primaries, aggregate ring mass, drag, thrust, and non-Newtonian models", () => {
    const model = { G: 1, gravityExponent: 2, softening: 0, airDensity: 0 };
    expect(orbitAssistAvailability([{ ...bodies[0], mass: 1 }, bodies[1]], "primary", model)).toMatchObject({ ok: false, reason: expect.stringMatching(/not sufficiently dominant/i) });
    const heavyRing = [bodies[0], ...Array.from({ length: 6 }, (_, index) => ({ ...bodies[1], id: `satellite:${index}`, mass: 1 }))];
    expect(orbitAssistAvailability(heavyRing, "primary", model)).toMatchObject({ ok: false, reason: expect.stringMatching(/many-satellite coupling/i) });
    expect(orbitAssistAvailability(bodies, "primary", { ...model, airDensity: 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/drag/i) });
    expect(orbitAssistAvailability(bodies.map((body, index) => index === 1 ? { ...body, thrust: { x: 1, y: 0 } } : body), "primary", model)).toMatchObject({ ok: false, reason: expect.stringMatching(/thrust/i) });
    expect(orbitAssistAvailability(bodies, "primary", { ...model, gravityExponent: 1 })).toMatchObject({ ok: false, reason: expect.stringMatching(/inverse-square/i) });
  });

  it("rejects a locally significant third body and scale-relative softening", () => {
    const model = { G: 1, gravityExponent: 2, softening: 0, airDensity: 0 };
    const localPerturber = [
      { ...bodies[0] },
      { ...bodies[1], id: "satellite", mass: 0.5, position: { x: 10, y: 0 } },
      { ...bodies[2], id: "third", mass: 0.5, position: { x: 10.000001, y: 0 } }
    ];
    expect(orbitAssistAvailability(localPerturber, "primary", model)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/third-body differential-acceleration ratio/i)
    });
    const tiny = [
      { ...bodies[0], position: { x: 0, y: 0 } },
      { ...bodies[1], position: { x: 1e-9, y: 0 }, mass: 0.1 }
    ];
    expect(orbitAssistAvailability(tiny, "primary", { ...model, softening: 5e-13 })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/softening/i)
    });
  });

  it("validates bounded unique named selection metadata", () => {
    expect(validateNamedSelections([{
      schemaVersion: 1,
      id: "selection:inner",
      name: "Inner planets",
      bodyIds: ["a", "b"],
      createdAt: "2026-08-08T00:00:00.000Z"
    }])).toMatchObject({ ok: true });
  });
});
