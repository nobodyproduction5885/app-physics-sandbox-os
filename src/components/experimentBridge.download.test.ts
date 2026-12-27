import { afterEach, describe, expect, it, vi } from "vitest";
import { resourceDiagnostics } from "../diagnostics/resourceDiagnostics";
import { downloadPortableText } from "./experimentBridge";

describe("portable text download resource cleanup", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resourceDiagnostics.reset();
  });

  it("releases its measured object URL and export buffer after the click", () => {
    vi.useFakeTimers();
    const createObjectURL = vi.fn(() => "blob:product-support");
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: createObjectURL });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    downloadPortableText("support.json", "{}", "application/json");
    expect(resourceDiagnostics.snapshot()).toMatchObject({ activeObjectUrls: 1, activeExportBuffers: 1 });
    vi.runAllTimers();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:product-support");
    expect(resourceDiagnostics.snapshot()).toMatchObject({ activeObjectUrls: 0, activeExportBuffers: 0 });
  });
});
