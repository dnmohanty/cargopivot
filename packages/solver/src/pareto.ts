import { sha256Hex } from "./hash.js";
import type {
  CarrierLane,
  DependencyImpact,
  DisruptionInput,
  DownstreamDependency,
  RerouteLeg,
  ReroutePlan,
  SlaRule,
  SolverResult
} from "./types.js";

interface RawAllocation {
  lane: CarrierLane;
  units: number;
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer`);
  }
}

function computeLegTariffDeltaCents(
  units: number,
  unitValueCents: number,
  tariffDeltaBps: number
): number {
  const numerator = units * unitValueCents * tariffDeltaBps;
  return Math.round(numerator / 10000);
}

function computeSlaPenaltyCents(
  tierId: string,
  lateDays: number,
  slaRules: SlaRule[]
): number {
  if (lateDays <= 0) {
    return 0;
  }
  const normalizedTier = tierId.trim().toUpperCase();
  const tierRules = slaRules
    .filter((r) => r.tierId.trim().toUpperCase() === normalizedTier)
    .sort((a, b) => a.minLateDays - b.minLateDays);

  if (tierRules.length === 0) {
    return 0;
  }

  const exact = tierRules.find(
    (r) => lateDays >= r.minLateDays && lateDays <= r.maxLateDays
  );
  const chosen = exact ?? tierRules[tierRules.length - 1];
  if (!chosen) {
    return 0;
  }
  return chosen.flatPenaltyCents + chosen.perDayPenaltyCents * lateDays;
}

function evaluateImpacts(
  legs: RerouteLeg[],
  dependencies: DownstreamDependency[],
  slaRules: SlaRule[]
): DependencyImpact[] {
  const sortedDeps = [...dependencies].sort((a, b) => {
    if (a.dueInDays !== b.dueInDays) {
      return a.dueInDays - b.dueInDays;
    }
    return a.issueKey.localeCompare(b.issueKey);
  });

  const sortedLegs = [...legs].sort((a, b) => {
    if (a.arrivalDay !== b.arrivalDay) {
      return a.arrivalDay - b.arrivalDay;
    }
    return a.laneId.localeCompare(b.laneId);
  });

  const remainingByLeg = sortedLegs.map((leg) => ({
    arrivalDay: leg.arrivalDay,
    remaining: leg.units
  }));

  let legCursor = 0;
  const impacts: DependencyImpact[] = [];

  for (const dep of sortedDeps) {
    let needed = dep.unitsRequired;
    let fulfilledDay = 0;

    while (needed > 0 && legCursor < remainingByLeg.length) {
      const slot = remainingByLeg[legCursor];
      if (!slot || slot.remaining <= 0) {
        legCursor += 1;
        continue;
      }
      const take = Math.min(needed, slot.remaining);
      slot.remaining -= take;
      needed -= take;
      if (slot.arrivalDay > fulfilledDay) {
        fulfilledDay = slot.arrivalDay;
      }
      if (slot.remaining === 0) {
        legCursor += 1;
      }
    }

    const lateDays = Math.max(0, fulfilledDay - dep.dueInDays);
    const downtimeCostCents = lateDays * dep.dailyDowntimeCents;
    const slaPenaltyCents = computeSlaPenaltyCents(dep.slaTierId, lateDays, slaRules);

    impacts.push({
      issueKey: dep.issueKey,
      title: dep.title,
      ownerAccountId: dep.ownerAccountId,
      ownerName: dep.ownerName,
      unitsRequired: dep.unitsRequired,
      dueInDays: dep.dueInDays,
      fulfilledDay,
      lateDays,
      downtimeCostCents,
      slaPenaltyCents
    });
  }

  return impacts;
}

function buildPlanTitle(legs: RerouteLeg[]): string {
  if (legs.length === 1) {
    const only = legs[0];
    if (!only) {
      return "Empty Plan";
    }
    if (only.mode === "HOLD") {
      return `Hold & Absorb (${only.units}u, Day +${only.arrivalDay})`;
    }
    return `${only.laneName} (${only.units}u, Day +${only.arrivalDay})`;
  }
  const summary = legs
    .map((leg) => `${leg.units}u ${leg.mode === "AIR" ? "Air" : leg.laneName}`)
    .join(" + ");
  return `Split Shipment: ${summary}`;
}

function evaluateCandidate(
  input: DisruptionInput,
  allocations: RawAllocation[]
): ReroutePlan {
  const mergedMap = new Map<string, RawAllocation>();
  for (const alloc of allocations) {
    if (alloc.units <= 0) {
      continue;
    }
    const existing = mergedMap.get(alloc.lane.id);
    if (existing) {
      existing.units += alloc.units;
    } else {
      mergedMap.set(alloc.lane.id, { lane: alloc.lane, units: alloc.units });
    }
  }

  const orderedAllocations = [...mergedMap.values()].sort((a, b) => {
    if (a.lane.transitDays !== b.lane.transitDays) {
      return a.lane.transitDays - b.lane.transitDays;
    }
    return a.lane.id.localeCompare(b.lane.id);
  });

  const legs: RerouteLeg[] = orderedAllocations.map(({ lane, units }) => {
    const freightCents =
      lane.mode === "HOLD" ? 0 : lane.baseFeeCents + lane.perUnitCents * units;
    const tariffDeltaCents = computeLegTariffDeltaCents(
      units,
      input.unitValueCents,
      lane.tariffDeltaBps
    );
    return {
      laneId: lane.id,
      laneName: lane.name,
      mode: lane.mode,
      units,
      arrivalDay: lane.transitDays,
      freightCents,
      tariffDeltaCents
    };
  });

  const impacts = evaluateImpacts(legs, input.dependencies, input.slaRules);
  const extraFreightCents = legs.reduce((sum, leg) => sum + leg.freightCents, 0);
  const tariffDeltaCents = legs.reduce((sum, leg) => sum + leg.tariffDeltaCents, 0);
  const cashOutlayCents = extraFreightCents + tariffDeltaCents;
  const slaPenaltyCents = impacts.reduce((sum, item) => sum + item.slaPenaltyCents, 0);
  const downtimeCostCents = impacts.reduce((sum, item) => sum + item.downtimeCostCents, 0);
  const totalExposureCents = cashOutlayCents + slaPenaltyCents + downtimeCostCents;
  const maxLateDays = impacts.reduce((max, item) => Math.max(max, item.lateDays), 0);
  const maxArrivalDay = legs.reduce((max, leg) => Math.max(max, leg.arrivalDay), 0);

  const id = legs.map((leg) => `${leg.laneId}:${leg.units}`).join("__");
  const hashPayload = JSON.stringify({
    issueKey: input.issueKey,
    containerId: input.containerId,
    legs: legs.map((l) => ({
      laneId: l.laneId,
      units: l.units,
      arrivalDay: l.arrivalDay,
      freightCents: l.freightCents,
      tariffDeltaCents: l.tariffDeltaCents
    })),
    totalExposureCents,
    maxLateDays
  });

  return {
    id,
    title: buildPlanTitle(legs),
    strategyTag: "PARETO_ALTERNATIVE",
    legs,
    impacts,
    extraFreightCents,
    tariffDeltaCents,
    cashOutlayCents,
    slaPenaltyCents,
    downtimeCostCents,
    totalExposureCents,
    netSavingsVsHoldCents: 0,
    maxLateDays,
    maxArrivalDay,
    decisionHash: sha256Hex(hashPayload)
  };
}

function dominates(a: ReroutePlan, b: ReroutePlan): boolean {
  const noWorse =
    a.totalExposureCents <= b.totalExposureCents &&
    a.cashOutlayCents <= b.cashOutlayCents &&
    a.maxLateDays <= b.maxLateDays;
  const strictlyBetter =
    a.totalExposureCents < b.totalExposureCents ||
    a.cashOutlayCents < b.cashOutlayCents ||
    a.maxLateDays < b.maxLateDays;
  return noWorse && strictlyBetter;
}

function comparePlans(a: ReroutePlan, b: ReroutePlan): number {
  if (a.totalExposureCents !== b.totalExposureCents) {
    return a.totalExposureCents - b.totalExposureCents;
  }
  if (a.maxLateDays !== b.maxLateDays) {
    return a.maxLateDays - b.maxLateDays;
  }
  if (a.cashOutlayCents !== b.cashOutlayCents) {
    return a.cashOutlayCents - b.cashOutlayCents;
  }
  return a.id.localeCompare(b.id);
}

function generateSplitSizes(input: DisruptionInput): number[] {
  const sortedDeps = [...input.dependencies].sort((a, b) => a.dueInDays - b.dueInDays);
  const sizes = new Set<number>();
  let cumulative = 0;

  for (const dep of sortedDeps) {
    if (dep.unitsRequired > 0 && dep.unitsRequired < input.totalUnits) {
      sizes.add(dep.unitsRequired);
    }
    cumulative += dep.unitsRequired;
    if (cumulative > 0 && cumulative < input.totalUnits) {
      sizes.add(cumulative);
    }
  }

  for (const lane of input.lanes) {
    if (lane.capacityUnits > 0 && lane.capacityUnits < input.totalUnits) {
      sizes.add(lane.capacityUnits);
    }
  }

  return [...sizes].sort((a, b) => a - b);
}

function isHoldPlan(plan: ReroutePlan): boolean {
  return plan.legs.length === 1 && plan.legs[0]?.mode === "HOLD";
}

function selectTopOptions(
  paretoFrontier: ReroutePlan[],
  baselineHoldPlan: ReroutePlan
): ReroutePlan[] {
  const chosen: ReroutePlan[] = [];
  const usedIds = new Set<string>();

  const bestExposure = paretoFrontier[0];
  if (bestExposure) {
    chosen.push({
      ...bestExposure,
      strategyTag: isHoldPlan(bestExposure) ? "BASELINE_HOLD" : "LOWEST_EXPOSURE"
    });
    usedIds.add(bestExposure.id);
  }

  const zeroDelayAlt = paretoFrontier.find(
    (p) => !usedIds.has(p.id) && p.maxLateDays === 0 && !isHoldPlan(p)
  );
  const lowCashAlt = paretoFrontier
    .filter((p) => !usedIds.has(p.id) && !isHoldPlan(p))
    .sort((a, b) => {
      if (a.totalExposureCents !== b.totalExposureCents) {
        return a.totalExposureCents - b.totalExposureCents;
      }
      return a.cashOutlayCents - b.cashOutlayCents;
    })[0];

  const secondPick =
    bestExposure && bestExposure.maxLateDays > 0 && zeroDelayAlt
      ? { ...zeroDelayAlt, strategyTag: "ZERO_DELAY" as const }
      : lowCashAlt
        ? { ...lowCashAlt, strategyTag: "LOW_CASH" as const }
        : undefined;

  if (secondPick) {
    chosen.push(secondPick);
    usedIds.add(secondPick.id);
  }

  if (!usedIds.has(baselineHoldPlan.id)) {
    chosen.push({
      ...baselineHoldPlan,
      strategyTag: "BASELINE_HOLD"
    });
    usedIds.add(baselineHoldPlan.id);
  }

  for (const candidate of paretoFrontier) {
    if (chosen.length >= 3) {
      break;
    }
    if (!usedIds.has(candidate.id)) {
      chosen.push({
        ...candidate,
        strategyTag: "PARETO_ALTERNATIVE"
      });
      usedIds.add(candidate.id);
    }
  }

  const labels: Array<"A" | "B" | "C"> = ["A", "B", "C"];
  return chosen.slice(0, 3).map((plan, index) => ({
    ...plan,
    optionLabel: labels[index]
  }));
}

export function solveReroutePlans(input: DisruptionInput): SolverResult {
  assertPositiveInt(input.totalUnits, "totalUnits");
  if (!Number.isSafeInteger(input.delayDays) || input.delayDays < 0) {
    throw new Error("delayDays must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(input.unitValueCents) || input.unitValueCents < 0) {
    throw new Error("unitValueCents must be a non-negative safe integer");
  }
  if (input.lanes.length === 0) {
    throw new Error("At least one carrier lane is required");
  }

  const hasHoldLane = input.lanes.some((l) => l.mode === "HOLD");
  const lanes: CarrierLane[] = hasHoldLane
    ? [...input.lanes]
    : [
        ...input.lanes,
        {
          id: "hold-baseline",
          name: `Hold at ${input.blockedPort}`,
          mode: "HOLD",
          transitDays: input.delayDays,
          baseFeeCents: 0,
          perUnitCents: 0,
          tariffDeltaBps: 0,
          capacityUnits: input.totalUnits
        }
      ];

  const candidatesById = new Map<string, ReroutePlan>();

  for (const lane of lanes) {
    if (lane.capacityUnits >= input.totalUnits) {
      const plan = evaluateCandidate(input, [{ lane, units: input.totalUnits }]);
      candidatesById.set(plan.id, plan);
    }
  }

  const splitSizes = generateSplitSizes(input);
  for (const fastLane of lanes) {
    for (const slowLane of lanes) {
      if (fastLane.id === slowLane.id) {
        continue;
      }
      if (fastLane.transitDays >= slowLane.transitDays) {
        continue;
      }
      for (const fastUnits of splitSizes) {
        const slowUnits = input.totalUnits - fastUnits;
        if (
          fastUnits > 0 &&
          slowUnits > 0 &&
          fastUnits <= fastLane.capacityUnits &&
          slowUnits <= slowLane.capacityUnits
        ) {
          const plan = evaluateCandidate(input, [
            { lane: fastLane, units: fastUnits },
            { lane: slowLane, units: slowUnits }
          ]);
          candidatesById.set(plan.id, plan);
        }
      }
    }
  }

  const allCandidates = [...candidatesById.values()];
  if (allCandidates.length === 0) {
    throw new Error("No feasible reroute plan fits available lane capacities");
  }

  const holdCandidates = allCandidates.filter(isHoldPlan).sort(comparePlans);
  const rawBaselineHold =
    holdCandidates[0] ??
    evaluateCandidate(input, [
      {
        lane: {
          id: "hold-synthetic",
          name: `Hold at ${input.blockedPort}`,
          mode: "HOLD",
          transitDays: input.delayDays,
          baseFeeCents: 0,
          perUnitCents: 0,
          tariffDeltaBps: 0,
          capacityUnits: input.totalUnits
        },
        units: input.totalUnits
      }
    ]);

  const withSavings = allCandidates.map((plan) => ({
    ...plan,
    netSavingsVsHoldCents: rawBaselineHold.totalExposureCents - plan.totalExposureCents
  }));

  const baselineHoldPlan: ReroutePlan = {
    ...rawBaselineHold,
    strategyTag: "BASELINE_HOLD",
    netSavingsVsHoldCents: 0
  };

  const paretoFrontier = withSavings
    .filter((candidate) => !withSavings.some((other) => other.id !== candidate.id && dominates(other, candidate)))
    .sort(comparePlans);

  const recommended = paretoFrontier[0];
  if (!recommended) {
    throw new Error("Pareto frontier cannot be empty");
  }

  const topOptions = selectTopOptions(paretoFrontier, baselineHoldPlan);

  return {
    issueKey: input.issueKey,
    containerId: input.containerId,
    evaluatedCandidates: allCandidates.length,
    prunedDominated: allCandidates.length - paretoFrontier.length,
    baselineHoldPlan,
    recommendedPlanId: recommended.id,
    paretoFrontier,
    topOptions,
    citations: input.citations
  };
}
