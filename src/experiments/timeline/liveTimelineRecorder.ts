import { createExperimentDocument } from "../model/experimentDocument";
import { bodyDiffToSimulationCommands } from "../../interactions/editor/groupTransactions";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot
} from "../../simulation/liveAdapter";
import type { SimulationCommand, SimulationDefinition } from "../../simulation/core";
import { useUniverseStudioStore } from "../../state/universeStudioStore";
import { useUniverseStore, type UniverseStore } from "../../state/universeStore";

let timelineSessionSequence = 0;

export function installLiveTimelineRecorder(): () => void {
  beginFromState(useUniverseStore.getState());
  return useUniverseStore.subscribe((current, previous) => {
    if (current.simulationType !== "nbody" || !current.bodies) return;
    if (shouldBeginNewSession(current, previous)) {
      beginFromState(current);
      return;
    }

    const previousSnapshot = previous.simulationSnapshot;
    const currentSnapshot = current.simulationSnapshot;
    if (!currentSnapshot) return;
    const currentDefinition = createLiveSimulationDefinition(
      current.bodies,
      current.params,
      "live-orbital-laboratory"
    );
    if (previousSnapshot && previousSnapshot.step === currentSnapshot.step &&
      nearlyEqual(previousSnapshot.time, currentSnapshot.time)) {
      const previousDefinition = createLiveSimulationDefinition(
        previous.bodies ?? [],
        previous.params,
        "live-orbital-laboratory"
      );
      const prefix = `live:${currentSnapshot.step}:${current.liveSimulationRevision}`;
      const commands = [
        ...bodyDiffToSimulationCommands(previous.bodies ?? [], current.bodies, prefix),
        ...definitionDiffCommands(previousDefinition, currentDefinition, `${prefix}:model`)
      ];
      const previousSelection = previousSnapshot.selectedBodyIds;
      const currentSelection = currentSnapshot.selectedBodyIds;
      if (JSON.stringify([...previousSelection].sort()) !==
        JSON.stringify([...currentSelection].sort())) {
        commands.push({
          id: `${prefix}:selection`,
          type: "set-selection",
          bodyIds: [...currentSelection].sort()
        });
      }
      if (commands.length > 0) {
        useUniverseStudioStore.getState().recordCommands({
          commands,
          simulationTime: currentSnapshot.time,
          coreStep: currentSnapshot.step,
          logicalStep: current.stepCount,
          definition: currentDefinition,
          snapshot: currentSnapshot,
          summary: commands.length > 1
            ? `Atomic intervention (${commands.length} commands)`
            : undefined
        });
      }
    }

    const previousEventIds = new Set(previous.simulationEvents.map((event) => event.id));
    const events = current.simulationEvents.filter((event) => !previousEventIds.has(event.id));
    if (events.length > 0) {
      useUniverseStudioStore.getState().recordEvents({
        events,
        acceptedCoreStep: currentSnapshot.step,
        logicalStep: current.stepCount,
        definition: currentDefinition,
        snapshot: currentSnapshot
      });
    } else {
      useUniverseStudioStore.getState().updateLatest(
        currentDefinition,
        currentSnapshot,
        current.stepCount
      );
    }
  });
}

function beginFromState(state: UniverseStore): void {
  if (state.simulationType !== "nbody" || !state.bodies) return;
  timelineSessionSequence += 1;
  const definition = createLiveSimulationDefinition(
    state.bodies,
    state.params,
    "live-orbital-laboratory"
  );
  const snapshot = state.simulationSnapshot ?? createSeededLiveSimulationSnapshot(definition, {
    simulationTime: state.simulationTime,
    logicalStepCount: state.stepCount,
    selectedBodyId: state.selectedBodyId
  });
  const now = new Date().toISOString();
  const sourceDocument = createExperimentDocument({
    id: `timeline-source:${timelineSessionSequence}`,
    title: `Timeline source — ${state.currentPresetId}`,
    initialUniverse: {
      simulationType: "nbody",
      params: { ...state.params },
      bodies: state.bodies.map(cloneBody),
      simulationTime: state.simulationTime,
      stepCount: state.stepCount
    },
    currentUniverse: {
      simulationType: "nbody",
      params: { ...state.params },
      bodies: state.bodies.map(cloneBody),
      simulationTime: state.simulationTime,
      stepCount: state.stepCount
    },
    simulation: {
      timestep: state.params.dt,
      integrator: state.params.integrator ?? "velocity-verlet",
      accuracyMode: state.params.accuracyMode ?? "interactive",
      collisionPolicy: state.params.collisionPolicy ?? "elastic",
      restitution: state.params.restitution ?? 0.8,
      runDuration: state.simulationTime,
      seed: null
    }
  }, { now });
  useUniverseStudioStore.getState().beginSession({
    timelineId: `timeline:${timelineSessionSequence}`,
    sourceDocument,
    definition,
    snapshot,
    logicalStep: state.stepCount,
    createdAt: now
  });
}

function shouldBeginNewSession(current: UniverseStore, previous: UniverseStore): boolean {
  return current.simulationType !== previous.simulationType ||
    current.currentPresetId !== previous.currentPresetId ||
    current.importedBaseline !== previous.importedBaseline ||
    current.simulationTime < previous.simulationTime ||
    current.stepCount < previous.stepCount ||
    (previous.simulationSnapshot !== null && current.simulationSnapshot === null);
}

function definitionDiffCommands(
  previous: SimulationDefinition,
  current: SimulationDefinition,
  prefix: string
): SimulationCommand[] {
  const commands: SimulationCommand[] = [];
  if (JSON.stringify(previous.forceModel) !== JSON.stringify(current.forceModel)) {
    commands.push({ id: `${prefix}:force`, type: "set-force-model", forceModel: current.forceModel });
  }
  if (JSON.stringify(previous.collisionPolicy) !== JSON.stringify(current.collisionPolicy)) {
    commands.push({ id: `${prefix}:collision`, type: "set-collision-policy", policy: current.collisionPolicy });
  }
  if (JSON.stringify(previous.integrator) !== JSON.stringify(current.integrator)) {
    commands.push({ id: `${prefix}:integrator`, type: "set-integrator", integrator: current.integrator });
  }
  if (previous.runtime.timestep !== current.runtime.timestep) {
    commands.push({ id: `${prefix}:timestep`, type: "set-timestep", timestep: current.runtime.timestep });
  }
  return commands;
}

function cloneBody<T extends NonNullable<UniverseStore["bodies"]>[number]>(body: T): T {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  };
}

function nearlyEqual(left: number, right: number): boolean {
  return Math.abs(left - right) <= Math.max(1e-12, Math.abs(left) * Number.EPSILON * 32);
}
