# CargoPivot

**Deterministic Freight Disruption & Reroute Optimization Agent for Jira, Confluence, and Rovo.**

When a shipping container hits a port hold, operations teams lose hours cross-referencing downstream factory Jira tickets against Confluence carrier rate cards and SLA penalty tables. Standard LLM agents guess at split-shipment arithmetic and risk creating duplicate recovery work items on retries.

CargoPivot pairs Atlassian context traversal with an integer-arithmetic Pareto-frontier solver and a SHA-256 idempotency guard—running natively as a Jira Issue Panel and an Assignable Rovo Agent (`@CargoPivot`).

---

## Production Installation (Judges & Reviewers)

* **Install on Jira & Confluence:** [Install CargoPivot Production](https://developer.atlassian.com/console/install/dc7a5450-4640-4f65-8d38-ffdac1e7006d?signature=AYABeGMtifrfyMS%2Fcs3EojIXppUAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBEEqIMocOA7Q%2FxPhLbdeHAwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDO5SaQeb%2FosIMWYpKgIBEIA7JzclQTiBx7DE8aGZKNkl16uO88BDQKW0wY0CjRDAXOJucIyz1FowANmdRgH%2F5%2BzMv3WOSRB1nsUoCsUAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEiqnEWiHjhGEFDf539bH7EAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMeZ9yY6Zv6CNoyFyuAgEQgDtTTyhNk793aPBQpBEU0DQxpr30WV2WDRvyiJ%2FxDZhmGaP%2FaGhO1t5fXQk4TeoLgMSARnYY702jlYGQOwAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAdzoIN%2Bm4DDvurUjiEES0c0AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzo8hGozlEGGAnxi3UCARCAO07HV5AVOAe%2BMrUKDMwXoUAYzJRuFXNVnuRqBcN0JH2JN6W9RrdFuTWqHsP9c7vYl3kWx1sL%2B16r%2FHmmAgAAAAAMAAAQAAAAAAAAAAAAAAAAAMb0ahSgRq14K90sz5K9TUH%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADKR4fDAIsT%2FBtHMbyowHkwJ%2FHwU8IHsOeC54cHUAMKxZ3ZhbR1NAMoXYd2Gsv7D%2FqLribQhqZHD9X3IsgGqMKnqXeA%3D&product=jira&product=confluence)
* **A2A Health Endpoint:** `https://cargopivot-a2a.onrender.com/health`

---

## Architecture

| Layer | Component | Responsibility |
| --- | --- | --- |
| **Atlassian Forge (`apps/forge-app`)** | UI Kit 2 Issue Panel (`CargoPivot Reroute Console`) | Displays blast radius, Pareto-optimal reroute options, approval controls, and 1-click Rotterdam demo seeder. |
| **Context & Policy Engine** | Teamwork Graph + Jira/Confluence REST + KVS Fallback | Resolves linked downstream factory dependencies and parses live carrier rate/SLA tables from Confluence. |
| **Stateless A2A Server (`apps/a2a-server`)** | Render Web Service (`rovo:agentConnector`) | Authenticates Forge Invocation Tokens (FIT), runs the deterministic Pareto solver, streams options to Rovo, and pauses for human approval. |
| **Idempotent Executor** | Forge KVS + Jira & Confluence REST | Locks approved plans with a SHA-256 decision hash, creates recovery work items, posts an audit comment, writes a Confluence Freight Deviation Record, and blocks duplicate subtasks on retries. |

---

## Deterministic Rotterdam Port Hold Benchmark (`MSKU-4920`)

For a 120-unit shipment delayed 9 days at Rotterdam with two downstream factory deadlines:

| Option | Strategy | Cash Outlay | SLA + Downtime | Total Exposure | Delivery | Net Savings vs. Hold |
| --- | --- | --- | --- | --- | --- | --- |
| **Option A (Best)** | Split 30u Emergency Air + 90u Antwerp Rail | $10,900 | $0 | **$10,900** | On Time | **$25,100** |
| **Option B** | Divert via Antwerp + Freight Rail (120u) | $7,950 | $6,000 | **$13,950** | +2d late | **$22,050** |
| **Hold Baseline** | Wait for Rotterdam clearance | $0 | $36,000 | **$36,000** | +9d late | $0 |

* **Live Policy Sensitivity:** Updating **Emergency Air Freight** in the seeded Confluence **EU-Asia Carrier Rate Card** from `$220/u` to `$440/u` deterministically flips **Option A** from Split Air+Rail to **Divert via Antwerp + Freight Rail ($13,950)** on the next analysis run.

---

## 1-Click Judge Demo Walkthrough

1. Open any Jira issue on a site with CargoPivot installed and open **CargoPivot Reroute Console** from the issue's **View app actions** menu.
2. Click **Seed Rotterdam Port Hold Scenario** to generate disruption ticket `MSKU-4920`, two linked downstream factory tasks, and three Confluence policy pages.
3. Open the seeded `MSKU-4920` ticket and verify **Option A ($10,900 exposure / $25,100 net savings)** and the **Policy: Confluence Live** badge.
4. Assign the ticket to **CargoPivot** (or mention `@CargoPivot` in Rovo Chat) to stream analysis from the A2A server, then approve **Option A**.
5. Confirm three recovery work items, the SHA-256 Jira audit comment, and the Confluence **Freight Deviation Record** are created—and that repeating approval creates **zero duplicate subtasks**.
6. Edit the Confluence Air Freight rate from `$220` to `$440`, click **Run Reroute Analysis**, and watch the recommendation flip deterministically.

---

## Local Development & Verification

```bash
pnpm install
pnpm test
pnpm --filter @cargopivot/forge-app typecheck
cd apps/forge-app && forge lint
```

## Privacy & Support

* **Privacy Policy:** [PRIVACY.md](./PRIVACY.md)
* **Support & Issues:** [GitHub Issues](https://github.com/dnmohanty/cargopivot/issues)
