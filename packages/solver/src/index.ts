export interface HealthPayload {
  engine: string;
  version: string;
}

export function getSolverHealth(): HealthPayload {
  return {
    engine: "cargopivot-pareto-solver",
    version: "1.0.0"
  };
}

export * from "./types.js";
export * from "./hash.js";
export * from "./defaults.js";
export * from "./parser.js";
export * from "./pareto.js";
export * from "./formatters.js";
