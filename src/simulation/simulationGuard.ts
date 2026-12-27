import type { Body, UniverseParams } from "../physics/types";

export interface SimulationDiagnostics {
  totalKineticEnergy: number;
  totalPotentialEnergy: number;
  totalAngularMomentum: number;
}

export type SimulationFailureCode =
  | "invalid-parameter"
  | "invalid-body"
  | "invalid-diagnostic"
  | "engine-error";

export interface SimulationFailure {
  code: SimulationFailureCode;
  message: string;
  bodyId?: string;
  field?: string;
}

export function validateNBodyInputs(
  bodies: readonly Body[],
  params: UniverseParams
): SimulationFailure | null {
  const parameterFailure = validateParams(params);
  if (parameterFailure) return parameterFailure;

  for (const body of bodies) {
    if (!body.id) {
      return failure("invalid-body", "A body has no identifier.", undefined, "id");
    }
    if (!isFinitePositive(body.mass)) {
      return failure(
        "invalid-body",
        `Body '${body.id}' has an invalid mass. Mass must be finite and greater than zero.`,
        body.id,
        "mass"
      );
    }
    if (!isFinitePositive(body.radius)) {
      return failure(
        "invalid-body",
        `Body '${body.id}' has an invalid radius. Radius must be finite and greater than zero.`,
        body.id,
        "radius"
      );
    }

    const vectorFields: Array<[string, number]> = [
      ["position.x", body.position.x],
      ["position.y", body.position.y],
      ["velocity.x", body.velocity.x],
      ["velocity.y", body.velocity.y]
    ];
    for (const [field, value] of vectorFields) {
      if (!Number.isFinite(value)) {
        return failure(
          "invalid-body",
          `Body '${body.id}' has a non-finite ${field} value.`,
          body.id,
          field
        );
      }
    }

    if (
      body.dragCoefficient !== undefined &&
      (!Number.isFinite(body.dragCoefficient) || body.dragCoefficient < 0)
    ) {
      return failure(
        "invalid-body",
        `Body '${body.id}' has an invalid drag coefficient.`,
        body.id,
        "dragCoefficient"
      );
    }
    if (
      body.restitution !== undefined &&
      (!Number.isFinite(body.restitution) ||
        body.restitution < 0 ||
        body.restitution > 1)
    ) {
      return failure(
        "invalid-body",
        `Body '${body.id}' has an invalid restitution value.`,
        body.id,
        "restitution"
      );
    }
    if (
      body.thrust !== undefined &&
      (!Number.isFinite(body.thrust.x) || !Number.isFinite(body.thrust.y))
    ) {
      return failure(
        "invalid-body",
        `Body '${body.id}' has a non-finite continuous thrust vector.`,
        body.id,
        "thrust"
      );
    }
  }

  return null;
}

export function validateNBodyResult(
  bodies: readonly Body[],
  diagnostics: SimulationDiagnostics,
  params: UniverseParams
): SimulationFailure | null {
  const bodyFailure = validateNBodyInputs(bodies, params);
  if (bodyFailure) return bodyFailure;

  for (const [field, value] of Object.entries(diagnostics)) {
    if (!Number.isFinite(value)) {
      return failure(
        "invalid-diagnostic",
        `Simulation produced a non-finite ${field} diagnostic.`,
        undefined,
        field
      );
    }
  }

  return null;
}

export function engineFailure(error: unknown): SimulationFailure {
  const detail = error instanceof Error ? error.message : String(error);
  return failure(
    "engine-error",
    `The simulation engine stopped unexpectedly: ${detail}`
  );
}

function validateParams(params: UniverseParams): SimulationFailure | null {
  const finiteFields: Array<[keyof UniverseParams, number | undefined]> = [
    ["G", params.G],
    ["gravityExponent", params.gravityExponent],
    ["dt", params.dt],
    ["softening", params.softening],
    ["airDensity", params.airDensity],
    ["restitution", params.restitution],
    ["substeps", params.substeps]
  ];

  for (const [field, value] of finiteFields) {
    if (value !== undefined && !Number.isFinite(value)) {
      return failure(
        "invalid-parameter",
        `Physics parameter '${field}' must be finite.`,
        undefined,
        field
      );
    }
  }

  if (params.dt <= 0) {
    return failure(
      "invalid-parameter",
      "Physics parameter 'dt' must be greater than zero.",
      undefined,
      "dt"
    );
  }
  if (params.gravityExponent <= 0) {
    return failure(
      "invalid-parameter",
      "Gravity exponent must be greater than zero.",
      undefined,
      "gravityExponent"
    );
  }
  if (params.softening < 0) {
    return failure(
      "invalid-parameter",
      "Softening must be non-negative.",
      undefined,
      "softening"
    );
  }
  if (params.airDensity !== undefined && params.airDensity < 0) {
    return failure(
      "invalid-parameter",
      "Air density must be non-negative.",
      undefined,
      "airDensity"
    );
  }
  if (
    params.restitution !== undefined &&
    (params.restitution < 0 || params.restitution > 1)
  ) {
    return failure(
      "invalid-parameter",
      "Restitution must be between zero and one.",
      undefined,
      "restitution"
    );
  }
  if (
    params.substeps !== undefined &&
    (!Number.isInteger(params.substeps) || params.substeps < 1 || params.substeps > 16)
  ) {
    return failure(
      "invalid-parameter",
      "Substeps must be an integer between one and sixteen.",
      undefined,
      "substeps"
    );
  }

  return null;
}

function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function failure(
  code: SimulationFailureCode,
  message: string,
  bodyId?: string,
  field?: string
): SimulationFailure {
  return {
    code,
    message,
    ...(bodyId === undefined ? {} : { bodyId }),
    ...(field === undefined ? {} : { field })
  };
}
