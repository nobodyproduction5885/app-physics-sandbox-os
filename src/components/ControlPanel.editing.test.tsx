import React from "react";
import { fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { useUniverseStore } from "../state/universeStore";
import { ControlPanel } from "./ControlPanel";

const editableBody = {
  id: "editable-body",
  position: { x: 4, y: -2 },
  velocity: { x: 1.5, y: 0 },
  mass: 2,
  radius: 3,
  color: "#ffffff"
};

beforeEach(() => {
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    simulationType: "nbody",
    playing: false,
    bodies: [editableBody],
    selectedBodyId: editableBody.id,
    editPast: [],
    editFuture: []
  });
});

describe("ControlPanel body number fields", () => {
  it("buffers replacement text and commits a negative decimal on blur", () => {
    const { getByLabelText } = render(<ControlPanel />);
    const positionX = getByLabelText("Position X") as HTMLInputElement;

    fireEvent.focus(positionX);
    fireEvent.change(positionX, { target: { value: "" } });
    expect(positionX).toHaveValue(null);
    expect(useUniverseStore.getState().bodies?.[0].position.x).toBe(4);

    fireEvent.change(positionX, { target: { value: "-12.5" } });
    expect(positionX).toHaveValue(-12.5);
    expect(useUniverseStore.getState().bodies?.[0].position.x).toBe(4);

    fireEvent.blur(positionX);

    expect(useUniverseStore.getState().bodies?.[0].position.x).toBe(-12.5);
    expect(useUniverseStore.getState().editPast).toHaveLength(1);
  });

  it("rejects an invalid positive-only value without creating edit history", () => {
    const { getByLabelText } = render(<ControlPanel />);
    const mass = getByLabelText("Mass") as HTMLInputElement;

    fireEvent.focus(mass);
    fireEvent.change(mass, { target: { value: "0" } });
    expect(mass).toHaveAttribute("aria-invalid", "true");
    fireEvent.blur(mass);

    expect(useUniverseStore.getState().bodies?.[0].mass).toBe(2);
    expect(useUniverseStore.getState().editPast).toHaveLength(0);
    expect(mass).toHaveValue(2);
  });

  it("does not commit an unchanged value", () => {
    const { getByLabelText } = render(<ControlPanel />);
    const radius = getByLabelText("Radius") as HTMLInputElement;

    fireEvent.focus(radius);
    fireEvent.blur(radius);

    expect(useUniverseStore.getState().bodies?.[0].radius).toBe(3);
    expect(useUniverseStore.getState().editPast).toHaveLength(0);
  });
});
