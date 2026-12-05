import { describe, expect, it } from "vitest";
import {
  applyTariffOverrides,
  extractTablesFromAdf,
  extractTablesFromMarkdown,
  getRotterdamSampleScenario,
  parseBps,
  parseCarrierLanesFromTables,
  parseDisruptionText,
  parseSlaRulesFromTables,
  parseTariffOverridesFromTables,
  parseUsdToCents,
  solveReroutePlans,
  type AdfNode
} from "../src/index.js";

function cell(text: string, isHeader = false): AdfNode {
  return {
    type: isHeader ? "tableHeader" : "tableCell",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text }]
      }
    ]
  };
}

function row(values: string[], isHeader = false): AdfNode {
  return {
    type: "tableRow",
    content: values.map((v) => cell(v, isHeader))
  };
}

describe("currency and basis-point parsers", () => {
  it("parses formatted USD strings to integer cents", () => {
    expect(parseUsdToCents("$1,150")).toBe(115000);
    expect(parseUsdToCents("$220.50")).toBe(22050);
    expect(parseUsdToCents("0")).toBe(0);
    expect(parseUsdToCents("-$45.25")).toBe(-4525);
    expect(parseUsdToCents("invalid")).toBeNull();
  });

  it("parses percentage and bps strings into integer basis points", () => {
    expect(parseBps("2.5%")).toBe(250);
    expect(parseBps("-1%")).toBe(-100);
    expect(parseBps("175 bps")).toBe(175);
    expect(parseBps("0")).toBe(0);
  });
});

describe("Confluence ADF table extraction and parsing", () => {
  it("parses carrier rate card from Confluence ADF table", () => {
    const doc: AdfNode = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            row(
              [
                "Lane ID",
                "Lane Name",
                "Mode",
                "Transit Days",
                "Base Fee",
                "Per Unit",
                "Tariff Delta",
                "Capacity"
              ],
              true
            ),
            row(["hold-rotterdam", "Hold Rotterdam", "HOLD", "9", "$0", "$0", "0%", "500"]),
            row([
              "antwerp-rail",
              "Antwerp + Rail",
              "SEA_ALT_PORT_RAIL",
              "6",
              "$1,150",
              "$15",
              "0%",
              "200"
            ]),
            row([
              "air-express",
              "Air Express",
              "AIR",
              "3",
              "$1,800",
              "$220",
              "1.5%",
              "120"
            ])
          ]
        }
      ]
    };

    const tables = extractTablesFromAdf(doc);
    const lanes = parseCarrierLanesFromTables(tables);
    expect(lanes).toHaveLength(3);
    expect(lanes[1]?.baseFeeCents).toBe(115000);
    expect(lanes[1]?.perUnitCents).toBe(1500);
    expect(lanes[2]?.tariffDeltaBps).toBe(150);
    expect(lanes[2]?.capacityUnits).toBe(120);
  });

  it("parses SLA penalty schedule from Confluence ADF table", () => {
    const doc: AdfNode = {
      type: "doc",
      content: [
        {
          type: "table",
          content: [
            row(["SLA Tier", "Min Days", "Max Days", "Flat Penalty", "Per Day"], true),
            row(["OEM-CRITICAL", "1", "2", "$3,000", "$0"]),
            row(["OEM-CRITICAL", "3", "5", "$10,000", "$250"])
          ]
        }
      ]
    };

    const rules = parseSlaRulesFromTables(extractTablesFromAdf(doc));
    expect(rules).toHaveLength(2);
    expect(rules[0]?.flatPenaltyCents).toBe(300000);
    expect(rules[1]?.perDayPenaltyCents).toBe(25000);
  });

  it("skips malformed rows gracefully without crashing", () => {
    const tables = extractTablesFromMarkdown(`
| Lane ID | Lane Name | Mode | Transit Days | Base Fee | Per Unit | Capacity |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| bad-1 | Unknown | ROCKET | 1 | $500 | $10 | 50 |
| bad-2 | Bad Cost | AIR | 3 | N/A | $200 | 50 |
| good-1 | Antwerp Rail | SEA_ALT_PORT_RAIL | 6 | $1,150 | $15 | 200 |
    `);
    const lanes = parseCarrierLanesFromTables(tables);
    expect(lanes).toHaveLength(1);
    expect(lanes[0]?.id).toBe("good-1");
  });

  it("parses tariff override table and applies overrides to lanes", () => {
    const tables = extractTablesFromMarkdown(`
| Lane ID | Tariff Delta |
| :--- | :--- |
| antwerp-rail | 2.0% |
| air-express | 350 bps |
    `);
    const overrides = parseTariffOverridesFromTables(tables);
    const updated = applyTariffOverrides(
      getRotterdamSampleScenario().lanes,
      overrides
    );
    expect(updated.find((l) => l.id === "antwerp-rail")?.tariffDeltaBps).toBe(200);
    expect(updated.find((l) => l.id === "air-express")?.tariffDeltaBps).toBe(350);
  });

  it("round-trips parsed Markdown tables directly into solveReroutePlans", () => {
    const rateTables = extractTablesFromMarkdown(`
| Lane ID | Lane Name | Mode | Transit Days | Base Fee | Per Unit | Tariff | Capacity |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| hold-rotterdam | Hold Rotterdam | HOLD | 9 | $0 | $0 | 0% | 500 |
| antwerp-rail | Antwerp + Rail | SEA_ALT_PORT_RAIL | 6 | $1,150 | $15 | 0% | 200 |
| air-express | Air Express | AIR | 3 | $1,800 | $440 | 0% | 120 |
    `);
    const slaTables = extractTablesFromMarkdown(`
| SLA Tier | Min Days | Max Days | Flat Penalty | Per Day |
| :--- | :--- | :--- | :--- | :--- |
| OEM-CRITICAL | 1 | 2 | $3,000 | $0 |
| OEM-CRITICAL | 3 | 5 | $10,000 | $0 |
| OEM-STANDARD | 1 | 2 | $3,000 | $0 |
    `);

    const base = getRotterdamSampleScenario();
    const solved = solveReroutePlans({
      ...base,
      lanes: parseCarrierLanesFromTables(rateTables),
      slaRules: parseSlaRulesFromTables(slaTables)
    });
    expect(solved.topOptions[0]?.legs[0]?.laneId).toBe("antwerp-rail");
    expect(solved.topOptions[0]?.totalExposureCents).toBe(1395000);
  });
});

describe("parseDisruptionText", () => {
  it("extracts container ID, units, delay, ports, and unit value from Jira issue text", () => {
    const parsed = parseDisruptionText(
      "Container MSKU-4920 held at Rotterdam Customs — 120 brake-controller units delayed 9 days",
      "Origin: Shanghai (CNSHA)\nBlocked Port: Rotterdam (NLRTM)\nUnit Value: $250"
    );
    expect(parsed).toEqual({
      containerId: "MSKU-4920",
      originPort: "Shanghai (CNSHA)",
      blockedPort: "Rotterdam (NLRTM)",
      totalUnits: 120,
      delayDays: 9,
      unitValueCents: 25000
    });
  });

  it("falls back cleanly to default Rotterdam values when text is sparse", () => {
    const parsed = parseDisruptionText("Shipment issue", "Need help");
    expect(parsed.containerId).toBe("MSKU-4920");
    expect(parsed.totalUnits).toBe(120);
    expect(parsed.delayDays).toBe(9);
    expect(parsed.unitValueCents).toBe(25000);
  });
});
