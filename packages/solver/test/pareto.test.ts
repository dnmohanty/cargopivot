import { describe, expect, it } from "vitest";
import {
  formatOptionComparisonMarkdown,
  formatUsdCents,
  getRotterdamSampleScenario,
  parseApprovalChoice,
  sha256Hex,
  solveReroutePlans,
  type DisruptionInput
} from "../src/index.js";

describe("sha256Hex", () => {
  it("matches FIPS 180-4 vector for empty string", () => {
    expect(sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
  });

  it("matches FIPS 180-4 vector for abc", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("matches FIPS 180-4 vector for multi-block input", () => {
    expect(
      sha256Hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq")
    ).toBe("248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1");
  });
});

describe("solveReroutePlans - Rotterdam baseline scenario", () => {
  it("computes exact Hold & Absorb baseline exposure of $36,000", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    expect(result.baselineHoldPlan.cashOutlayCents).toBe(0);
    expect(result.baselineHoldPlan.downtimeCostCents).toBe(2300000);
    expect(result.baselineHoldPlan.slaPenaltyCents).toBe(1300000);
    expect(result.baselineHoldPlan.totalExposureCents).toBe(3600000);
    expect(result.baselineHoldPlan.maxLateDays).toBe(5);
  });

  it("recommends Split Air (30u) + Antwerp Rail (90u) with $25,100 net savings", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    const optionA = result.topOptions[0];
    expect(optionA).toBeDefined();
    expect(optionA?.optionLabel).toBe("A");
    expect(optionA?.id).toBe(result.recommendedPlanId);
    expect(optionA?.legs).toHaveLength(2);
    expect(optionA?.extraFreightCents).toBe(1090000);
    expect(optionA?.slaPenaltyCents).toBe(0);
    expect(optionA?.downtimeCostCents).toBe(0);
    expect(optionA?.totalExposureCents).toBe(1090000);
    expect(optionA?.netSavingsVsHoldCents).toBe(2510000);
    expect(optionA?.maxLateDays).toBe(0);
  });

  it("places Full Antwerp + Rail as Option B with $13,950 total exposure", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    const optionB = result.topOptions[1];
    expect(optionB).toBeDefined();
    expect(optionB?.optionLabel).toBe("B");
    expect(optionB?.cashOutlayCents).toBe(295000);
    expect(optionB?.slaPenaltyCents).toBe(300000);
    expect(optionB?.downtimeCostCents).toBe(800000);
    expect(optionB?.totalExposureCents).toBe(1395000);
    expect(optionB?.netSavingsVsHoldCents).toBe(2205000);
    expect(optionB?.maxLateDays).toBe(2);
  });

  it("places Hold & Absorb as Option C baseline", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    const optionC = result.topOptions[2];
    expect(optionC).toBeDefined();
    expect(optionC?.optionLabel).toBe("C");
    expect(optionC?.strategyTag).toBe("BASELINE_HOLD");
    expect(optionC?.totalExposureCents).toBe(3600000);
    expect(optionC?.netSavingsVsHoldCents).toBe(0);
  });

  it("prunes dominated Full Air Express plan from Pareto frontier", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    expect(result.prunedDominated).toBeGreaterThan(0);
    const fullAir = result.paretoFrontier.find(
      (p) => p.legs.length === 1 && p.legs[0]?.mode === "AIR"
    );
    expect(fullAir).toBeUndefined();
  });

  it("flips recommendation to Antwerp + Rail when Air Freight rate doubles", () => {
    const scenario = getRotterdamSampleScenario();
    const mutated: DisruptionInput = {
      ...scenario,
      lanes: scenario.lanes.map((lane) =>
        lane.mode === "AIR" ? { ...lane, perUnitCents: 44000 } : lane
      )
    };
    const result = solveReroutePlans(mutated);
    expect(result.topOptions[0]?.legs).toHaveLength(1);
    expect(result.topOptions[0]?.legs[0]?.laneId).toBe("antwerp-rail");
    expect(result.topOptions[0]?.totalExposureCents).toBe(1395000);
    expect(result.topOptions[1]?.maxLateDays).toBe(0);
    expect(result.topOptions[1]?.totalExposureCents).toBe(1750000);
    expect(result.topOptions[1]?.strategyTag).toBe("ZERO_DELAY");
  });
});

describe("solveReroutePlans - mathematical invariants", () => {
  it("conserves exact total units across legs for every Pareto plan", () => {
    const scenario = getRotterdamSampleScenario();
    const result = solveReroutePlans(scenario);
    for (const plan of result.paretoFrontier) {
      const unitSum = plan.legs.reduce((sum, leg) => sum + leg.units, 0);
      expect(unitSum).toBe(scenario.totalUnits);
    }
  });

  it("conserves exact integer cents with zero floating-point drift", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    for (const plan of result.paretoFrontier) {
      expect(Number.isSafeInteger(plan.extraFreightCents)).toBe(true);
      expect(Number.isSafeInteger(plan.tariffDeltaCents)).toBe(true);
      expect(Number.isSafeInteger(plan.cashOutlayCents)).toBe(true);
      expect(Number.isSafeInteger(plan.slaPenaltyCents)).toBe(true);
      expect(Number.isSafeInteger(plan.downtimeCostCents)).toBe(true);
      expect(Number.isSafeInteger(plan.totalExposureCents)).toBe(true);
      expect(plan.cashOutlayCents).toBe(
        plan.extraFreightCents + plan.tariffDeltaCents
      );
      expect(plan.totalExposureCents).toBe(
        plan.cashOutlayCents + plan.slaPenaltyCents + plan.downtimeCostCents
      );
      expect(plan.netSavingsVsHoldCents).toBe(
        result.baselineHoldPlan.totalExposureCents - plan.totalExposureCents
      );
    }
  });

  it("never exceeds any lane capacityUnits", () => {
    const scenario = getRotterdamSampleScenario();
    const tightCap: DisruptionInput = {
      ...scenario,
      lanes: scenario.lanes.map((lane) =>
        lane.mode === "AIR" ? { ...lane, capacityUnits: 40 } : lane
      )
    };
    const result = solveReroutePlans(tightCap);
    for (const plan of result.paretoFrontier) {
      for (const leg of plan.legs) {
        const lane = tightCap.lanes.find((l) => l.id === leg.laneId);
        expect(lane).toBeDefined();
        expect(leg.units).toBeLessThanOrEqual(lane?.capacityUnits ?? 0);
      }
    }
  });

  it("enforces strict non-dominance across the entire Pareto frontier", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    for (const a of result.paretoFrontier) {
      for (const b of result.paretoFrontier) {
        if (a.id === b.id) {
          continue;
        }
        const aDominatesB =
          a.totalExposureCents <= b.totalExposureCents &&
          a.cashOutlayCents <= b.cashOutlayCents &&
          a.maxLateDays <= b.maxLateDays &&
          (a.totalExposureCents < b.totalExposureCents ||
            a.cashOutlayCents < b.cashOutlayCents ||
            a.maxLateDays < b.maxLateDays);
        expect(aDominatesB).toBe(false);
      }
    }
  });

  it("is 100% deterministic across repeated runs", () => {
    const first = solveReroutePlans(getRotterdamSampleScenario());
    const second = solveReroutePlans(getRotterdamSampleScenario());
    expect(first).toEqual(second);
  });

  it("applies positive tariff delta basis points accurately", () => {
    const scenario = getRotterdamSampleScenario();
    const withTariff: DisruptionInput = {
      ...scenario,
      lanes: scenario.lanes.map((lane) =>
        lane.id === "antwerp-rail" ? { ...lane, tariffDeltaBps: 250 } : lane
      )
    };
    const result = solveReroutePlans(withTariff);
    const fullRail = result.paretoFrontier.find(
      (p) => p.legs.length === 1 && p.legs[0]?.laneId === "antwerp-rail"
    );
    expect(fullRail).toBeDefined();
    expect(fullRail?.tariffDeltaCents).toBe(75000);
    expect(fullRail?.cashOutlayCents).toBe(370000);
  });

  it("applies negative tariff rebate basis points accurately", () => {
    const scenario = getRotterdamSampleScenario();
    const withRebate: DisruptionInput = {
      ...scenario,
      lanes: scenario.lanes.map((lane) =>
        lane.id === "antwerp-rail" ? { ...lane, tariffDeltaBps: -100 } : lane
      )
    };
    const result = solveReroutePlans(withRebate);
    const fullRail = result.paretoFrontier.find(
      (p) => p.legs.length === 1 && p.legs[0]?.laneId === "antwerp-rail"
    );
    expect(fullRail?.tariffDeltaCents).toBe(-30000);
    expect(fullRail?.cashOutlayCents).toBe(265000);
  });

  it("synthesizes a HOLD baseline automatically if lanes omit HOLD", () => {
    const scenario = getRotterdamSampleScenario();
    const noHold: DisruptionInput = {
      ...scenario,
      lanes: scenario.lanes.filter((l) => l.mode !== "HOLD")
    };
    const result = solveReroutePlans(noHold);
    expect(result.baselineHoldPlan.totalExposureCents).toBe(3600000);
    expect(result.topOptions).toHaveLength(3);
  });

  it("handles zero delay where HOLD already arrives on time", () => {
    const scenario = getRotterdamSampleScenario();
    const noDelay: DisruptionInput = {
      ...scenario,
      delayDays: 2,
      lanes: scenario.lanes.map((l) =>
        l.mode === "HOLD" ? { ...l, transitDays: 2 } : l
      )
    };
    const result = solveReroutePlans(noDelay);
    expect(result.recommendedPlanId).toBe("hold-rotterdam:120");
    expect(result.paretoFrontier).toHaveLength(1);
    expect(result.topOptions[0]?.totalExposureCents).toBe(0);
  });

  it("allocates earliest arriving leg units to earliest due dependency regardless of input order", () => {
    const scenario = getRotterdamSampleScenario();
    const reversedDeps: DisruptionInput = {
      ...scenario,
      dependencies: [...scenario.dependencies].reverse()
    };
    const normal = solveReroutePlans(scenario);
    const reversed = solveReroutePlans(reversedDeps);
    expect(reversed.recommendedPlanId).toBe(normal.recommendedPlanId);
    expect(reversed.topOptions[0]?.totalExposureCents).toBe(
      normal.topOptions[0]?.totalExposureCents
    );
  });

  it("computes per-day SLA penalties when configured on a rule", () => {
    const scenario = getRotterdamSampleScenario();
    const perDaySla: DisruptionInput = {
      ...scenario,
      slaRules: [
        {
          tierId: "OEM-CRITICAL",
          minLateDays: 1,
          maxLateDays: 30,
          flatPenaltyCents: 100000,
          perDayPenaltyCents: 50000
        }
      ],
      dependencies: [scenario.dependencies[0]!]
    };
    const result = solveReroutePlans(perDaySla);
    expect(result.baselineHoldPlan.slaPenaltyCents).toBe(350000);
  });

  it("throws when totalUnits is non-positive", () => {
    const scenario = getRotterdamSampleScenario();
    expect(() =>
      solveReroutePlans({ ...scenario, totalUnits: 0 })
    ).toThrow("totalUnits");
  });

  it("throws when lanes array is empty", () => {
    const scenario = getRotterdamSampleScenario();
    expect(() => solveReroutePlans({ ...scenario, lanes: [] })).toThrow(
      "carrier lane"
    );
  });
});

describe("formatters and approval parsing", () => {
  it("formats whole and fractional USD cents accurately", () => {
    expect(formatUsdCents(0)).toBe("$0");
    expect(formatUsdCents(2510000)).toBe("$25,100");
    expect(formatUsdCents(115050)).toBe("$1,150.50");
    expect(formatUsdCents(-30000)).toBe("-$300");
  });

  it("renders markdown option table with citations and approval prompt", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    const md = formatOptionComparisonMarkdown(result);
    expect(md).toContain("MSKU-4920");
    expect(md).toContain("Option A");
    expect(md).toContain("Option B");
    expect(md).toContain("Option C");
    expect(md).toContain("$25,100");
    expect(md).toContain("Approve Option A");
    expect(md).toContain("EU-Asia Carrier Rate Card");
  });

  it("parses explicit and shorthand approval replies accurately", () => {
    const result = solveReroutePlans(getRotterdamSampleScenario());
    expect(parseApprovalChoice("Approve Option A", result.topOptions)?.optionLabel).toBe("A");
    expect(parseApprovalChoice("please approve option b now", result.topOptions)?.optionLabel).toBe("B");
    expect(parseApprovalChoice("c", result.topOptions)?.optionLabel).toBe("C");
    expect(parseApprovalChoice("tell me more", result.topOptions)).toBeNull();
  });
});
