import {
  createWorkerMessageHandler,
  SimulationWorkerRuntime,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol";

export interface SimulationWorkerScope {
  postMessage(message: WorkerResponse): void;
  addEventListener(
    type: "message",
    listener: (event: Pick<MessageEvent<WorkerRequest>, "data">) => void,
  ): void;
}

/**
 * Installs the protocol on a dedicated worker global scope. Kept explicit so
 * importing this module in a test or main bundle has no side effect.
 */
export function installSimulationWorker(scope: SimulationWorkerScope): SimulationWorkerRuntime {
  const runtime = new SimulationWorkerRuntime();
  scope.addEventListener("message", createWorkerMessageHandler(scope.postMessage.bind(scope), runtime));
  return runtime;
}
