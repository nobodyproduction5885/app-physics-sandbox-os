import { afterEach, describe, expect, it } from "vitest";
import { challengeCatalog } from "../challenges/catalog/challengeCatalog";
import { createExperimentFromChallenge } from "../challenges/model/challengeDefinition";
import { useUniverseStore } from "../state/universeStore";
import { createDocumentFromLiveUniverse, loadDocumentIntoLiveUniverse } from "./experimentBridge";

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
});

describe("experiment bridge", () => {
  it("preserves a loaded document baseline, current snapshot, checkpoint, and retained events", () => {
    const challenge = challengeCatalog.find((candidate) => candidate.id === "stable-orbit");
    if (!challenge) throw new Error("Stable Orbit challenge is required for this test.");
    const source = createExperimentFromChallenge(challenge, { now: "2026-07-30T00:00:00.000Z" });
    source.events = [{
      id: "event:v2:8:apoapsis:4-moon-6-planet",
      type: "apoapsis",
      simulationTime: 8,
      bodyIds: ["moon", "planet"],
      measurements: { separation: 48 },
      explanation: "The moon reached apoapsis.",
      detectorVersion: "orbital-lab.events/1"
    }];

    loadDocumentIntoLiveUniverse(source);
    useUniverseStore.setState((state) => ({
      bodies: state.bodies?.map((body) =>
        body.id === "moon"
          ? { ...body, position: { ...body.position, x: 60 } }
          : body
      ),
      simulationTime: 9
    }));

    const saved = createDocumentFromLiveUniverse("Stable Orbit follow-up");

    expect(saved.initialUniverse.bodies.find((body) => body.id === "moon")?.position.x).toBe(48);
    expect(saved.currentUniverse.bodies.find((body) => body.id === "moon")?.position.x).toBe(60);
    expect(saved.events).toHaveLength(1);
    expect(saved.checkpoints).toMatchObject([{ name: "Saved current state", snapshot: { simulationTime: 9 } }]);
  });

  it("loads and saves a resumed current state without rolling back timeline evidence", () => {
    const challenge = challengeCatalog.find((candidate) => candidate.id === "stable-orbit");
    if (!challenge) throw new Error("Stable Orbit challenge is required for this test.");
    const source = createExperimentFromChallenge(challenge, {
      now: "2026-07-30T00:00:00.000Z"
    });
    source.currentUniverse = {
      ...source.currentUniverse,
      params: { ...source.currentUniverse.params, substeps: 2 },
      simulationTime: 125,
      stepCount: 500
    };
    source.events = [
      {
        id: "live-command-1-impulse",
        type: "impulse",
        simulationTime: 124,
        bodyIds: ["moon"],
        measurements: { magnitude: 0.5 },
        explanation: "Command evidence captured before the saved resume boundary.",
        detectorVersion: "orbital-lab.commands/1"
      },
      {
        id: "event:v2:1250:collision:4-moon-6-planet",
        type: "collision",
        simulationTime: 124.5,
        bodyIds: ["moon", "planet"],
        measurements: { relativeSpeed: 0.25 },
        explanation: "Core evidence retained from a prior higher-substep run.",
        detectorVersion: "orbital-lab.events/1"
      }
    ];

    loadDocumentIntoLiveUniverse(source);
    const loaded = useUniverseStore.getState();
    expect(loaded.simulationSnapshot).toMatchObject({ time: 125, step: 1_250 });
    expect(
      Object.values(loaded.simulationSnapshot?.trails ?? {}).every((trail) =>
        trail.points
          .filter((point) => point !== null)
          .every((point) => point.time === 125)
      )
    ).toBe(true);

    loaded.advanceSimulation(2);
    const resumed = useUniverseStore.getState();
    expect(resumed.simulationTime).toBeGreaterThan(125);
    expect(resumed.simulationSnapshot?.time).toBe(resumed.simulationTime);
    const body = resumed.bodies?.find((candidate) => !candidate.fixed);
    expect(body).toBeDefined();
    if (!body) return;
    resumed.applyImpulse(body.id, { x: body.mass * 0.1, y: 0 });

    const saved = createDocumentFromLiveUniverse("Resumed orbit", source);
    const eventTimes = saved.events.map((event) => event.simulationTime);
    const checkpointTimes = saved.checkpoints.map(
      (checkpoint) => checkpoint.snapshot.simulationTime
    );
    expect(eventTimes).toEqual([...eventTimes].sort((left, right) => left - right));
    expect(checkpointTimes).toEqual(
      [...checkpointTimes].sort((left, right) => left - right)
    );
    expect(saved.currentUniverse.simulationTime).toBeGreaterThan(125);
    expect(saved.checkpoints.at(-1)?.snapshot.simulationTime).toBe(
      saved.currentUniverse.simulationTime
    );
    expect(Math.max(...eventTimes)).toBeLessThanOrEqual(
      saved.currentUniverse.simulationTime
    );
    expect(new Set(saved.events.map((event) => event.id)).size).toBe(
      saved.events.length
    );
    expect(saved.events.map((event) => event.id)).toEqual(
      expect.arrayContaining(["live-command-1-impulse", "live-command-2-impulse"])
    );
  });
});
