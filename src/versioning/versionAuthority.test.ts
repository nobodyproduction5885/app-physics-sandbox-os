import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { LAB_PACK_MANIFEST_SCHEMA_VERSION } from "../labpacks/manifest";
import { LIBRARY_BACKUP_SCHEMA_VERSION } from "../library/backupRestore";
import { ONBOARDING_DOCUMENT_SCHEMA_VERSION } from "../launchpad/onboardingDocument";
import { SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION } from "../orchestration/scenario/scenarioFoundryStorage";
import { SCENARIO_DOCUMENT_SCHEMA_VERSION } from "../scenarios/model/scenarioDocument";
import { MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION } from "../state/missionControlOsStore";
import { SUPPORT_BUNDLE_SCHEMA_VERSION } from "../diagnostics/supportBundle";
import { WORKSPACE_LAYOUT_SCHEMA_VERSION } from "../workspaces/workspaceDocument";
import {
  APPLICATION_COMPATIBILITY_VERSION,
  PACKAGE_VERSION,
  PRODUCT_ERA,
  assessApplicationCompatibility,
  createProductVersionAuthority,
  validateProductVersionAuthority,
} from "./versionAuthority";

describe("Physics Sandbox OS version authority", () => {
  it("keeps product era, private package, compatibility, schema, graph, and release versions independent", async () => {
    const authority = createProductVersionAuthority("3.0.0-graph-56989054b8b74da4");
    const packageDocument = JSON.parse(await readFile("package.json", "utf8")) as { version: string };

    expect(PRODUCT_ERA).toBe("4.1");
    expect(PACKAGE_VERSION).toBe("0.1.0");
    expect(packageDocument.version).toBe(PACKAGE_VERSION);
    expect(APPLICATION_COMPATIBILITY_VERSION).toBe("4.0.0");
    expect(authority.schemaVersions).toEqual({
      "lab-pack": LAB_PACK_MANIFEST_SCHEMA_VERSION,
      "library-backup": LIBRARY_BACKUP_SCHEMA_VERSION,
      "mission-control-shell": MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
      onboarding: ONBOARDING_DOCUMENT_SCHEMA_VERSION,
      scenario: SCENARIO_DOCUMENT_SCHEMA_VERSION,
      "scenario-foundry-storage": SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION,
      "support-bundle": SUPPORT_BUNDLE_SCHEMA_VERSION,
      workspace: WORKSPACE_LAYOUT_SCHEMA_VERSION,
    });
    expect(authority.assetGraphVersion).toBe("3.0.0-graph-56989054b8b74da4");
    expect(authority.releaseVersion).toBeNull();
    expect(authority.releaseState).toBe("not-authorized");
    expect(validateProductVersionAuthority(authority)).toEqual({ ok: true, value: authority });
  });

  it("does not infer compatibility from a similar product label or package version", () => {
    expect(assessApplicationCompatibility("4.0.0", "4.0.0").compatible).toBe(true);
    expect(assessApplicationCompatibility("4.0.0", "4.1.0")).toMatchObject({ compatible: false });
    expect(assessApplicationCompatibility("10.0.0", "4.1.0")).toMatchObject({ compatible: true });
    expect(() => assessApplicationCompatibility("4.1", "4.0.0")).toThrow(/semantic/u);
  });

  it("rejects forged release authority, schema drift, graph confusion, and stale hashes", () => {
    const authority = createProductVersionAuthority("3.0.0-development");
    expect(validateProductVersionAuthority({ ...authority, releaseVersion: "4.1.0" })).toMatchObject({ ok: false });
    expect(validateProductVersionAuthority({
      ...authority,
      schemaVersions: { ...authority.schemaVersions, scenario: 41 },
    })).toMatchObject({ ok: false });
    expect(() => createProductVersionAuthority("4.1.0")).toThrow(/asset graph/u);
    expect(validateProductVersionAuthority({ ...authority, authorityHash: "fnv1a32:00000000" })).toMatchObject({ ok: false });
  });
});
