import { describe, expect, it } from "vitest";
import { getSolverHealth } from "../src/index.js";

describe("solver bootstrap", () => {
  it("returns engine metadata", () => {
    expect(getSolverHealth()).toEqual({
      engine: "cargopivot-pareto-solver",
      version: "1.0.0"
    });
  });
});
