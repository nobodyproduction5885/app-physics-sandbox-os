import { describe, expect, it } from "vitest";
import { assessRecoveryCapability } from "./recoveryCapability";

const durable = {
  expectedProfileId: "profile:a",
  currentProfileId: "profile:a",
  expectedSessionGeneration: 7,
  currentSessionGeneration: 7,
  localProfileStorageAvailable: true,
  scenarioFoundryStorageAvailable: true,
  missionArtifactRepositoryAvailable: true,
  applicationCompatible: true,
};

describe("recovery capability", () => {
  it("distinguishes durable commit, volatile inspection, and each blocked repository", () => {
    expect(assessRecoveryCapability(durable)).toMatchObject({ mode: "durable-available", canInspect: true, canStage: true, canCommit: true });
    expect(assessRecoveryCapability({ ...durable, localProfileStorageAvailable: false })).toMatchObject({ mode: "inspect-only", canInspect: true, canStage: false, canCommit: false, reasons: [expect.stringMatching(/local profile/u)] });
    expect(assessRecoveryCapability({ ...durable, scenarioFoundryStorageAvailable: false })).toMatchObject({ mode: "inspect-only", canInspect: true, canStage: false, canCommit: false, reasons: [expect.stringMatching(/IndexedDB/u)] });
    expect(assessRecoveryCapability({ ...durable, missionArtifactRepositoryAvailable: false })).toMatchObject({ mode: "inspect-only", canInspect: true, canStage: false, canCommit: false, reasons: [expect.stringMatching(/mission-artifact/u)] });
  });

  it("fails closed when capability, profile, or session changes after a descriptor is created", () => {
    const descriptor = assessRecoveryCapability(durable);
    const changed = assessRecoveryCapability({ ...durable, localProfileStorageAvailable: false });
    expect(changed.capabilityHash).not.toBe(descriptor.capabilityHash);
    expect(changed.canCommit).toBe(false);
    expect(assessRecoveryCapability({ ...durable, currentProfileId: "profile:b" })).toMatchObject({ canInspect: false, canStage: false, canCommit: false });
    expect(assessRecoveryCapability({ ...durable, currentSessionGeneration: 8 })).toMatchObject({ canInspect: false, canStage: false, canCommit: false });
  });
});
