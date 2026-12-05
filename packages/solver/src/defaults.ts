import type { CarrierLane, DisruptionInput, PolicyCitation, SlaRule } from "./types.js";

export function getDefaultCarrierLanes(delayDays = 9): CarrierLane[] {
  return [
    {
      id: "hold-rotterdam",
      name: "Hold at Rotterdam Customs",
      mode: "HOLD",
      transitDays: delayDays,
      baseFeeCents: 0,
      perUnitCents: 0,
      tariffDeltaBps: 0,
      capacityUnits: 1000
    },
    {
      id: "antwerp-rail",
      name: "Divert via Antwerp + Freight Rail",
      mode: "SEA_ALT_PORT_RAIL",
      transitDays: 6,
      baseFeeCents: 115000,
      perUnitCents: 1500,
      tariffDeltaBps: 0,
      capacityUnits: 200
    },
    {
      id: "air-express",
      name: "Emergency Air Freight (AMS/FRA)",
      mode: "AIR",
      transitDays: 3,
      baseFeeCents: 180000,
      perUnitCents: 22000,
      tariffDeltaBps: 0,
      capacityUnits: 120
    }
  ];
}

export function getDefaultSlaRules(): SlaRule[] {
  return [
    {
      tierId: "OEM-CRITICAL",
      minLateDays: 1,
      maxLateDays: 2,
      flatPenaltyCents: 300000,
      perDayPenaltyCents: 0
    },
    {
      tierId: "OEM-CRITICAL",
      minLateDays: 3,
      maxLateDays: 5,
      flatPenaltyCents: 1000000,
      perDayPenaltyCents: 0
    },
    {
      tierId: "OEM-CRITICAL",
      minLateDays: 6,
      maxLateDays: 999,
      flatPenaltyCents: 1800000,
      perDayPenaltyCents: 0
    },
    {
      tierId: "OEM-STANDARD",
      minLateDays: 1,
      maxLateDays: 2,
      flatPenaltyCents: 300000,
      perDayPenaltyCents: 0
    },
    {
      tierId: "OEM-STANDARD",
      minLateDays: 3,
      maxLateDays: 999,
      flatPenaltyCents: 750000,
      perDayPenaltyCents: 0
    }
  ];
}

export function getDefaultCitations(): PolicyCitation[] {
  return [
    {
      sourceType: "KVS_FALLBACK",
      pageId: "kvs-carrier-rate-card",
      title: "EU-Asia Carrier Rate Card"
    },
    {
      sourceType: "KVS_FALLBACK",
      pageId: "kvs-sla-schedule",
      title: "Customer SLA Penalty Schedule"
    },
    {
      sourceType: "KVS_FALLBACK",
      pageId: "kvs-tariff-rules",
      title: "Rotterdam/Antwerp Customs & Tariff Rules"
    }
  ];
}

export function getRotterdamSampleScenario(): DisruptionInput {
  return {
    issueKey: "CP-101",
    containerId: "MSKU-4920",
    originPort: "Shanghai (CNSHA)",
    blockedPort: "Rotterdam (NLRTM)",
    totalUnits: 120,
    delayDays: 9,
    unitValueCents: 25000,
    dependencies: [
      {
        issueKey: "CP-102",
        title: "Factory Line 2 Brake Assembly",
        ownerAccountId: "owner-line2",
        ownerName: "Elena Rostova",
        unitsRequired: 30,
        dueInDays: 4,
        dailyDowntimeCents: 400000,
        slaTierId: "OEM-CRITICAL"
      },
      {
        issueKey: "CP-103",
        title: "OEM Batch Delivery",
        ownerAccountId: "owner-oem",
        ownerName: "Marcus Vance",
        unitsRequired: 90,
        dueInDays: 7,
        dailyDowntimeCents: 150000,
        slaTierId: "OEM-STANDARD"
      }
    ],
    lanes: getDefaultCarrierLanes(9),
    slaRules: getDefaultSlaRules(),
    citations: getDefaultCitations()
  };
}
