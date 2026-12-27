import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { createMissionArtifactRepository } from "../missions/persistence";
import {
  resetMissionControlOsStore,
  useMissionControlOsStore,
} from "../state/missionControlOsStore";
import { MissionControlOsPage } from "./MissionControlOsPage";

describe("MissionControlOsPage LabScript numerical journey", () => {
  beforeEach(() => {
    resetMissionControlOsStore();
    useMissionControlOsStore.setState({
      guidedEvidenceRepository: createMissionArtifactRepository({ preferIndexedDb: false }),
    });
  });

  it("mounts transaction, separate numerical execution, exact hashes, disclosure, parity availability, and repository reopen", async () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "LabScript" }));

    const numericalButton = screen.getByRole("button", { name: "Execute validated mission input numerically" });
    expect(numericalButton).toBeDisabled();
    expect(screen.getByText("Manual / scripted preparation").nextElementSibling).toHaveTextContent("not execution parity");

    fireEvent.click(screen.getByRole("button", { name: "Commit qualified mission transaction" }));
    await waitFor(() => expect(numericalButton).toBeEnabled());
    fireEvent.click(numericalButton);

    await waitFor(() => {
      expect(screen.getByText("Numerical result hash").nextElementSibling).toHaveTextContent(/^fnv1a32:/);
    });
    expect(screen.getByText("Scientific replay hash").nextElementSibling).toHaveTextContent(/^fnv1a32:/);
    expect(screen.getByText("Manual execution parity").nextElementSibling).toHaveTextContent("unavailable");
    expect(screen.getByText(/No retained manual mission execution is available/i)).toBeInTheDocument();
    expect(screen.getByText(/Only the authority's strictly validated MissionExecutionInput was numerically executed.*prepared-not-executed/i)).toBeInTheDocument();
    expect(screen.getByText("Numerical active requests").nextElementSibling).toHaveTextContent("0");
    expect(screen.getByText("Artifact persistence").nextElementSibling).toHaveTextContent("persisted · volatile memory");

    const exactResultHash = useMissionControlOsStore.getState().scriptNumericalExecution?.resultHash;
    act(() => useMissionControlOsStore.setState({ scriptNumericalExecution: null }));
    expect(screen.getByText("Numerical result hash").nextElementSibling).toHaveTextContent("Unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Reopen persisted numerical result" }));
    await waitFor(() => {
      expect(screen.getByText("Numerical result hash").nextElementSibling).toHaveTextContent(exactResultHash!);
    });
    expect(screen.getByText(/Reopened exact numerical execution result/i)).toBeInTheDocument();
  }, 20_000);
});
