import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AppErrorBoundary } from "./AppErrorBoundary";

const ThrowingChild = () => {
  throw new Error("render exploded");
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AppErrorBoundary", () => {
  it("renders children while no error occurs", () => {
    render(
      <AppErrorBoundary>
        <span>safe child</span>
      </AppErrorBoundary>
    );

    expect(screen.getByText("safe child")).toBeInTheDocument();
  });

  it("replaces a crashed tree with a reload recovery message", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    render(
      <AppErrorBoundary>
        <ThrowingChild />
      </AppErrorBoundary>
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      /encountered a rendering error/i
    );
    expect(screen.getByRole("alert")).toHaveTextContent("render exploded");
    expect(
      screen.getByRole("button", { name: /reload application/i })
    ).toBeInTheDocument();
  });
});
