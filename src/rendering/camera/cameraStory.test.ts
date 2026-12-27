import { describe, expect, it } from "vitest";
import { resolveCameraTarget, validateCameraBookmarks, validateStoryDocument } from "./cameraStory";

const now = "2026-08-08T00:00:00.000Z";

describe("camera bookmarks and scientific stories", () => {
  it("validates bounded bookmarks and stories", () => {
    expect(validateCameraBookmarks([{
      schemaVersion: 1,
      id: "bookmark:one",
      name: "Wide system",
      center: { x: 0, y: 0 },
      zoom: 2,
      followMode: "none",
      targetId: null,
      overlayPreset: "analyze",
      selectedBodyIds: ["a", "b"],
      createdAt: now
    }])).toMatchObject({ ok: true });
    expect(validateStoryDocument({
      schemaVersion: 1,
      id: "story:one",
      title: "Orbit story",
      reducedMotion: true,
      createdAt: now,
      updatedAt: now,
      steps: [{
        id: "step:one",
        title: "Checkpoint",
        checkpointId: "checkpoint:one",
        eventId: null,
        cameraBookmarkId: "bookmark:one",
        note: "Explain the intervention.",
        selectedBodyIds: ["b"],
        overlayPreset: "analyze",
        comparisonId: null,
        durationMs: 1_000,
        transition: "ease"
      }]
    })).toMatchObject({ ok: true });
  });

  it("resolves follow targets without mutating world coordinates", () => {
    const bodies = [
      { id: "a", mass: 3, radius: 1, color: "#fff", position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } },
      { id: "b", mass: 1, radius: 1, color: "#fff", position: { x: 8, y: 4 }, velocity: { x: 0, y: 0 } }
    ];
    const source = structuredClone(bodies);
    expect(resolveCameraTarget(bodies, "body", "b")).toEqual({ x: 8, y: 4 });
    expect(resolveCameraTarget(bodies, "center-of-mass", null)).toEqual({ x: 2, y: 1 });
    expect(resolveCameraTarget(bodies, "barycenter", null, ["b"])).toEqual({ x: 8, y: 4 });
    expect(bodies).toEqual(source);
  });
});
