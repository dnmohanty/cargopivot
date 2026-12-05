import type { ReroutePlan, SolverResult } from "./types.js";

export function formatUsdCents(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const formattedDollars = dollars.toLocaleString("en-US");
  const suffix = rem === 0 ? "" : `.${rem.toString().padStart(2, "0")}`;
  return `${negative ? "-" : ""}$${formattedDollars}${suffix}`;
}

export function formatOptionComparisonMarkdown(result: SolverResult): string {
  const lines: string[] = [
    `### CargoPivot Pareto Reroute Options — Container \`${result.containerId}\``,
    "",
    `Evaluated **${result.evaluatedCandidates}** feasible plans and pruned **${result.prunedDominated}** mathematically dominated options.`,
    "",
    "| Option | Strategy | Direct Cash Outlay | SLA + Downtime | Total Exposure | Max Delay | Net Savings vs Hold |",
    "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |"
  ];

  for (const plan of result.topOptions) {
    const label = plan.optionLabel ?? "-";
    const isRecommended = plan.id === result.recommendedPlanId;
    const badge = isRecommended ? " (Recommended)" : "";
    const riskTotal = plan.slaPenaltyCents + plan.downtimeCostCents;
    const delayLabel = plan.maxLateDays === 0 ? "0 days (On Time)" : `${plan.maxLateDays} days`;
    lines.push(
      `| **Option ${label}**${badge} | ${plan.title} | ${formatUsdCents(plan.cashOutlayCents)} | ${formatUsdCents(riskTotal)} | **${formatUsdCents(plan.totalExposureCents)}** | ${delayLabel} | ${formatUsdCents(plan.netSavingsVsHoldCents)} |`
    );
  }

  if (result.citations.length > 0) {
    lines.push("", "**Policy Sources Cited:**");
    for (const citation of result.citations) {
      const link = citation.url ? `[${citation.title}](${citation.url})` : citation.title;
      const versionTag = citation.version ? ` (v${citation.version})` : "";
      lines.push(`- ${link}${versionTag} — \`${citation.sourceType}\``);
    }
  }

  lines.push(
    "",
    'Reply with **"Approve Option A"**, **"Approve Option B"**, or **"Approve Option C"** to execute subtasks and publish the Confluence Freight Deviation Record.'
  );

  return lines.join("\n");
}

export function parseApprovalChoice(
  text: string,
  topOptions: ReroutePlan[]
): ReroutePlan | null {
  const normalized = text.trim().toLowerCase();
  const explicitMatch = normalized.match(/\boption\s*([abc])\b/) ?? normalized.match(/\bapprove\s*([abc])\b/);
  if (explicitMatch?.[1]) {
    const label = explicitMatch[1].toUpperCase();
    return topOptions.find((opt) => opt.optionLabel === label) ?? null;
  }
  if (normalized === "a" || normalized === "b" || normalized === "c") {
    const label = normalized.toUpperCase();
    return topOptions.find((opt) => opt.optionLabel === label) ?? null;
  }
  return null;
}
