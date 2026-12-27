import React from "react";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { PresetPanel } from "./PresetPanel";
import { supportedPresetCatalog } from "../physics/presets";

describe("PresetPanel", () => {
  it("renders only supported orbital experiment buttons", () => {
    render(<PresetPanel />);

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(supportedPresetCatalog.length);

    for (const [index, preset] of supportedPresetCatalog.entries()) {
      expect(buttons[index]).toHaveTextContent(preset.title);
    }
  });

  it("does not expose experimental quantum or fluid presets as buttons", () => {
    render(<PresetPanel />);

    expect(screen.queryByRole("button", { name: /bell state/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /ghz/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /fluid flow/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /fluid turbulence/i })).not.toBeInTheDocument();
  });
});
