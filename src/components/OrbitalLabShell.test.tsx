import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  OrbitalInspectorPanel,
  OrbitalToolToolbar,
  VisualPresetControls
} from "./OrbitalLabShell";
import { createOverlayManagerState } from "../rendering/overlays/overlayManager";

describe("OrbitalLabShell primitives", () => {
  it("exposes a pressed accessible tool selection and tool callbacks", () => {
    const changed: string[] = [];
    render(<OrbitalToolToolbar activeTool="select" onToolChange={(tool) => changed.push(tool)} />);

    expect(screen.getByRole("button", { name: /select/i })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /impulse/i }));
    expect(changed).toEqual(["impulse"]);
  });

  it("supports preset selection and an independent overlay checkbox", () => {
    const changes: string[] = [];
    render(
      <VisualPresetControls
        state={createOverlayManagerState("play")}
        onChange={(state) => changes.push(state.preset)}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Study" }));
    fireEvent.click(screen.getByLabelText("Grid"));
    expect(changes).toEqual(["study", "custom"]);
  });

  it("renders label-value metrics in a named inspector region", () => {
    render(
      <OrbitalInspectorPanel
        metrics={[{ label: "Escape velocity", value: "12.4 LU/TU", detail: "Analytic estimate" }]}
      />
    );

    expect(screen.getByRole("complementary", { name: "Inspector" })).toHaveTextContent("Escape velocity");
    expect(screen.getByText("12.4 LU/TU")).toBeVisible();
  });
});
