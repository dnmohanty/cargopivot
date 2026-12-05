export type TransportMode = "HOLD" | "SEA_ALT_PORT_RAIL" | "AIR" | "TRUCK_REGIONAL";

export interface PolicyCitation {
  sourceType: "CONFLUENCE" | "KVS_FALLBACK";
  pageId: string;
  title: string;
  url?: string;
  version?: number;
}

export interface DownstreamDependency {
  issueKey: string;
  title: string;
  ownerAccountId: string;
  ownerName: string;
  unitsRequired: number;
  dueInDays: number;
  dailyDowntimeCents: number;
  slaTierId: string;
}

export interface SlaRule {
  tierId: string;
  minLateDays: number;
  maxLateDays: number;
  flatPenaltyCents: number;
  perDayPenaltyCents: number;
}

export interface CarrierLane {
  id: string;
  name: string;
  mode: TransportMode;
  transitDays: number;
  baseFeeCents: number;
  perUnitCents: number;
  tariffDeltaBps: number;
  capacityUnits: number;
}

export interface DisruptionInput {
  issueKey: string;
  containerId: string;
  originPort: string;
  blockedPort: string;
  totalUnits: number;
  delayDays: number;
  unitValueCents: number;
  dependencies: DownstreamDependency[];
  lanes: CarrierLane[];
  slaRules: SlaRule[];
  citations: PolicyCitation[];
}

export interface RerouteLeg {
  laneId: string;
  laneName: string;
  mode: TransportMode;
  units: number;
  arrivalDay: number;
  freightCents: number;
  tariffDeltaCents: number;
}

export interface DependencyImpact {
  issueKey: string;
  title: string;
  ownerAccountId: string;
  ownerName: string;
  unitsRequired: number;
  dueInDays: number;
  fulfilledDay: number;
  lateDays: number;
  downtimeCostCents: number;
  slaPenaltyCents: number;
}

export interface ReroutePlan {
  id: string;
  optionLabel?: "A" | "B" | "C";
  title: string;
  strategyTag: "LOWEST_EXPOSURE" | "ZERO_DELAY" | "LOW_CASH" | "BASELINE_HOLD" | "PARETO_ALTERNATIVE";
  legs: RerouteLeg[];
  impacts: DependencyImpact[];
  extraFreightCents: number;
  tariffDeltaCents: number;
  cashOutlayCents: number;
  slaPenaltyCents: number;
  downtimeCostCents: number;
  totalExposureCents: number;
  netSavingsVsHoldCents: number;
  maxLateDays: number;
  maxArrivalDay: number;
  decisionHash: string;
}

export interface SolverResult {
  issueKey: string;
  containerId: string;
  evaluatedCandidates: number;
  prunedDominated: number;
  baselineHoldPlan: ReroutePlan;
  recommendedPlanId: string;
  paretoFrontier: ReroutePlan[];
  topOptions: ReroutePlan[];
  citations: PolicyCitation[];
}

export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
}

export interface ParsedDisruptionFields {
  containerId: string;
  originPort: string;
  blockedPort: string;
  totalUnits: number;
  delayDays: number;
  unitValueCents: number;
}
