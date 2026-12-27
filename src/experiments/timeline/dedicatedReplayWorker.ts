/// <reference lib="webworker" />

import {
  ReplayWorkerRuntime,
  type ReplayWorkerRequest,
  type ReplayWorkerResponse
} from "./replayWorkerProtocol";

const runtime = new ReplayWorkerRuntime();
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<ReplayWorkerRequest>) => {
  runtime.handle(event.data, (response: ReplayWorkerResponse) => scope.postMessage(response));
};

export {};
