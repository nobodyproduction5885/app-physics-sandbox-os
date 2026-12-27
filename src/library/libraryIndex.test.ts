import { describe, expect, it } from "vitest";
import {
  createLibraryOrganization,
  recordLibraryRecent,
  removeLibraryCollection,
  updateLibraryOrganizationItem,
  upsertLibraryCollection,
  validateLibraryDescriptor,
  validateLibraryOrganization,
  type AuthoritativeLibraryDescriptor,
  type LibraryDocumentKind
} from "./libraryItem";
import { planLibraryMutation, rebuildLibraryIndex, validateLibraryIndex } from "./libraryIndex";
import { searchLibraryIndex } from "./search";

const t0 = "2026-08-16T14:00:00.000Z";
const t1 = "2026-08-16T15:00:00.000Z";

function descriptor(input: {
  key: string;
  title: string;
  kind?: LibraryDocumentKind;
  hash?: string;
  availability?: AuthoritativeLibraryDescriptor["availability"];
  mutability?: AuthoritativeLibraryDescriptor["mutability"];
  updatedAt?: string;
}): AuthoritativeLibraryDescriptor {
  const [repositoryId = "experiments", documentId = input.key] = input.key.split(":");
  return {
    schemaVersion: 1,
    documentKey: input.key,
    repositoryId,
    documentKind: input.kind ?? "experiment",
    documentId,
    title: input.title,
    summary: `${input.title} scientific document`,
    createdAt: t0,
    updatedAt: input.updatedAt ?? t1,
    revision: 3,
    contentHash: input.hash ?? `hash-${documentId}`,
    byteLength: 512,
    mutability: input.mutability ?? "mutable",
    availability: input.availability ?? "active",
    facets: {
      bodies: input.title.includes("Europa") ? ["Europa", "Jupiter"] : ["Mars"],
      spacecraft: input.title.includes("Europa") ? ["Clipper"] : ["Odyssey"],
      objectives: ["orbit insertion"],
      scripts: ["verify-transfer"],
      times: ["2030-01-01T00:00:00Z"]
    }
  };
}

describe("derived library index", () => {
  it("strictly validates metadata-only authoritative descriptors", () => {
    const valid = descriptor({ key: "experiments:europa", title: "Europa transfer" });
    expect(validateLibraryDescriptor(valid)).toMatchObject({ ok: true });
    expect(validateLibraryDescriptor({ ...valid, authoritativeDocument: { massive: true } })).toMatchObject({ ok: false });
    expect(validateLibraryDescriptor({ ...valid, facets: { ...valid.facets, bodies: ["Europa", "Europa"] } })).toMatchObject({ ok: false });
  });

  it("maintains bounded authoritative collections, tags, pins, archive state, and recents", () => {
    let organization = createLibraryOrganization("organization-main", t0);
    organization = upsertLibraryCollection(organization, {
      id: "collection-outer-planets",
      label: "Outer planets",
      description: "Jovian mission studies",
      createdAt: t0,
      updatedAt: t1
    });
    organization = updateLibraryOrganizationItem(organization, "experiments:europa", {
      tags: ["jupiter", "transfer"],
      collectionIds: ["collection-outer-planets"],
      pinned: true,
      archived: false
    }, t1);
    organization = recordLibraryRecent(organization, "experiments:europa", t1);
    expect(validateLibraryOrganization(organization)).toMatchObject({ ok: true });
    expect(organization.items[0]).toMatchObject({ pinned: true, collectionIds: ["collection-outer-planets"] });
    const removed = removeLibraryCollection(organization, "collection-outer-planets", t1);
    expect(removed.collections).toHaveLength(0);
    expect(removed.items[0].collectionIds).toEqual([]);
  });

  it("rebuilds deterministically while isolating malformed and duplicate authoritative records", () => {
    let organization = createLibraryOrganization("organization-main", t0);
    organization = updateLibraryOrganizationItem(organization, "missing:document", { tags: ["orphan"] }, t1);
    const europa = descriptor({ key: "experiments:europa", title: "Europa transfer" });
    const mars = descriptor({ key: "experiments:mars", title: "Mars transfer" });
    const duplicate = { ...europa, title: "Conflicting Europa" };
    const malformed = { ...mars, revision: -1 };
    const rebuilt = rebuildLibraryIndex([mars, europa, duplicate, malformed], organization, {
      id: "index-main", generation: 7, builtAt: t1
    });
    expect(rebuilt.index.entries.map((entry) => entry.documentKey)).toEqual(["experiments:mars"]);
    expect(rebuilt.errors).toHaveLength(3);
    expect(rebuilt.errors.map((error) => error.documentKey)).toEqual(["experiments:mars", "experiments:europa", "experiments:europa"]);
    expect(rebuilt.missingOrganizationKeys).toEqual(["missing:document"]);
    const rebuiltAgain = rebuildLibraryIndex([mars, europa, duplicate, malformed], organization, {
      id: "index-main", generation: 7, builtAt: t1
    });
    expect(rebuiltAgain).toEqual(rebuilt);
  });

  it("enriches a rebuild from organization metadata without making the index authoritative", () => {
    let organization = createLibraryOrganization("organization-main", t0);
    organization = upsertLibraryCollection(organization, {
      id: "collection-transfers", label: "Transfers", description: "Transfer studies", createdAt: t0, updatedAt: t1
    });
    organization = updateLibraryOrganizationItem(organization, "experiments:europa", {
      tags: ["jovian"], collectionIds: ["collection-transfers"], pinned: true, archived: true
    }, t1);
    organization = recordLibraryRecent(organization, "experiments:europa", t1);
    const rebuilt = rebuildLibraryIndex([
      descriptor({ key: "experiments:mars", title: "Mars transfer" }),
      descriptor({ key: "experiments:europa", title: "Europa transfer" })
    ], organization, { id: "index-main", generation: 1, builtAt: t1 });
    expect(rebuilt.index.entries.map((entry) => entry.documentKey)).toEqual(["experiments:europa", "experiments:mars"]);
    expect(rebuilt.index.entries[0]).toMatchObject({ tags: ["jovian"], pinned: true, archived: true, recentRank: 0 });
    expect(Object.hasOwn(rebuilt.index.entries[0], "document")).toBe(false);
    const revalidated = validateLibraryIndex(rebuilt.index);
    if (!revalidated.ok) throw new Error(revalidated.error);
    expect(revalidated.ok).toBe(true);
    expect(validateLibraryIndex({ ...rebuilt.index, injected: true })).toMatchObject({ ok: false });
  });

  it("rejects corrupt derived collection membership and can be discarded and rebuilt", () => {
    const rebuilt = rebuildLibraryIndex([descriptor({ key: "experiments:europa", title: "Europa transfer" })],
      createLibraryOrganization("organization-main", t0), { id: "index-main", generation: 1, builtAt: t1 });
    const corrupt = {
      ...rebuilt.index,
      entries: [{ ...rebuilt.index.entries[0], collectionIds: ["unknown-collection"] }]
    };
    expect(validateLibraryIndex(corrupt)).toMatchObject({ ok: false });
    expect(rebuildLibraryIndex([descriptor({ key: "experiments:europa", title: "Europa transfer" })],
      createLibraryOrganization("organization-main", t0), { id: "index-rebuilt", generation: 2, builtAt: t1 }).index.entries).toHaveLength(1);
  });

  it("searches title, type, tags, collections, bodies, spacecraft, objectives, scripts, and time deterministically", () => {
    let organization = createLibraryOrganization("organization-main", t0);
    organization = upsertLibraryCollection(organization, {
      id: "collection-jovian", label: "Jovian", description: "Outer planets", createdAt: t0, updatedAt: t1
    });
    organization = updateLibraryOrganizationItem(organization, "experiments:europa", {
      tags: ["gravity-assist"], collectionIds: ["collection-jovian"], pinned: true
    }, t1);
    const index = rebuildLibraryIndex([
      descriptor({ key: "experiments:mars", title: "Mars transfer" }),
      descriptor({ key: "experiments:europa", title: "Europa transfer" })
    ], organization, { id: "index-main", generation: 1, builtAt: t1 }).index;
    expect(searchLibraryIndex(index, "Clipper insertion").map((result) => result.entry.documentKey)).toEqual(["experiments:europa"]);
    expect(searchLibraryIndex(index, "gravity-assist", { pinned: true })[0].matchedFields).toContain("tag");
    expect(searchLibraryIndex(index, "collection-jovian")[0].matchedFields).toContain("collection");
    expect(searchLibraryIndex(index, "Jovian")[0].matchedFields).toContain("collection");
    expect(searchLibraryIndex(index, "verify-transfer")[0].matchedFields).toContain("script");
    expect(searchLibraryIndex(index, "2030-01")[0].matchedFields).toContain("time");
    expect(searchLibraryIndex(index, "", {}, "title").map((result) => result.entry.title)).toEqual(["Europa transfer", "Mars transfer"]);
  });

  it("requires explicit repository mutation plans and truthful duplicate semantics", () => {
    const mutable = rebuildLibraryIndex([descriptor({ key: "experiments:europa", title: "Europa transfer" })],
      createLibraryOrganization("organization-main", t0), { id: "index-main", generation: 1, builtAt: t1 }).index.entries[0];
    expect(planLibraryMutation(mutable, "delete")).toMatchObject({ ok: true, value: { confirmation: "always" } });
    expect(planLibraryMutation(mutable, "duplicate")).toMatchObject({ ok: true, value: { duplication: "deep-clone-required" } });
    const immutable = { ...mutable, mutability: "immutable-content-addressed" as const };
    expect(planLibraryMutation(immutable, "duplicate")).toMatchObject({
      ok: true, value: { duplication: "immutable-hash-deduplication-allowed" }
    });
    expect(planLibraryMutation(mutable, "restore")).toMatchObject({ ok: false });
    expect(planLibraryMutation({ ...mutable, availability: "recoverable" }, "restore")).toMatchObject({ ok: true });
  });
});
