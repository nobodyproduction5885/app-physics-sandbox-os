import { describe, expect, it } from "vitest";
import { createSimulationSnapshot } from "../simulation/core";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import { validateNBodyInputs } from "../simulation/simulationGuard";
import {
  presets,
  supportedPresetCatalog,
  supportedPresetIds
} from "./presets";

describe("documented orbital preset library", () => {
  it("keeps every supported descriptor backed by a valid deterministic N-body scenario", () => {
    expect(supportedPresetCatalog.map((preset) => preset.id)).toEqual(
      [...supportedPresetIds]
    );

    for (const id of supportedPresetIds) {
      const preset = presets[id];
      expect(preset.simulationType).toBe("nbody");
      const bodies = preset.bodies;
      if (preset.simulationType !== "nbody" || !bodies) {
        throw new Error(`${id} must remain an N-body preset`);
      }
      expect(validateNBodyInputs(bodies, preset.params)).toBeNull();
      expect(() =>
        createSimulationSnapshot(
          createLiveSimulationDefinition(bodies, preset.params, `preset-${id}`)
        )
      ).not.toThrow();
    }
  });
});
