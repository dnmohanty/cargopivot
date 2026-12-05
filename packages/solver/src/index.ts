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
