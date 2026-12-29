import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetMissionControlOsStore } from "../state/missionControlOsStore";
import { ProductDiagnosticsSection } from "./ProductDiagnosticsSection";

describe("local recovery and diagnostics", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMissionControlOsStore();
  });
  afterEach(cleanup);

  it("keeps invalid backups out of staging and commit", () => {
    render(<ProductDiagnosticsSection />);
    const field = screen.getByRole("textbox", { name: "Backup JSON" });
    const inspect = screen.getByRole("button", { name: "Inspect and validate backup" });
    fireEvent.change(field, { target: { value: JSON.stringify({ repositories: [] }) } });
    expect(inspect).toBeEnabled();
    fireEvent.click(inspect);
    expect(screen.getByRole("status")).toHaveTextContent(/Product backup .*invalid/);
    expect(screen.queryByRole("button", { name: "Stage exact product restore" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Commit staged product restore" })).toBeNull();
  });

  it("does not offer a destructive reset on category selection alone", () => {
    render(<ProductDiagnosticsSection />);
    const category = screen.getByRole("combobox", { name: "Reset category" });
    fireEvent.change(category, { target: { value: "user-data" } });
    expect(category).toHaveValue("user-data");
    expect(screen.getByRole("button", { name: "Prepare exact reset inventory" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Execute Delete/ })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("No backup, restore, reset, or support export");
  });

  it("omits pasted backup text from the local support preview", async () => {
    render(<ProductDiagnosticsSection />);
    const marker = "fictional-user-content-923";
    fireEvent.change(screen.getByRole("textbox", { name: "Backup JSON" }), { target: { value: marker } });
    fireEvent.click(screen.getByRole("button", { name: "Preview privacy-safe support bundle" }));
    const preview = await screen.findByLabelText("Support bundle local preview");
    expect(preview).toHaveTextContent("bundleHash");
    expect(preview).not.toHaveTextContent(marker);
  });
});

