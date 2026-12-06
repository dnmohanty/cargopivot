import { describe, expect, it } from "vitest";
import { getRotterdamSampleScenario, solveReroutePlans } from "@cargopivot/solver";
import {
  executeForgeRecoveryPlan,
  type ForgeExecutorDeps
} from "../src/actions/executor";
import type { LockedDecisionRecord } from "../src/context/policyStore";

function makeScenarioPlan() {
  const disruption = getRotterdamSampleScenario();
  const solved = solveReroutePlans(disruption);
  const plan = solved.topOptions[0];
  if (!plan) {
    throw new Error("Expected Option A");
  }
  return { disruption, plan };
}

function createHarness(overrides: Partial<ForgeExecutorDeps> = {}) {
  let storedLock: LockedDecisionRecord | null = null;
  let createdCount = 0;
  let linkCalls = 0;
  let remoteLinkCalls = 0;
  let commentCalls = 0;

  const deps: ForgeExecutorDeps = {
    async searchExistingByLabel() {
      return [];
    },
    async resolveIssueType() {
      return { name: "Sub-task", isSubtask: true };
    },
    async createIssue() {
      createdCount += 1;
      return { key: `CP-${200 + createdCount}` };
    },
    async linkIssues() {
      linkCalls += 1;
    },
    async postComment() {
      commentCalls += 1;
      return true;
    },
    async createConfluenceDeviation(params) {
      return {
        status: "CREATED",
        page: {
          id: "88001",
          title: params.title,
          url: "https://example.atlassian.net/wiki/pages/88001"
        }
      };
    },
    async addRemoteLink() {
      remoteLinkCalls += 1;
    },
    async readLockedDecision() {
      return storedLock;
    },
    async writeLockedDecision(record) {
      storedLock = record;
    },
    ...overrides
  };

  return {
    deps,
    getMetrics: () => ({
      storedLock,
      createdCount,
      linkCalls,
      remoteLinkCalls,
      commentCalls
    })
  };
}

describe("executeForgeRecoveryPlan", () => {
  it("creates 3 subtasks, posts comment, writes Confluence deviation page, and locks SHA-256 hash", async () => {
    const { disruption, plan } = makeScenarioPlan();
    const harness = createHarness();

    const outcome = await executeForgeRecoveryPlan(
      {
        issueKey: "CP-101",
        projectKey: "CP",
        accountId: "user-123",
        disruption,
        plan
      },
      harness.deps
    );

    const metrics = harness.getMetrics();
    expect(outcome.reusedExisting).toBe(false);
    expect(outcome.confluenceStatus).toBe("CREATED");
    expect(outcome.jiraCommentPosted).toBe(true);
    expect(outcome.lockedDecision.createdSubtasks).toHaveLength(3);
    expect(outcome.lockedDecision.decisionHash).toBe(plan.decisionHash);
    expect(metrics.createdCount).toBe(3);
    expect(metrics.linkCalls).toBe(0);
    expect(metrics.remoteLinkCalls).toBe(1);
    expect(metrics.commentCalls).toBe(1);
    expect(metrics.storedLock?.decisionHash).toBe(plan.decisionHash);
  });

  it("reuses existing locked decision on duplicate clicks with zero duplicate Jira writes", async () => {
    const { disruption, plan } = makeScenarioPlan();
    const harness = createHarness();

    await executeForgeRecoveryPlan(
      {
        issueKey: "CP-101",
        projectKey: "CP",
        accountId: "user-123",
        disruption,
        plan
      },
      harness.deps
    );

    const second = await executeForgeRecoveryPlan(
      {
        issueKey: "CP-101",
        projectKey: "CP",
        accountId: "user-123",
        disruption,
        plan
      },
      harness.deps
    );

    const metrics = harness.getMetrics();
    expect(second.reusedExisting).toBe(true);
    expect(second.confluenceStatus).toBe("REUSED");
    expect(metrics.createdCount).toBe(3);
  });

  it("recovers cleanly via JQL idempotency label when KVS lock was cleared", async () => {
    const { disruption, plan } = makeScenarioPlan();
    const harness = createHarness({
      async searchExistingByLabel() {
        return [
          { key: "CP-301", summary: "Existing Booking" },
          { key: "CP-302", summary: "Existing Customs" }
        ];
      }
    });

    const outcome = await executeForgeRecoveryPlan(
      {
        issueKey: "CP-101",
        projectKey: "CP",
        accountId: "user-123",
        disruption,
        plan
      },
      harness.deps
    );

    expect(outcome.reusedExisting).toBe(true);
    expect(outcome.lockedDecision.createdSubtasks).toHaveLength(2);
    expect(harness.getMetrics().createdCount).toBe(0);
  });

  it("falls back to linked standard Tasks and skips Confluence gracefully when site is Jira-only", async () => {
    const { disruption, plan } = makeScenarioPlan();
    const harness = createHarness({
      async resolveIssueType() {
        return { name: "Task", isSubtask: false };
      },
      async createConfluenceDeviation() {
        return { status: "SKIPPED_NO_CONFLUENCE" };
      }
    });

    const outcome = await executeForgeRecoveryPlan(
      {
        issueKey: "CP-101",
        projectKey: "CP",
        accountId: "user-123",
        disruption,
        plan
      },
      harness.deps
    );

    const metrics = harness.getMetrics();
    expect(outcome.confluenceStatus).toBe("SKIPPED_NO_CONFLUENCE");
    expect(metrics.createdCount).toBe(3);
    expect(metrics.linkCalls).toBe(3);
    expect(metrics.remoteLinkCalls).toBe(0);
  });
});
