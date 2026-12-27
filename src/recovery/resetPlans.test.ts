import { describe, expect, it, vi } from "vitest";
import { classifyRecoveryCase } from "./recoveryCases";
import { createResetPlan, executeResetPlan, type ResetExecutor, type ResetInventoryItem } from "./resetPlans";

const INVENTORY: readonly ResetInventoryItem[] = [
  { repositoryId: "repository:mission", label: "Mission Control shell and Library", recordCount: 8, byteLength: 4_096, generation: 11, contentHash: "fnv1a32:11111111" },
  { repositoryId: "repository:scenario", label: "Scenario Foundry documents and retained evidence", recordCount: 3, byteLength: 8_192, generation: 17, contentHash: "fnv1a32:22222222" },
];

describe("reset and recovery boundaries", () => {
  it("keeps five reset categories distinct and marks only exact user-data deletion destructive", () => {
    const categories = ["presentation-session", "derived-index", "application-cache", "recovery-state", "user-data"] as const;
    const plans = categories.map((category) => createResetPlan("profile:a", category, INVENTORY));
    expect(plans.filter((plan) => plan.destructiveUserDataDeletion).map((plan) => plan.category)).toEqual(["user-data"]);
    expect(plans.slice(0, 4).every((plan) => plan.confirmationPhrase === null && !plan.backupRecommended)).toBe(true);
    expect(plans[4]).toMatchObject({ backupRecommended: true, confirmationPhrase: "DELETE PROFILE profile:a" });
    expect(plans.map((plan) => plan.consequence).join(" ")).not.toMatch(/clear everything/iu);
    expect(() => createResetPlan("profile:a", "everything" as never, INVENTORY)).toThrow(/category/iu);
  });

  it("routes each plan to only its allowlisted operation and requires exact destructive confirmation", async () => {
    const executor = mockExecutor();
    await executeResetPlan(createResetPlan("profile:a", "presentation-session", INVENTORY), null, executor);
    await executeResetPlan(createResetPlan("profile:a", "derived-index", INVENTORY), null, executor);
    await executeResetPlan(createResetPlan("profile:a", "application-cache", INVENTORY), null, executor);
    await executeResetPlan(createResetPlan("profile:a", "recovery-state", INVENTORY), null, executor);
    const destructive = createResetPlan("profile:a", "user-data", INVENTORY);
    await expect(executeResetPlan(destructive, "delete", executor)).rejects.toThrow(/exact confirmation/u);
    expect(executor.deleteUserData).not.toHaveBeenCalled();
    await executeResetPlan(destructive, destructive.confirmationPhrase, executor);
    expect(executor.resetPresentation).toHaveBeenCalledTimes(1);
    expect(executor.rebuildDerivedIndex).toHaveBeenCalledTimes(1);
    expect(executor.clearApplicationCaches).toHaveBeenCalledTimes(1);
    expect(executor.clearRecoveryState).toHaveBeenCalledTimes(1);
    expect(executor.deleteUserData).toHaveBeenCalledTimes(1);
  });

  it("rejects forged confirmation metadata even when the original plan hash is retained", async () => {
    const executor = mockExecutor();
    const destructive = createResetPlan("profile:a", "user-data", INVENTORY);
    await expect(executeResetPlan({ ...destructive, destructiveUserDataDeletion: false }, null, executor)).rejects.toThrow(/forged|stale|inconsistent/u);
    await expect(executeResetPlan({ ...destructive, confirmationPhrase: null }, null, executor)).rejects.toThrow(/forged|stale|inconsistent/u);
    await expect(executeResetPlan({ ...destructive, category: "everything" as never }, destructive.confirmationPhrase, executor)).rejects.toThrow(/category/u);
    expect(executor.inventory).not.toHaveBeenCalled();
    expect(executor.deleteUserData).not.toHaveBeenCalled();
  });

  it.each(["generation", "contentHash"] as const)("refuses a changed %s independently of unchanged counts and bytes", async (field) => {
    const sameSizeChanged = INVENTORY.map((entry, index) => index === 0
      ? { ...entry, [field]: field === "generation" ? entry.generation + 1 : "fnv1a32:aaaaaaaa" }
      : entry);
    const executor = mockExecutor(sameSizeChanged);
    await expect(executeResetPlan(createResetPlan("profile:a", "user-data", INVENTORY), "DELETE PROFILE profile:a", executor))
      .rejects.toThrow(/inventory changed/u);
    expect(executor.deleteUserData).not.toHaveBeenCalled();
  });

  it("refuses stale inventory or forged plan hashes", async () => {
    const stale = mockExecutor([...INVENTORY, {
      repositoryId: "repository:new", label: "New", recordCount: 1, byteLength: 1, generation: 1, contentHash: "fnv1a32:33333333",
    }]);
    await expect(executeResetPlan(createResetPlan("profile:a", "recovery-state", INVENTORY), null, stale)).rejects.toThrow(/inventory changed/u);
    const executor = mockExecutor();
    await expect(executeResetPlan({ ...createResetPlan("profile:a", "derived-index", INVENTORY), planHash: "fnv1a32:00000000" }, null, executor)).rejects.toThrow(/forged|stale/u);

    for (const code of ["quota-exceeded", "storage-blocked", "corrupt-record", "incompatible-schema", "stale-generation", "interrupted-write", "interrupted-update", "missing-dependency", "partial-migration"] as const) {
      expect(classifyRecoveryCase(code)).toMatchObject({ code, userDataChanged: false });
    }
  });
});

function mockExecutor(inventory: readonly ResetInventoryItem[] = INVENTORY): ResetExecutor & Record<string, ReturnType<typeof vi.fn>> {
  return {
    inventory: vi.fn(async () => inventory),
    resetPresentation: vi.fn(async () => undefined),
    rebuildDerivedIndex: vi.fn(async () => undefined),
    clearApplicationCaches: vi.fn(async () => undefined),
    clearRecoveryState: vi.fn(async () => undefined),
    deleteUserData: vi.fn(async () => undefined),
  };
}
