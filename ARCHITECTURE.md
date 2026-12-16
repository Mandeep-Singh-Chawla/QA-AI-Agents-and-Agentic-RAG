# QA Agentic RAG — Architecture

Shareable architecture for leaders and QA teams.

**Repo:** https://github.com/Mandeep-Singh-Chawla/QA_Agentic_RAG  
**Visual:** [`docs/qa-agentic-rag-architecture.png`](./docs/qa-agentic-rag-architecture.png)

---

## Component map

| Layer | Implementation |
|-------|----------------|
| HTTP API | Node.js — `QA_AI_agents/server.ts` |
| Knowledge base | `qa-docs/` (Jira, GitHub, Confluence, Xray) |
| Embeddings | **Gemini** `gemini-embedding-001` |
| Vector database | **Qdrant** |
| Orchestrator | LangChain — `core/orchestrator.ts` / `langgraphServer.ts` |
| RAG pipeline | `rag/` (ingest, retrieval, vectorStore) |
| LLM reasoning | **Gemini Flash** (`QA_CHAT_MODEL`) |
| Chat UI | **LangSmith Studio** |
| Guardrails | `core/guardrails.ts` (input + output) |
| Observability | **LangSmith** (`LANGSMITH_API_KEY`) |

---

## Agents

Names describe the job. File names and tool ids are unchanged.

### Agentic RAG — Case 2 (one run per source, `agents/Agentic_RAG.ts`)

| Agent | Reads |
|-------|--------|
| **Jira Requirements Agent** | Stories, acceptance criteria, ticket constraints |
| **GitHub Engineering Agent** | API contracts, status codes, engineering notes |
| **Confluence Specification Agent** | Product requirements, acceptance criteria, UX rules |
| **Xray Test Repository Agent** | Existing tests, coverage gaps, regression risks |

### Change and design agents — Case 3

| Agent | What it does | File |
|-------|----------------|------|
| **Live Jira Board** | Lists live Jira issues | `list_jira_issues` |
| **Live GitHub Catalog** | Lists live GitHub repositories | `list_github_repos` |
| **Test Case Design Agent** | Writes Given/When/Then cases for one Jira key | `agents/TestCase_Design_JIRA.ts` |
| **Defect Likelihood Agent** | High, Medium, or Low by area from past defects and this diff | `agents/Predictive_Defect_Analysis.ts` |
| **Risk-based testing** | Deep, moderate, smoke, or skip by area | `agents/Risk_Based_Testing.ts` |
| **Selective regression** | Chooses which existing automated tests to run | `agents/Selective_Regression.ts` |

Live APIs used here are primarily **Jira** and **GitHub**. Confluence/Xray are ingested in Case 1 and retrieved as source agents in Case 2.

---

## Three cases

### Case 1 — Push to Vector DB

```text
Webhook / Sync / Ingest → HTTP API → Connectors (Jira, GitHub, Confluence, Xray)
→ qa-docs → Chunking + Gemini embeddings → Qdrant
```

### Case 2 — Retrieve from Vector DB (RAG)

```text
LangSmith Studio → Guardrails → Orchestrator
→ Retrieval agents (Jira Requirements, GitHub Engineering, Confluence Specification, Xray Test Repository)
→ Qdrant (similarity search + context)
→ Gemini Flash → Guardrails → Answer + Sources
```

### Case 3 — Retrieve via Live APIs

```text
LangSmith Studio → Guardrails → Orchestrator
→ Live / Impact Tools
     (Live Jira Board, Live GitHub Catalog,
      Test Case Design, Defect Likelihood,
      Coverage Planning, Regression Selection)
→ Gemini Flash → Guardrails → Answer + Sources
```

```mermaid
flowchart TB
  subgraph c1 [Case 1 — Push to Vector DB]
    W[Webhook / Sync / Ingest] --> API[HTTP API]
    API --> Conn[Connectors]
    Conn --> Docs[qa-docs]
    Docs --> Emb[Chunk + Gemini embed]
    Emb --> Q1[(Qdrant)]
  end

  subgraph c2 [Case 2 — Retrieve from Vector DB]
    S2[LangSmith Studio] --> G2[Guardrails]
    G2 --> O2[Orchestrator]
    O2 --> SA[Source Agents: Jira GitHub Confluence Xray]
    O2 --> SA[Jira Requirements · GitHub Engineering · Confluence Specification · Xray Test Repository]
    Q2 --> L2[Gemini Flash]
    L2 --> A2[Answer + Sources]
  end

  subgraph c3 [Case 3 — Retrieve via Live APIs]
    S3[LangSmith Studio] --> G3[Guardrails]
    G3 --> O3[Orchestrator]
    O3 --> LT[Live Jira/GitHub Q&A · Generate Jira Test Cases · Optimize coverage · Select tests for PR/diff]
    O3 --> LT[Live Jira Board · Live GitHub Catalog · Test Case Design · Defect Likelihood · Coverage Planning · Regression Selection]
    APIs --> L3[Gemini Flash]
    L3 --> A3[Answer + Sources]
  end
```

---

## What leaders / QA should remember

1. **Three paths** — push to Qdrant; retrieve from Qdrant (RAG); retrieve via live Jira/GitHub tools.  
2. **Source agents** — Jira, GitHub, Confluence, Xray (vector RAG).  
2. **Retrieval agents** — Jira Requirements, GitHub Engineering, Confluence Specification, Xray Test Repository.  
3. **Change and design agents** — Test Case Design, Defect Likelihood, Coverage Planning, Regression Selection, plus the live Jira board and GitHub catalog.  
5. **Production notes** — `QA_AI_agents/PRODUCTION.md`.
