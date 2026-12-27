import { installSimulationWorker, type SimulationWorkerScope } from "./entry";

// This module is the dedicated-worker entrypoint. Vite callers can construct
// it with `new Worker(new URL("./dedicatedWorker.ts", import.meta.url), { type: "module" })`.
installSimulationWorker(globalThis as unknown as SimulationWorkerScope);
