import { beforeEach, describe, expect, it } from "vitest";
import type { Body, UniverseParams } from "../physics/types";
import { useUniverseStore } from "./universeStore";

const collisionBodies: Body[] = [
  {
    id: "a",
    mass: 5,
    radius: 3,
    color: "#ffcc66",
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 }
  },
  {
    id: "b",
    mass: 2,
    radius: 3,
    color: "#66ccff",
    position: { x: 1, y: 0 },
    velocity: { x: 0, y: 0 }
  }
];

beforeEach(() => {
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
});

describe("live orbital core integration", () => {
  it("uses the deterministic core collision policy and preserves selection through merge", () => {
    useUniverseStore.setState((state) => ({
      bodies: collisionBodies,
      selectedBodyId: "b",
      simulationSnapshot: null,
      simulationEvents: [],
      params: {
        ...state.params,
        G: 0,
        collisionPolicy: "merge",
        integrator: "velocity-verlet"
      }
    }));

    useUniverseStore.getState().advanceSimulation(1);

    const state = useUniverseStore.getState();
    expect(state.bodies).toHaveLength(1);
    expect(state.bodies?.[0]).toMatchObject({ id: "a", mass: 7 });
    expect(state.selectedBodyId).toBe("a");
    expect(state.simulationEvents.some((event) => event.type === "merge")).toBe(true);
  });

  it("keeps an anchored body in place while the pure core advances an orbiter", () => {
    const [primary, orbiter] = collisionBodies;
    useUniverseStore.setState((state) => ({
      bodies: [
        { ...primary, fixed: true, radius: 1, position: { x: 0, y: 0 } },
        { ...orbiter, radius: 1, position: { x: 12, y: 0 }, velocity: { x: 0, y: 2 } }
      ],
      simulationSnapshot: null,
      params: { ...state.params, G: 0.3, collisionPolicy: "pass-through" }
    }));

    useUniverseStore.getState().advanceSimulation(3);

    const [primaryAfter, orbiterAfter] = useUniverseStore.getState().bodies ?? [];
    expect(primaryAfter.position).toEqual({ x: 0, y: 0 });
    expect(orbiterAfter.position.y).not.toBe(0);
  });

  it.each<[string, Partial<UniverseParams>]>([
    ["gravity law", { gravityExponent: 2.1 }],
    ["collision policy", { collisionPolicy: "pass-through" }],
    ["integrator", { integrator: "rk4" }],
    ["timestep", { dt: 0.008 }],
    ["active substeps", { substeps: 2 }]
  ])("rebases a %s change at the current visible time", (_label, patch) => {
    useUniverseStore.getState().advanceSimulation(4);
    const before = useUniverseStore.getState();

    before.setParams(patch);

    const rebased = useUniverseStore.getState();
    expect(rebased.simulationTime).toBe(before.simulationTime);
    expect(rebased.stepCount).toBe(before.stepCount);
    expect(rebased.simulationSnapshot?.time).toBe(before.simulationTime);
    expect(rebased.simulationSnapshot?.step).toBe(before.simulationSnapshot?.step);
    expect(rebased.simulationSnapshot?.metrics.energyDrift).toBe(0);
    expect(rebased.simulationSnapshot?.metrics.conservation).toEqual(
      rebased.simulationSnapshot?.metrics.baseline
    );
  });

  it("uses the logical-step mapping only when a core snapshot is missing", () => {
    useUniverseStore.setState({
      simulationTime: 125,
      stepCount: 500,
      simulationSnapshot: null,
      simulationEvents: [
        {
          id: "event:v2:1_250:collision:1-a-1-b",
          type: "collision",
          simulationTime: 124,
          involvedBodyIds: ["a", "b"],
          measurements: {},
          explanation: "Malformed numeric text is ignored as a retained step floor.",
          source: "orbital-lab.events/1"
        },
        {
          id: "event:v2:1200:collision:1-a-1-b",
          type: "collision",
          simulationTime: 124.5,
          involvedBodyIds: ["a", "b"],
          measurements: {},
          explanation: "Retained evidence from a prior higher-substep run.",
          source: "orbital-lab.events/1"
        }
      ]
    });

    useUniverseStore.getState().setParams({ substeps: 2 });

    const rebased = useUniverseStore.getState();
    expect(rebased.simulationSnapshot?.time).toBe(125);
    expect(rebased.simulationSnapshot?.step).toBe(1_200);
  });
});
