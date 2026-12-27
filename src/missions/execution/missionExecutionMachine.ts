import {
  advanceSimulationMicrosteps,
  applySimulationCommand,
  type SimulationDefinition,
  type SimulationEvent,
  type SimulationSnapshot,
} from "../../simulation/core";
import {
  MISSION_CHECKPOINT_HASH_VERSION,
  MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION,
  MISSION_EXECUTION_CHUNK_MICROSTEPS,
  MAX_MISSION_EXECUTION_EVENTS,
  MAX_MISSION_LEDGER_ENTRIES,
  cloneCheckpoint,
  hashMissionCheckpoint,
  validateMissionExecutionCheckpoint,
  validateMissionExecutionInput,
  type MissionExecutionCheckpoint,
  type MissionExecutionInput,
  type MissionLedgerEntry,
  type ScheduledMissionCommand,
} from "./executionContracts";

export type MissionMachineStatus = "running" | "completed" | "numerical-failure";

export interface MissionMachineChunkResult {
  readonly status: MissionMachineStatus;
  readonly advancedMicrosteps: number;
  readonly appliedCommands: number;
  readonly checkpoint: MissionExecutionCheckpoint;
}

export class MissionExecutionMachine {
  private definition: SimulationDefinition;
  private snapshot: SimulationSnapshot;
  private logicalStep: number;
  private nextCommandIndex: number;
  private readonly appliedCommandIds: string[];
  private readonly appliedNodeIds: string[];
  private readonly events: SimulationEvent[];
  private readonly ledger: MissionLedgerEntry[];
  private readonly eventIds = new Set<string>();
  private status: MissionMachineStatus = "running";

  public constructor(
    private readonly input: MissionExecutionInput,
    resume?: MissionExecutionCheckpoint,
  ) {
    const validatedInput = validateMissionExecutionInput(input);
    if (!validatedInput.ok) throw new Error(validatedInput.error);
    this.input = validatedInput.value;
    if (resume) {
      const validatedCheckpoint = validateMissionExecutionCheckpoint(resume, this.input);
      if (!validatedCheckpoint.ok) throw new Error(validatedCheckpoint.error);
      const checkpoint = validatedCheckpoint.value;
      this.definition = checkpoint.definition;
      this.snapshot = checkpoint.snapshot;
      this.logicalStep = checkpoint.logicalStep;
      this.nextCommandIndex = checkpoint.nextCommandIndex;
      this.appliedCommandIds = [...checkpoint.appliedCommandIds];
      this.appliedNodeIds = [...checkpoint.appliedNodeIds];
      this.events = checkpoint.events.map(clonePlain);
      this.ledger = checkpoint.ledger.map(clonePlain);
    } else {
      this.definition = clonePlain(this.input.initialDefinition);
      this.snapshot = clonePlain(this.input.initialSnapshot);
      this.logicalStep = this.input.initialLogicalStep;
      this.nextCommandIndex = 0;
      this.appliedCommandIds = [];
      this.appliedNodeIds = [];
      this.events = [];
      this.ledger = [];
    }
    for (const event of this.events) {
      if (this.eventIds.has(event.id)) throw new Error(`Mission checkpoint contains duplicate event '${event.id}'.`);
      this.eventIds.add(event.id);
    }
    this.assertCursorConsistency();
  }

  public advanceChunk(maximumMicrosteps = MISSION_EXECUTION_CHUNK_MICROSTEPS): MissionMachineChunkResult {
    if (!Number.isSafeInteger(maximumMicrosteps) || maximumMicrosteps < 1 ||
        maximumMicrosteps > MISSION_EXECUTION_CHUNK_MICROSTEPS) {
      throw new Error(`Mission chunk size must be between 1 and ${MISSION_EXECUTION_CHUNK_MICROSTEPS}.`);
    }
    if (this.status !== "running") return this.chunkResult(0, 0);
    let advancedMicrosteps = 0;
    let appliedCommands = 0;
    while (advancedMicrosteps < maximumMicrosteps && this.status === "running") {
      appliedCommands += this.applyCommandsAtCursor();
      if (this.snapshot.step === this.input.targetCoreStep) {
        this.status = this.nextCommandIndex === this.input.commands.length ? "completed" : "numerical-failure";
        break;
      }
      const beforeStep = this.snapshot.step;
      const advanced = advanceSimulationMicrosteps(this.snapshot, this.definition, 1);
      this.appendEvents(advanced.events);
      if (advanced.snapshot.step <= beforeStep) {
        this.status = "numerical-failure";
        break;
      }
      this.snapshot = advanced.snapshot;
      advancedMicrosteps += 1;
      if (this.snapshot.step % this.definition.runtime.substeps === 0) this.logicalStep += 1;
    }
    if (this.snapshot.step > this.input.targetCoreStep) {
      throw new Error("Mission execution advanced beyond its exact target core step.");
    }
    return this.chunkResult(advancedMicrosteps, appliedCommands);
  }

  public get currentStatus(): MissionMachineStatus {
    return this.status;
  }

  public get currentDefinition(): SimulationDefinition {
    return clonePlain(this.definition);
  }

  public get currentSnapshot(): SimulationSnapshot {
    return clonePlain(this.snapshot);
  }

  public get currentLogicalStep(): number {
    return this.logicalStep;
  }

  public createCheckpoint(): MissionExecutionCheckpoint {
    const withoutHash = {
      schemaVersion: MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION,
      missionPlanId: this.input.missionPlanId,
      missionDefinitionHash: this.input.missionDefinitionHash,
      sourceHash: this.input.sourceHash,
      unitSystemHash: this.input.unitSystemHash,
      compilerVersion: this.input.compilerVersion,
      scheduleHash: this.input.scheduleHash,
      definition: clonePlain(this.definition),
      snapshot: clonePlain(this.snapshot),
      logicalStep: this.logicalStep,
      nextCommandIndex: this.nextCommandIndex,
      appliedCommandIds: [...this.appliedCommandIds],
      appliedNodeIds: [...this.appliedNodeIds],
      events: this.events.map(clonePlain),
      ledger: this.ledger.map(clonePlain),
      hashVersion: MISSION_CHECKPOINT_HASH_VERSION,
    } as const;
    return cloneCheckpoint({ ...withoutHash, hash: hashMissionCheckpoint(withoutHash) });
  }

  private applyCommandsAtCursor(): number {
    let applied = 0;
    while (this.input.commands[this.nextCommandIndex]?.coreStep === this.snapshot.step) {
      const scheduled = this.input.commands[this.nextCommandIndex];
      this.assertCommandTime(scheduled);
      if (this.appliedCommandIds.includes(scheduled.command.id)) {
        throw new Error(`Mission command '${scheduled.command.id}' would execute twice.`);
      }
      const application = applySimulationCommand(this.definition, this.snapshot, scheduled.command);
      this.definition = application.definition;
      this.snapshot = application.snapshot;
      this.appendEvents(application.events);
      this.appliedCommandIds.push(scheduled.command.id);
      if (!this.appliedNodeIds.includes(scheduled.nodeId)) this.appliedNodeIds.push(scheduled.nodeId);
      if (this.ledger.length >= MAX_MISSION_LEDGER_ENTRIES) {
        throw new Error("Mission execution exceeded its ledger retention bound.");
      }
      this.ledger.push({
        id: `mission-ledger:${scheduled.command.id}`,
        nodeId: scheduled.nodeId,
        commandId: scheduled.command.id,
        coreStep: this.snapshot.step,
        simulationTime: this.snapshot.time,
        phase: phaseForCommand(scheduled),
      });
      this.nextCommandIndex += 1;
      applied += 1;
    }
    const next = this.input.commands[this.nextCommandIndex];
    if (next && next.coreStep < this.snapshot.step) {
      throw new Error(`Mission command '${next.command.id}' is behind the execution cursor.`);
    }
    return applied;
  }

  private appendEvents(events: readonly SimulationEvent[]): void {
    for (const event of events) {
      if (this.eventIds.has(event.id)) throw new Error(`Mission execution generated duplicate event '${event.id}'.`);
      this.eventIds.add(event.id);
      this.events.push(clonePlain(event));
    }
    if (this.events.length > MAX_MISSION_EXECUTION_EVENTS) {
      this.events.splice(0, this.events.length - MAX_MISSION_EXECUTION_EVENTS);
      this.eventIds.clear();
      for (const event of this.events) this.eventIds.add(event.id);
    }
  }

  private assertCommandTime(command: ScheduledMissionCommand): void {
    const tolerance = Math.max(1e-12, Math.abs(command.simulationTime) * Number.EPSILON * 32);
    if (Math.abs(command.simulationTime - this.snapshot.time) > tolerance) {
      throw new Error(`Mission command '${command.command.id}' time does not match the core cursor.`);
    }
  }

  private assertCursorConsistency(): void {
    if (this.snapshot.step > this.input.targetCoreStep) {
      throw new Error("Mission checkpoint lies beyond the execution target.");
    }
    if (this.nextCommandIndex > this.input.commands.length) {
      throw new Error("Mission checkpoint command cursor exceeds the schedule.");
    }
    for (let index = 0; index < this.nextCommandIndex; index += 1) {
      if (this.input.commands[index].command.id !== this.appliedCommandIds[index]) {
        throw new Error("Mission checkpoint applied-command prefix does not match the schedule.");
      }
    }
  }

  private chunkResult(advancedMicrosteps: number, appliedCommands: number): MissionMachineChunkResult {
    return {
      status: this.status,
      advancedMicrosteps,
      appliedCommands,
      checkpoint: this.createCheckpoint(),
    };
  }
}

function phaseForCommand(command: ScheduledMissionCommand): MissionLedgerEntry["phase"] {
  switch (command.command.type) {
    case "apply-propulsive-impulse": return "instantaneous";
    case "start-finite-burn": return "burn-start";
    case "stop-finite-burn": return "burn-stop";
    default: return "mission";
  }
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
