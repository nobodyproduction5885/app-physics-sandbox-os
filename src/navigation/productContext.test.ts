import { describe, expect, it } from "vitest";
import {
  createProductContextDescriptor,
  productContextBreadcrumbs,
  resolveExactContextTarget,
  validateProductContextDescriptor,
  type ProductContextInput,
} from "./productContext";

describe("shared product context", () => {
  it("leads with readable labels while preserving exact copyable authority", () => {
    const longId = `scenario:${"x".repeat(180)}`;
    const context = createProductContextDescriptor(input({ documentId: longId, title: "Lunar transfer" }));
    expect(productContextBreadcrumbs(context)).toEqual(["Profile profile:a", "Scenario Foundry", "Lunar transfer"]);
    expect(context.documentId).toBe(longId);
    expect(context.contextHash).toMatch(/^fnv1a32:/u);
    expect(validateProductContextDescriptor(context)).toEqual({ ok: true, value: context });
  });

  it("keeps same-title and cross-profile documents distinct and refuses stale hashes", () => {
    const a = createProductContextDescriptor(input({ profileId: "profile:a", documentId: "scenario:a", contentHash: "fnv1a32:aaaaaaaa" }));
    const b = createProductContextDescriptor(input({ profileId: "profile:b", storageId: "storage:b", repositoryId: "repository:b", workspaceId: "workspace:b", documentId: "scenario:b", contentHash: "fnv1a32:bbbbbbbb" }));
    expect(resolveExactContextTarget(a, [a, b])).toEqual(a);
    expect(resolveExactContextTarget({ ...a, contentHash: "fnv1a32:00000000" }, [a, b])).toBeNull();
    expect(resolveExactContextTarget({ ...a, profileId: "profile:b" }, [a, b])).toBeNull();
  });

  it("rejects contradictory mutable/built-in state, unsafe keys, and forged hashes", () => {
    const context = createProductContextDescriptor(input());
    expect(validateProductContextDescriptor({ ...context, mode: "editable", mutability: "immutable-content-addressed" })).toMatchObject({ ok: false });
    expect(validateProductContextDescriptor({ ...context, builtIn: true, authorityRole: "active-profile" })).toMatchObject({ ok: false });
    expect(validateProductContextDescriptor({ ...context, contextHash: "fnv1a32:00000000" })).toMatchObject({ ok: false });
    expect(validateProductContextDescriptor({ ...context, constructor: "unsafe" })).toMatchObject({ ok: false });
  });
});

function input(patch: Partial<ProductContextInput> = {}): ProductContextInput {
  return {
    profileId: "profile:a",
    storageId: "storage:a",
    repositoryId: "repository:a",
    workspaceId: "workspace:a",
    sessionGeneration: 1,
    workspaceKind: "scenario-foundry",
    documentKind: "scenario",
    documentId: "scenario:a",
    documentRevision: 2,
    documentGeneration: 3,
    contentHash: "fnv1a32:aaaaaaaa",
    scientificHash: "fnv1a32:bbbbbbbb",
    artifactHash: null,
    mode: "editable",
    availability: "active",
    mutability: "mutable",
    builtIn: false,
    authorityRole: "active-profile",
    title: "Lunar transfer",
    summary: "Exact Scenario authority.",
    sourceLabel: "Profile-scoped Scenario repository",
    lineage: ["user-authored"],
    ...patch,
  };
}
