import { afterEach, describe, expect, it } from "vitest";
import { challengeCatalog } from "../challenges/catalog/challengeCatalog";
import { useUniverseStore } from "../state/universeStore";
import { deriveChallengeMetrics } from "./ChallengeGalaxyPage";

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
});

describe("challenge runtime evidence", () => {
  it("derives collision, protected-body, and impulse metrics from retained live events", () => {
    const challenge = challengeCatalog.find((candidate) => candidate.id === "controlled-collision");
    if (!challenge) throw new Error("Controlled Collision challenge is required for this test.");

    useUniverseStore.setState({
      simulationType: "nbody",
      bodies: challenge.startingExperiment.universe.bodies.map((body) => ({
        ...body,
        position: { ...body.position },
        velocity: { ...body.velocity }
      })),
      simulationTime: 12,
      simulationEvents: [
        {
          id: "event:v2:12:collision:4-left-5-right",
          type: "collision",
          simulationTime: 12,
          involvedBodyIds: ["left", "right"],
          measurements: { relativeSpeed: 3.5 },
          explanation: "Bodies collided.",
          source: "orbital-lab.events/1"
        },
        {
          id: "command:v1:impulse-1:impulse",
          type: "impulse",
          simulationTime: 4,
          involvedBodyIds: ["left"],
          measurements: { magnitude: 2.25 },
          explanation: "Impulse applied.",
          source: "orbital-lab.commands/1"
        },
        {
          id: "event:v2:13:collision:6-target-4-left",
          type: "collision",
          simulationTime: 13,
          involvedBodyIds: ["target", "left"],
          measurements: { relativeSpeed: 4.75 },
          explanation: "Protected body struck.",
          source: "orbital-lab.events/1"
        }
      ]
    });

    const metrics = deriveChallengeMetrics(challenge);

    expect(metrics).toMatchObject({
      "collision-count": 2,
      "protected-body-collisions": 1,
      "fuel-used": 2.25,
      "intervention-count": 1,
      "relative-speed": 4.75
    });
  });
});
