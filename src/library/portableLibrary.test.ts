import { describe, expect, it } from "vitest";
import { createLabScriptEditorDocument } from "../labscript";
import { labScriptLabPackAdapter } from "../labpacks/coreAdapters";
import { hashLabPackDocument, type LabPackTargetDocument } from "../labpacks";
import {
  createLibraryOrganization,
  createPortableLibraryBackup,
  serializePortableLibraryBackup,
  stagePortableLibraryRestore,
  validatePortableLibraryBackup,
  validateStagedPortableLibraryRestore,
  type PortableDocumentValidator,
} from ".";

const timestamp = "2026-08-16T12:00:00.000Z";

describe("portable Mission Control library", () => {
  it("round-trips a profile-bound complete inventory through a hash-bound staged plan", () => {
    const document = target("portable-script", false);
    const backup = createPortableLibraryBackup({
      id: "backup:one",
      profileId: "profile-a",
      createdAt: timestamp,
      sourceGeneration: 7,
      organization: createLibraryOrganization("library:profile-a", timestamp),
      activeDocuments: [document],
      recoverableDocuments: [],
      validateDocument,
    });
    expect(validatePortableLibraryBackup(backup, validateDocument)).toEqual({ ok: true, value: backup });

    const staged = stagePortableLibraryRestore({
      id: "restore:one",
      text: serializePortableLibraryBackup(backup),
      profileId: "profile-a",
      expectedGeneration: 9,
      validateDocument,
    });
    expect(staged.expectedGeneration).toBe(9);
    expect(validateStagedPortableLibraryRestore(staged, validateDocument)).toEqual({ ok: true, value: staged });
  });

  it("rejects cross-profile restore, tampering, corrupt documents, and identity overlap atomically", () => {
    const document = target("portable-script", false);
    const backup = createPortableLibraryBackup({
      id: "backup:strict",
      profileId: "profile-a",
      createdAt: timestamp,
      sourceGeneration: 1,
      organization: createLibraryOrganization("library:profile-a", timestamp),
      activeDocuments: [document],
      recoverableDocuments: [],
      validateDocument,
    });
    expect(() => stagePortableLibraryRestore({
      id: "restore:cross-profile",
      text: serializePortableLibraryBackup(backup),
      profileId: "profile-b",
      expectedGeneration: 1,
      validateDocument,
    })).toThrow(/belongs to profile/u);

    const tampered = { ...backup, sourceGeneration: 2 };
    expect(validatePortableLibraryBackup(tampered, validateDocument)).toMatchObject({ ok: false, error: expect.stringMatching(/hash/u) });
    const corrupt = { ...document, contentHash: "fnv1a32:00000000" };
    expect(() => createPortableLibraryBackup({
      id: "backup:corrupt",
      profileId: "profile-a",
      createdAt: timestamp,
      sourceGeneration: 1,
      organization: createLibraryOrganization("library:profile-a", timestamp),
      activeDocuments: [corrupt],
      recoverableDocuments: [],
      validateDocument,
    })).toThrow(/corrupt|hash/u);
    expect(() => createPortableLibraryBackup({
      id: "backup:overlap",
      profileId: "profile-a",
      createdAt: timestamp,
      sourceGeneration: 1,
      organization: createLibraryOrganization("library:profile-a", timestamp),
      activeDocuments: [document],
      recoverableDocuments: [document],
      validateDocument,
    })).toThrow(/identity-isolated|built-in/u);
  });
});

function target(id: string, builtIn: boolean): LabPackTargetDocument {
  const document = createLabScriptEditorDocument(id, "labscript 1;\nrun {duration: 1, seed: 1};\n");
  const parsed = labScriptLabPackAdapter.validate(document);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    kind: "labscript",
    id,
    contentHash: hashLabPackDocument(parsed.value),
    mutability: "mutable",
    builtIn,
    document: parsed.value as unknown as LabPackTargetDocument["document"],
  };
}

const validateDocument: PortableDocumentValidator = (document) => {
  const parsed = labScriptLabPackAdapter.validate(document.document);
  return parsed.ok && parsed.value.id === document.id && hashLabPackDocument(parsed.value) === document.contentHash
    ? { ok: true }
    : { ok: false, error: parsed.ok ? "LabScript identity or hash mismatch." : parsed.error };
};
