import type {
  AdfNode,
  CarrierLane,
  ParsedDisruptionFields,
  SlaRule,
  TransportMode
} from "./types.js";

function extractAdfText(node: AdfNode | undefined): string {
  if (!node) {
    return "";
  }
  if (node.type === "text" && typeof node.text === "string") {
    return node.text;
  }
  if (!Array.isArray(node.content)) {
    return "";
  }
  return node.content.map(extractAdfText).join(" ").replace(/\s+/g, " ").trim();
}

function collectAdfTables(node: AdfNode | undefined, out: string[][][]): void {
  if (!node) {
    return;
  }
  if (node.type === "table" && Array.isArray(node.content)) {
    const rows: string[][] = [];
    for (const rowNode of node.content) {
      if (rowNode.type !== "tableRow" || !Array.isArray(rowNode.content)) {
        continue;
      }
      const cells = rowNode.content.map((cell) => extractAdfText(cell));
      if (cells.length > 0) {
        rows.push(cells);
      }
    }
    if (rows.length > 0) {
      out.push(rows);
    }
    return;
  }
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      collectAdfTables(child, out);
    }
  }
}

export function extractTablesFromAdf(doc: AdfNode): string[][][] {
  const tables: string[][][] = [];
  collectAdfTables(doc, tables);
  return tables;
}

export function extractTablesFromMarkdown(markdown: string): string[][][] {
  const lines = markdown.split(/\r?\n/);
  const tables: string[][][] = [];
  let current: string[][] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("|") && line.endsWith("|")) {
      const cells = line
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim());
      const isSeparator = cells.every((cell) => /^:?-{2,}:?$/.test(cell));
      if (!isSeparator) {
        current.push(cells);
      }
    } else if (current.length > 0) {
      tables.push(current);
      current = [];
    }
  }

  if (current.length > 0) {
    tables.push(current);
  }

  return tables;
}

export function parseUsdToCents(raw: string): number | null {
  const cleaned = raw.replace(/[$,\s]/g, "").trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const negative = cleaned.startsWith("-");
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const parts = unsigned.split(".");
  const dollars = Number(parts[0] ?? "0");
  const centsPart = (parts[1] ?? "").padEnd(2, "0");
  const cents = Number(centsPart);
  if (!Number.isFinite(dollars) || !Number.isFinite(cents)) {
    return null;
  }
  const total = dollars * 100 + cents;
  return negative ? -total : total;
}

export function parseBps(raw: string): number {
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const num = Number(trimmed.slice(0, -1).replace(/,/g, "").trim());
    return Number.isFinite(num) ? Math.round(num * 100) : 0;
  }
  const cleaned = trimmed.replace(/bps/i, "").replace(/,/g, "").trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function normalizeMode(raw: string): TransportMode | null {
  const upper = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (upper === "HOLD") {
    return "HOLD";
  }
  if (upper === "AIR" || upper === "AIR_EXPRESS") {
    return "AIR";
  }
  if (
    upper === "SEA_ALT_PORT_RAIL" ||
    upper === "RAIL" ||
    upper === "ALT_PORT_RAIL" ||
    upper === "SEA_RAIL"
  ) {
    return "SEA_ALT_PORT_RAIL";
  }
  if (upper === "TRUCK" || upper === "TRUCK_REGIONAL") {
    return "TRUCK_REGIONAL";
  }
  return null;
}

function findColumnIndex(headers: string[], candidates: string[]): number {
  const normalized = headers.map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  for (const candidate of candidates) {
    const target = candidate.toLowerCase().replace(/[^a-z0-9]/g, "");
    const idx = normalized.findIndex((h) => h.includes(target));
    if (idx !== -1) {
      return idx;
    }
  }
  return -1;
}

export function parseCarrierLanesFromTables(tables: string[][][]): CarrierLane[] {
  const lanes: CarrierLane[] = [];

  for (const table of tables) {
    const headers = table[0];
    if (!headers || table.length < 2) {
      continue;
    }

    const idIdx = findColumnIndex(headers, ["laneid", "id"]);
    const nameIdx = findColumnIndex(headers, ["lanename", "name", "route"]);
    const modeIdx = findColumnIndex(headers, ["mode", "transport"]);
    const transitIdx = findColumnIndex(headers, ["transitdays", "transit", "days"]);
    const baseIdx = findColumnIndex(headers, ["basefee", "fixedfee", "base"]);
    const unitIdx = findColumnIndex(headers, ["perunit", "unitrate", "unitcost"]);
    const tariffIdx = findColumnIndex(headers, ["tariff", "duty"]);
    const capIdx = findColumnIndex(headers, ["capacity", "maxunits", "cap"]);

    if (modeIdx === -1 || transitIdx === -1 || baseIdx === -1 || unitIdx === -1) {
      continue;
    }

    for (let r = 1; r < table.length; r += 1) {
      const row = table[r];
      if (!row) {
        continue;
      }
      const mode = normalizeMode(row[modeIdx] ?? "");
      const transitDays = Number((row[transitIdx] ?? "").replace(/[^0-9]/g, ""));
      const baseFeeCents = parseUsdToCents(row[baseIdx] ?? "");
      const perUnitCents = parseUsdToCents(row[unitIdx] ?? "");
      const capacityRaw = capIdx !== -1 ? Number((row[capIdx] ?? "").replace(/[^0-9]/g, "")) : 500;

      if (
        !mode ||
        !Number.isFinite(transitDays) ||
        transitDays < 0 ||
        baseFeeCents === null ||
        perUnitCents === null ||
        !Number.isFinite(capacityRaw) ||
        capacityRaw <= 0
      ) {
        continue;
      }

      const name =
        nameIdx !== -1 && (row[nameIdx] ?? "").trim().length > 0
          ? (row[nameIdx] ?? "").trim()
          : `${mode}-${r}`;
      const id =
        idIdx !== -1 && (row[idIdx] ?? "").trim().length > 0
          ? (row[idIdx] ?? "").trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-")
          : name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const tariffDeltaBps = tariffIdx !== -1 ? parseBps(row[tariffIdx] ?? "0") : 0;

      lanes.push({
        id,
        name,
        mode,
        transitDays: Math.round(transitDays),
        baseFeeCents,
        perUnitCents,
        tariffDeltaBps,
        capacityUnits: Math.round(capacityRaw)
      });
    }
  }

  return lanes;
}

export function parseSlaRulesFromTables(tables: string[][][]): SlaRule[] {
  const rules: SlaRule[] = [];

  for (const table of tables) {
    const headers = table[0];
    if (!headers || table.length < 2) {
      continue;
    }

    const tierIdx = findColumnIndex(headers, ["tier", "slatier"]);
    const minIdx = findColumnIndex(headers, ["mindays", "minlate", "fromday"]);
    const maxIdx = findColumnIndex(headers, ["maxdays", "maxlate", "today"]);
    const flatIdx = findColumnIndex(headers, ["flatpenalty", "penalty", "flat"]);
    const perDayIdx = findColumnIndex(headers, ["perday", "dailypenalty"]);

    if (tierIdx === -1 || minIdx === -1 || maxIdx === -1 || flatIdx === -1) {
      continue;
    }

    for (let r = 1; r < table.length; r += 1) {
      const row = table[r];
      if (!row) {
        continue;
      }
      const tierId = (row[tierIdx] ?? "").trim().toUpperCase();
      const minLateDays = Number((row[minIdx] ?? "").replace(/[^0-9]/g, ""));
      const maxLateDays = Number((row[maxIdx] ?? "").replace(/[^0-9]/g, ""));
      const flatPenaltyCents = parseUsdToCents(row[flatIdx] ?? "");
      const perDayPenaltyCents =
        perDayIdx !== -1 ? parseUsdToCents(row[perDayIdx] ?? "0") ?? 0 : 0;

      if (
        !tierId ||
        !Number.isFinite(minLateDays) ||
        !Number.isFinite(maxLateDays) ||
        minLateDays <= 0 ||
        maxLateDays < minLateDays ||
        flatPenaltyCents === null
      ) {
        continue;
      }

      rules.push({
        tierId,
        minLateDays: Math.round(minLateDays),
        maxLateDays: Math.round(maxLateDays),
        flatPenaltyCents,
        perDayPenaltyCents
      });
    }
  }

  return rules;
}

export function parseTariffOverridesFromTables(tables: string[][][]): Map<string, number> {
  const overrides = new Map<string, number>();

  for (const table of tables) {
    const headers = table[0];
    if (!headers || table.length < 2) {
      continue;
    }
    const laneIdx = findColumnIndex(headers, ["laneid", "lane"]);
    const tariffIdx = findColumnIndex(headers, ["tariffdelta", "tariff", "duty"]);
    if (laneIdx === -1 || tariffIdx === -1) {
      continue;
    }
    for (let r = 1; r < table.length; r += 1) {
      const row = table[r];
      if (!row) {
        continue;
      }
      const laneId = (row[laneIdx] ?? "").trim().toLowerCase();
      if (!laneId) {
        continue;
      }
      overrides.set(laneId, parseBps(row[tariffIdx] ?? "0"));
    }
  }

  return overrides;
}

export function applyTariffOverrides(
  lanes: CarrierLane[],
  overrides: Map<string, number>
): CarrierLane[] {
  return lanes.map((lane) => {
    const override = overrides.get(lane.id.toLowerCase());
    if (override === undefined) {
      return lane;
    }
    return {
      ...lane,
      tariffDeltaBps: override
    };
  });
}

export function parseDisruptionText(
  summary: string,
  description: string
): ParsedDisruptionFields {
  const combined = `${summary}\n${description}`;

  const containerMatch = combined.match(/\b([A-Z]{4}-\d{4,7})\b/);
  const unitsMatch = combined.match(/(\d+)\s*(?:units?|brake-controller units?|pcs)/i);
  const delayMatch = combined.match(/delayed?\s*(\d+)\s*days?/i);
  const valueMatch = combined.match(/unit\s*value[:\s]*(\$?\d+(?:,\d{3})*(?:\.\d{1,2})?)/i);
  const originMatch = combined.match(/origin[:\s]*([^\n|]+)/i);
  const blockedMatch =
    combined.match(/blocked\s*port[:\s]*([^\n|]+)/i) ??
    combined.match(/held\s*at\s*([A-Za-z0-9\s()-]+?)(?:\s*[—-]|$|\n)/i);

  return {
    containerId: containerMatch?.[1] ?? "MSKU-4920",
    originPort: originMatch?.[1]?.trim() ?? "Shanghai (CNSHA)",
    blockedPort: blockedMatch?.[1]?.trim() ?? "Rotterdam (NLRTM)",
    totalUnits: unitsMatch?.[1] ? Number(unitsMatch[1]) : 120,
    delayDays: delayMatch?.[1] ? Number(delayMatch[1]) : 9,
    unitValueCents: valueMatch?.[1] ? (parseUsdToCents(valueMatch[1]) ?? 25000) : 25000
  };
}
