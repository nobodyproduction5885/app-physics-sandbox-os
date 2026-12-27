import { describe, expect, it } from "vitest";
import { challengeCatalog } from "../catalog/challengeCatalog";
import {
  MAX_MISSION_PACK_BYTES,
  challengeToBuiltInMission,
  createMissionPack,
  duplicateBuiltInMission,
  parseMissionPackText,
  serializeMissionPack,
  updateAuthoredMission
} from "./missionAuthoring";
import { SI_UNIT_CONTEXT } from "../../units";

const now = "2026-08-08T00:00:00.000Z";

describe("strict mission and guided-study authoring", () => {
  it("keeps built-ins immutable and validates an independently editable duplicate", () => {
    const builtIn = challengeToBuiltInMission(challengeCatalog[0], now);
    expect(() => updateAuthoredMission(builtIn, { title: "mutated" }, now)).toThrow(/immutable/i);
    const duplicate = duplicateBuiltInMission(builtIn, { id: "mission:authored", now });
    const updated = updateAuthoredMission(duplicate, {
      title: "Authored stable orbit",
      successConditions: [{
        schemaVersion: 1,
        id: "condition:elapsed",
        type: "elapsed-time",
        comparator: ">=",
        value: 20,
        description: "Survive for twenty time units."
      }]
    }, "2026-08-08T00:01:00.000Z");
    expect(updated).toMatchObject({ builtIn: false, sourceMissionId: builtIn.id, title: "Authored stable orbit" });
    expect(builtIn.title).toBe(challengeCatalog[0].title);
  });

  it("round-trips bounded authored packs and rejects malformed, unsafe, unknown, and oversized input", () => {
    const mission = duplicateBuiltInMission(challengeToBuiltInMission(challengeCatalog[0], now), { id: "mission:pack", now });
    const pack = createMissionPack("mission-pack:test", "Test pack", [mission], now);
    expect(parseMissionPackText(serializeMissionPack(pack))).toEqual({ ok: true, value: pack });
    const legacy = structuredClone(pack) as unknown as Record<string, unknown>;
    legacy.schemaVersion = 1;
    delete legacy.unitContext;
    const legacyMission = (legacy.missions as Record<string, unknown>[])[0];
    legacyMission.schemaVersion = 1;
    delete legacyMission.unitContext;
    expect(parseMissionPackText(JSON.stringify(legacy))).toEqual({ ok: true, value: pack });
    expect(parseMissionPackText(JSON.stringify({ ...pack, unitContext: SI_UNIT_CONTEXT }))).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/unit systems/i) })
    );
    expect(parseMissionPackText("{bad")).toEqual(expect.objectContaining({ ok: false }));
    expect(parseMissionPackText(JSON.stringify({ ...pack, surprise: true }))).toEqual(expect.objectContaining({ ok: false, error: expect.stringMatching(/unknown/i) }));
    const unsafe = serializeMissionPack(pack).replace('"title": "Test pack"', '"__proto__": {}, "title": "Test pack"');
    expect(parseMissionPackText(unsafe)).toEqual(expect.objectContaining({ ok: false, error: expect.stringMatching(/unsafe/i) }));
    expect(parseMissionPackText(`{"padding":"${"x".repeat(MAX_MISSION_PACK_BYTES)}"}`)).toEqual(expect.objectContaining({ ok: false, error: expect.stringMatching(/size/i) }));
  });
});
