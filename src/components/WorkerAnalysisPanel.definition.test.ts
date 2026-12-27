import { afterEach, describe, expect, it } from "vitest";
import { definitionFromLiveUniverse } from "./WorkerAnalysisPanel";
import { useUniverseStore } from "../state/universeStore";

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
});

describe("worker analysis definition", () => {
  it("preserves every live orbital setting while bounding only its execution budget", () => {
    useUniverseStore.setState((state) => ({
      bodies: [
        {
          id: "absorbing-primary",
          mass: 900,
          radius: 8,
          color: "#ffcc66",
          fixed: true,
          absorber: true,
          restitution: 0.62,
          dragCoefficient: 0.04,
          thrust: { x: 1.5, y: -0.25 },
          position: { x: 0, y: 0 },
          velocity: { x: 0, y: 0 }
        }
      ],
      stepCount: 29,
      params: {
        ...state.params,
        G: 0.33,
        gravityExponent: 2.4,
        softening: 0.7,
        airDensity: 0.15,
        dt: 0.025,
        collisionPolicy: "elastic",
        restitution: 0.37,
        integrator: "rk4",
        accuracyMode: "precision",
        substeps: 4
      }
    }));

    const definition = definitionFromLiveUniverse();

    expect(definition.id).toBe("analysis-29");
    expect(definition.bodies).toEqual([
      expect.objectContaining({
        id: "absorbing-primary",
        fixed: true,
        absorber: true,
        restitution: 0.62,
        dragCoefficient: 0.04,
        thrust: { x: 1.5, y: -0.25 }
      })
    ]);
    expect(definition.forceModel).toEqual({
      gravity: {
        kind: "gravity",
        strength: 0.33,
        exponent: 2.4,
        softening: 0.7
      },
      drag: { kind: "drag", coefficient: 0.15, model: "quadratic" }
    });
    expect(definition.collisionPolicy).toEqual({ type: "elastic", restitution: 0.37 });
    expect(definition.integrator.id).toBe("rk4");
    expect(definition.runtime).toMatchObject({
      timestep: 0.025,
      substeps: 4,
      accuracyMode: "precision",
      maxStepsPerFrame: 512
    });
  });
});
