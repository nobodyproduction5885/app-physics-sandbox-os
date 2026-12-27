/// <reference lib="webworker" />

import { MissionWorkerRuntime, type MissionWorkerResponse } from "./missionWorkerProtocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const runtime = new MissionWorkerRuntime();

scope.onmessage = (event: MessageEvent<unknown>) => {
  void runtime.handle(event.data, (response: MissionWorkerResponse) => scope.postMessage(response));
};

export {};
