# QA Agentic RAG

Local agentic RAG for QA teams: generate test cases, find coverage gaps, and prioritize testing from Jira, Confluence, GitHub, and Xray knowledge.

## QA quick start (≈5 minutes)

**Requirements:** Node.js 20+ (22 recommended) and a Google AI API key  
→ create one here: https://aistudio.google.com/apikey

```bash
git clone https://github.com/Mandeep-Singh-Chawla/QA_Agentic_RAG.git
cd QA_Agentic_RAG
cp .env.example .env
# Set at least: GOOGLE_API_KEY=...  (from the link above)
npm install
npm run qa:agentic "Generate login lockout test cases"
```

Works out of the box against sample docs in `qa-docs/` (demo knowledge base).  
For your team’s Jira/GitHub, fill the live-API section in `.env` (see below).

| Goal | Command |
|------|---------|
| Ask a QA question (CLI) | `npm run qa:agentic "Explain login acceptance criteria"` |
| HTTP API | `npm run qa:server` then `POST /query` |
| LangGraph Studio | `npm run qa:studio` |
| Docker (API + Qdrant) | fill `.env` → `npm run qa:docker:up` |
| Smoke test (server must be up) | `npm run qa:smoke` |

Production deploy notes: [`QA_AI_agents/PRODUCTION.md`](./QA_AI_agents/PRODUCTION.md).

## Configure your team’s GitHub repos (new joiners)

**Do not put repo names under `qa-docs/github/`.** Put them in **root `.env`** (copy from `.env.example`):

```env
GITHUB_USER=your-org-or-username
GITHUB_TOKEN=your_pat_here

# Dev application under test (PRs / code changes)
DEV_REPO=your-org/payments-api

# QA automation repos (comma-separated)
AUTOMATION_REPOS=your-org/ui-tests,your-org/api-tests
```

Then start the server and sync:

```bash
npm run qa:server
curl -X POST http://localhost:8787/sync
```

That creates local `qa-docs/github/live/` (gitignored). More detail: [`qa-docs/github/README.md`](./qa-docs/github/README.md).

## API keys & tokens (direct links)

| Needed for | Env var(s) | Create here |
|------------|------------|-------------|
| **Required** — Gemini LLM + embeddings | `GOOGLE_API_KEY` | https://aistudio.google.com/apikey |
| Optional — LangSmith tracing | `LANGSMITH_API_KEY` | https://smith.langchain.com/settings |
| Optional — GitHub sync / PR diffs | `GITHUB_TOKEN` | https://github.com/settings/personal-access-tokens *(fine-grained, read-only Contents and Pull requests)* |
| Optional — Jira / Confluence | `JIRA_API_TOKEN` | https://id.atlassian.com/manage-profile/security/api-tokens |
| Optional — Xray Cloud | `XRAY_CLIENT_ID`, `XRAY_CLIENT_SECRET` | Jira → **Apps** → **Xray** → **API Keys** ([Xray Cloud docs](https://docs.getxray.app/display/XRAYCLOUD/Authentication+-+REST+API+v2)) |
| Optional — Qdrant Cloud | `QDRANT_URL`, `QDRANT_API_KEY` | https://cloud.qdrant.io |

Also set (no key page): `GITHUB_USER`, `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_PROJECT_KEY`, and optionally `DEV_REPO` / `AUTOMATION_REPOS`.

## Layout

```text
qa-docs/            # RAG knowledge base (Jira / GitHub / Confluence / Xray)
QA_AI_agents/     # App code (server, orchestrator, connectors, agents)
scripts/            # Install helpers (e.g. Qdrant Node patch)
Dockerfile          # Production image
docker-compose.yml  # API + Qdrant
```

Seed markdown under `qa-docs/` is for demos. `qa-docs/*/live/` is runtime sync output (gitignored) — recreate with `POST /sync`.

## Live APIs (optional)

| Source | Env vars |
|--------|----------|
| GitHub | `GITHUB_TOKEN`, `GITHUB_USER` (optional `GITHUB_REPO`) |
| Jira / Confluence | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_PROJECT_KEY` |
| Change-impact | `DEV_REPO=owner/name`, `AUTOMATION_REPOS=owner/a,owner/b`, optional `QA_COVERAGE_MAP` (manual hint, or JaCoCo / coverage.py / Istanbul JSON) |
| Xray | `XRAY_CLIENT_ID`, `XRAY_CLIENT_SECRET` |

```bash
curl -X POST http://localhost:8787/sync          # pull live → qa-docs/*/live/
curl -X POST http://localhost:8787/ingest        # sync + embed all
```

## Vector DB

Default: in-memory. For persistence:

- **Local Docker:** `docker run -d --name qdrant -p 6333:6333 -p 6334:6334 qdrant/qdrant`
- **Qdrant Cloud (free tier):** https://cloud.qdrant.io → copy cluster URL + API key

```env
VECTOR_BACKEND=qdrant
QDRANT_URL=http://127.0.0.1:6333
# QDRANT_API_KEY=...   # cloud only
QDRANT_COLLECTION=qa_agentic
```

## What it can do

| Intent | Example |
|--------|---------|
| Generate test cases | `Generate login lockout test cases` |
| Explain requirements | `Explain login acceptance criteria` |
| Coverage gaps | `What is untested for login?` |
| API contracts | `What status codes does login API return?` |
| Change-impact | `Select tests to run for https://github.com/org/app/pull/123` |
| Risk-based coverage | `Optimize test coverage using historic defects and the latest code change` |

## Architecture map

| Enterprise pattern | This repo |
|--------------------|-----------|
| Webhooks / connectors | `qa-docs/<source>/` + `POST /ingest` / `/sync` |
| HTTP API | `QA_AI_agents/server.ts` |
| Orchestrator | `core/orchestrator.ts` |
| AI agents | Jira Requirements, GitHub Engineering, Confluence Specification, Xray Test Repository, Test Case Design, Defect Likelihood, Coverage Planning, Regression Selection |
| RAG pipeline | `rag/` (ingest, retrieval, vectorStore) |
| Guardrails | `core/guardrails.ts` |
| Vector store | memory or Qdrant |

Do **not** run `core/orchestrator.ts` directly — use `cli.ts`, `server.ts`, or Studio.

## LangSmith (optional)

Create an API key: https://smith.langchain.com/settings

```env
LANGSMITH_TRACING=true
LANGSMITH_API_KEY=...
LANGCHAIN_PROJECT=qa-agentic-rag
```

## Still “lite”

- No full enterprise Chat UI (Studio + HTTP API)
- Agents run sequentially (friendly to Gemini free-tier limits)
- Jira Cloud webhooks need a public URL (ngrok/tunnel) for local receive
- Org SSO/RBAC is out of scope — see `PRODUCTION.md`
