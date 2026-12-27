/// <reference lib="webworker" />

import {
  StudyWorkerRuntime,
  type StudyWorkerRequest,
  type StudyWorkerResponse
} from "./studyWorkerProtocol";

const runtime = new StudyWorkerRuntime();
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.onmessage = (event: MessageEvent<StudyWorkerRequest>) => {
  void runtime.handle(event.data, (response: StudyWorkerResponse) => scope.postMessage(response));
};

export {};
