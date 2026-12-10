<div align="center">

# AgentBridge AI

### Customer support operations, connected by grounded AI.

**A multi-tenant AI customer-support platform for teams that need website chat, knowledge-grounded answers, human escalation, and operational control in one workflow.**

<p>
  <a href="docs/architecture/overview.md">Architecture</a> ·
  <a href="docs/architecture/security-and-tenancy.md">Security &amp; tenancy</a> ·
  <a href="docs/billing-and-usage.md">Billing &amp; usage</a> ·
  <a href="docs/architecture/implementation-roadmap.md">Engineering roadmap</a>
</p>

</div>

<p align="center">
  <strong>APPLICATION</strong><br/>
  <img alt="Next.js" src="https://img.shields.io/badge/Next.js-000000?style=for-the-badge&logo=next.js&logoColor=white"/>
  <img alt="React" src="https://img.shields.io/badge/React-20232A?style=for-the-badge&logo=react&logoColor=61DAFB"/>
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white"/>
  <img alt="Tailwind CSS" src="https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white"/>
</p>

<p align="center">
  <strong>AI &amp; KNOWLEDGE</strong><br/>
  <img alt="Groq" src="https://img.shields.io/badge/Groq-F55036?style=for-the-badge&logo=groq&logoColor=white"/>
  <img alt="Vercel AI SDK" src="https://img.shields.io/badge/Vercel_AI_SDK-000000?style=for-the-badge&logo=vercel&logoColor=white"/>
  <img alt="OpenAI" src="https://img.shields.io/badge/OpenAI-412991?style=for-the-badge&logo=openai&logoColor=white"/>
  <img alt="Convex Agent" src="https://img.shields.io/badge/Convex_Agent-EE342F?style=for-the-badge&logo=convex&logoColor=white"/>
  <img alt="RAG" src="https://img.shields.io/badge/RAG-Knowledge_retrieval-6750A4?style=for-the-badge"/>
</p>

<p align="center">
  <strong>PLATFORM &amp; BUSINESS OPERATIONS</strong><br/>
  <img alt="Convex" src="https://img.shields.io/badge/Convex-EE342F?style=for-the-badge&logo=convex&logoColor=white"/>
  <img alt="Clerk" src="https://img.shields.io/badge/Clerk-6C47FF?style=for-the-badge&logo=clerk&logoColor=white"/>
  <img alt="Polar" src="https://img.shields.io/badge/Polar-000000?style=for-the-badge&logo=polar&logoColor=white"/>
  <img alt="Vapi" src="https://img.shields.io/badge/Vapi-111827?style=for-the-badge&logoColor=white"/>
</p>

<p align="center">
  <strong>DELIVERY &amp; RELIABILITY</strong><br/>
  <img alt="pnpm" src="https://img.shields.io/badge/pnpm-F69220?style=for-the-badge&logo=pnpm&logoColor=white"/>
  <img alt="Turborepo" src="https://img.shields.io/badge/Turborepo-EF4444?style=for-the-badge&logo=turborepo&logoColor=white"/>
  <img alt="Sentry" src="https://img.shields.io/badge/Sentry-362D59?style=for-the-badge&logo=sentry&logoColor=white"/>
  <img alt="GitHub Actions" src="https://img.shields.io/badge/GitHub_Actions-2088FF?style=for-the-badge&logo=githubactions&logoColor=white"/>
</p>

<p align="center">
  <strong>OPTIONAL PROVIDER INTEGRATIONS</strong><br/>
  <img alt="Cloudflare Workers AI — optional RAG migration provider" src="https://img.shields.io/badge/Cloudflare_Workers_AI_(optional)-F38020?style=for-the-badge&logo=cloudflare&logoColor=white"/>
  <img alt="AWS Secrets Manager — optional secret fallback" src="https://img.shields.io/badge/AWS_Secrets_Manager_(optional)-232F3E?style=for-the-badge&logo=amazonaws&logoColor=white"/>
</p>

---

## Product overview

AgentBridge brings customer-facing AI support and internal support operations into one multi-tenant platform.

| Experience | What it provides |
|---|---|
| Customer chat | Website-embeddable chat widget and lightweight loader |
| AI support | AI assistant using a Groq chat model and registered support tools |
| Knowledge base | File ingestion and organization-scoped retrieval-augmented generation (RAG) |
| Support operations | Conversation inbox, operator messaging, status management, and human escalation |
| Voice | Vapi-powered voice flows with server-authorized calls |
| Organization management | Clerk organization identity, team roles, and workspace settings |
| Billing and usage | Polar subscriptions, backend-enforced entitlements, metering, and prepaid voice credits |

AgentBridge is organized as a modular monolith: separate frontend applications share a Convex backend. The backend is authoritative for tenant access, entitlements, and usage accounting.

## Product demo

<p align="center">
  <strong>MAIN PAGE</strong>
</p>

<p align="center">
  <img src="assets/demo/MainPage.jpg" alt="AgentBridge main page" width="100%"/>
</p>

<p align="center">
  <strong>AI TRAINING &amp; KNOWLEDGE</strong>
</p>

<p align="center">
  <img src="assets/demo/Tranning_Ai.jpg" alt="AgentBridge AI training and knowledge interface" width="100%"/>
</p>

<p align="center">
  <strong>AGENTIC WORKFLOW</strong>
</p>

<p align="center">
  <img src="assets/demo/Agentic_Workflow.jpg" alt="AgentBridge agentic workflow" width="100%"/>
</p>

## How it works

```mermaid
flowchart LR
  Visitor[Website visitor] --> Embed[Embed loader]
  Embed --> Widget[Customer widget]
  Operator[Support operator] --> Dashboard[Organization dashboard]
  Widget --> PublicAPI[Convex public API]
  Dashboard --> Clerk[Clerk identity]
  Clerk --> PrivateAPI[Convex private API]
  PublicAPI --> Sessions[Contact sessions]
  PrivateAPI --> Conversations[Conversation workflows]
  Sessions --> Conversations
  Conversations --> Agent[AI support agent]
  Agent --> Groq[Groq chat model]
  Agent --> RAG[Organization-scoped RAG]
  RAG --> Embeddings[OpenAI embeddings]
  Conversations --> Human[Human support]
  Dashboard --> Polar[Polar billing]
  Widget --> Vapi[Vapi voice]
```

### Customer message lifecycle

1. A visitor opens the website widget and starts a contact session.
2. The backend validates the session and its organization/conversation relationship.
3. The customer message is persisted before AI execution.
4. The support agent can use knowledge-search and conversation workflow tools.
5. The response is returned to the widget; requests needing a person can be escalated.
6. Operators review and handle conversations from the dashboard.

### Knowledge lifecycle

1. An organization member uploads a knowledge file.
2. Backend ownership and plan checks are applied.
3. The content is extracted and prepared for indexing.
4. Chunks and embeddings are stored in the organization's RAG namespace.
5. The AI agent retrieves relevant context when answering support questions.

## Quick start

### Requirements

- Node.js 22 (the CI workflow uses Node 22; root package engine is Node.js 20+).
- pnpm 10.4.1.
- A Clerk application configured for organizations.
- A Convex project/deployment.
- A Groq API key for chat completions.
- An OpenAI API key for embeddings.

Optional integrations require their own provider accounts and credentials.

### 1. Clone and install

```bash
git clone https://github.com/banerjeesayantan/agentbridge-ai.git
cd agentbridge-ai
corepack enable
corepack prepare pnpm@10.4.1 --activate
pnpm install --frozen-lockfile
```

### 2. Create local environment files

Copy the examples:

```bash
cp apps/web/.env.example apps/web/.env.local
cp apps/widget/.env.example apps/widget/.env.local
cp apps/embed/.env.example apps/embed/.env
```

On Windows PowerShell, use `Copy-Item` if needed.

| File | Variable | Purpose |
|---|---|---|
| `apps/web/.env.local` | `NEXT_PUBLIC_CONVEX_URL` | Convex deployment URL (`https://...convex.cloud`) |
| `apps/web/.env.local` | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key |
| `apps/web/.env.local` | `NEXT_PUBLIC_EMBED_SCRIPT_URL` | Public URL serving the generated embed bundle |
| `apps/widget/.env.local` | `NEXT_PUBLIC_CONVEX_URL` | Convex deployment URL |
| `apps/embed/.env` | `VITE_WIDGET_URL` | Public widget application URL |
| `apps/embed/.env` | `VITE_WIDGET_BOOTSTRAP_URL` | Convex HTTP URL ending in `/widget/bootstrap` |

### 3. Configure server-side Convex variables

Start/link the backend:

```bash
pnpm --filter @workspace/backend dev
```

Set server secrets in the Convex deployment environment. Core configuration includes:

| Variable | Purpose |
|---|---|
| `CLERK_JWT_ISSUER_DOMAIN` | Clerk JWT verification |
| `CLERK_SECRET_KEY` | Server-side Clerk operations |
| `CLERK_WEBHOOK_SECRET` | Clerk webhook verification |
| `WIDGET_INSTALLATION_SECRET` | HMAC signing for short-lived widget installation tokens |
| `GROQ_API_KEY` | AI chat provider |
| `OPENAI_API_KEY` | Embedding provider |
| `APP_URL` | Dashboard URL used by billing flows |
| `POLAR_ACCESS_TOKEN` | Polar API access |
| `POLAR_SERVER` | Polar environment: `sandbox` or `production` |
| `POLAR_WEBHOOK_SECRET` | Polar webhook verification |
| `POLAR_PRODUCT_PRO_ID` | Polar Pro product ID |
| `POLAR_PRODUCT_ENTERPRISE_ID` | Polar Enterprise product ID |
| `POLAR_VOICE_CREDITS_PRODUCT_ID` | One-time voice-credit product ID |

Optional integrations:

- **RAG migration:** `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`.
- **Voice:** `VAPI_WEBHOOK_SECRET`, `VAPI_CENTRAL_PRIVATE_KEY`, `VAPI_CENTRAL_ORG_ID`, `VAPI_DEMO_ASSISTANT_ID`.
- **AWS Secrets Manager fallback:** `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
- **Platform administration:** `PLATFORM_ADMIN_USER_IDS`.
- **Sentry source maps:** `SENTRY_AUTH_TOKEN`, `SENTRY_PROJECT`; runtime reporting also needs the configured Sentry DSN.

Never put server credentials in `NEXT_PUBLIC_*` or `VITE_*` variables. Use HTTPS endpoints in deployed environments. Provider products, webhook endpoints, and credentials must be configured in their respective provider consoles; code does not create those resources automatically.

### 4. Run the applications

Run each command in a separate terminal from the repository root:

```bash
# Organization dashboard — http://localhost:3000
pnpm --filter web dev

# Customer widget — http://localhost:3001
pnpm --filter widget dev

# Embed loader — http://localhost:3002
pnpm --filter embed dev
```

Run the Convex backend in its own terminal:

```bash
pnpm --filter @workspace/backend dev
```

### 5. Build the embed loader

```bash
pnpm --filter embed build
```

The embed build generates the distributable loader bundle. Host the generated file from the embed app's build output and set `NEXT_PUBLIC_EMBED_SCRIPT_URL` to its public URL.

### 6. Build the workspace

```bash
pnpm build
```

## Embedding the widget

Use the installation snippet generated by the dashboard's widget/integration setup. The embed loader is configured with the widget URL and Convex bootstrap endpoint at build time. The backend checks the configured website-origin allowlist and signs a short-lived installation token before widget settings or visitor-session creation are allowed.

Origin allowlisting is a browser installation control; it is not a guarantee against forged non-browser requests or a compromised customer website. Review the [security and tenant-isolation documentation](docs/architecture/security-and-tenancy.md) before deploying.

## Architecture

### Repository structure

```text
agentbridge-ai/
├── apps/
│   ├── web/                  # Organization dashboard (Next.js)
│   │   └── modules/          # Dashboard feature modules
│   ├── widget/               # Customer-facing chat/voice app (Next.js)
│   │   ├── modules/          # Widget feature modules
│   │   └── public/           # Static assets
│   └── embed/                # Lightweight website loader (Vite)
│       └── src/
├── packages/
│   ├── backend/
│   │   └── convex/
│   │       ├── public/       # Widget-facing public functions
│   │       ├── private/      # Authenticated dashboard functions
│   │       ├── system/       # Internal workflows and integrations
│   │       │   └── ai/       # Agent, model, RAG, and tools
│   │       ├── lib/          # Shared backend policies/helpers
│   │       ├── schema.ts     # Convex data schema
│   │       └── http.ts       # HTTP routes and webhooks
│   ├── ui/                   # Shared UI components
│   ├── math/                 # Shared utilities
│   ├── eslint-config/        # Shared lint configuration
│   └── typescript-config/    # Shared TypeScript configuration
├── docs/
│   ├── architecture/
│   └── billing-and-usage.md
├── .github/workflows/        # GitHub Actions CI
├── package.json              # Workspace scripts/tooling
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
└── turbo.json                # Turborepo task pipeline
```

### Backend boundaries

| Directory | Responsibility |
|---|---|
| `public/` | Widget-facing entry points; validate visitor and session context |
| `private/` | Authenticated dashboard operations; derive organization from verified identity |
| `system/` | Internal server-side workflows and integrations |
| `lib/` | Shared authorization, entitlement, usage, and integration helpers |
| `system/ai/` | Support agent, model configuration, RAG, and registered tools |

Clerk organizations define the staff tenant boundary. Visitor sessions are separate from staff identity and are bound to an organization and conversation. Backend functions must verify organization membership and record ownership instead of trusting a browser-supplied organization ID.

## Technology stack

| Area | Technology | Role |
|---|---|---|
| Monorepo | pnpm workspaces | Package and dependency management |
| Build orchestration | Turborepo | Workspace task pipeline |
| Dashboard and widget | Next.js 15, React 19, TypeScript | Web applications |
| Embed loader | Vite, TypeScript | Lightweight website loader |
| Backend/database | Convex | Persistence, server functions, reactive data, HTTP endpoints |
| Authentication | Clerk | User identity and organizations |
| Agent runtime | `@convex-dev/agent` | AI agent and conversation runtime |
| Retrieval | `@convex-dev/rag` | Knowledge retrieval and vector search |
| Chat model | Groq via Vercel AI SDK | AI support responses |
| Embeddings | OpenAI | Knowledge document embeddings |
| Voice | Vapi | Voice calls and call reporting |
| Billing | Polar | Subscriptions, checkout, webhooks, prepaid credits |
| Secrets (optional) | AWS Secrets Manager | Server-side secret fallback |
| Monitoring | Sentry | Error monitoring |
| UI | Tailwind CSS, shadcn/ui components, Radix UI | Styling and accessible primitives |
| Testing | Vitest, Node.js test runner | Backend and policy tests |
| CI | GitHub Actions | Automated quality checks |

### External services

- **Clerk:** authentication, organization identity, and webhook integration.
- **Convex:** database, backend functions, and HTTP endpoints.
- **Groq:** chat model provider.
- **OpenAI:** embedding generation.
- **Polar:** subscription billing and prepaid voice-credit checkout.
- **Vapi:** voice calls and provider call reporting.
- **AWS Secrets Manager:** optional server-side secret fallback.
- **Cloudflare Workers AI:** optional destination provider for the RAG migration workflow.
- **Sentry:** error reporting and optional source-map upload.

## Plans and usage

The backend defines entitlement defaults in `packages/backend/convex/lib/entitlements.ts`. These are application limits, not published Polar prices.

| Entitlement | Free | Pro | Enterprise |
|---|---:|---:|---:|
| AI messages per usage period | 100 | 2,000 | 10,000 |
| Knowledge files | 5 | 100 | 500 |
| Voice | Not included | Included | Included |
| Organization members | 1 | 5 | 15 |

Backend policy is authoritative for plan access and usage. Polar product pricing is configured in Polar and read by the billing integration. See [Billing and usage](docs/billing-and-usage.md) for subscription periods, webhook handling, voice wallet accounting, and sandbox setup.

## Engineering checks

The GitHub Actions workflow performs frozen-lockfile installation, a dependency audit configured to fail on critical advisories, backend policy and Vitest tests, backend/widget/embed typechecks, workspace lint, build-configuration validation, and workspace builds.

Run the main checks locally:

```bash
pnpm install --frozen-lockfile
pnpm test
pnpm --dir packages/backend exec vitest run convex
pnpm exec tsc --noEmit -p packages/backend/convex/tsconfig.json
pnpm --filter web typecheck
pnpm --filter widget typecheck
pnpm --dir apps/embed exec tsc --noEmit
pnpm lint
pnpm build
```

Passing CI is useful evidence, but it is not a substitute for production security review, provider integration testing, or deployment validation.

## Documentation

- [Architecture overview](docs/architecture/overview.md) — components, boundaries, and data flows.
- [Security and tenant isolation](docs/architecture/security-and-tenancy.md) — trust boundaries and security controls.
- [Billing and usage](docs/billing-and-usage.md) — Polar, entitlements, metering, and voice wallet.
- [Implementation roadmap](docs/architecture/implementation-roadmap.md) — tracked engineering work and verification.

## Contributing

1. Inspect the feature module and its callers before changing behavior.
2. Keep changes small and focused.
3. Add or update tests for behavior and authorization.
4. Run the relevant checks listed above.
5. Review tenant isolation, secret handling, and regressions.
6. Open a pull request with a clear description and verification notes.

Do not treat a UI control, dependency, or design document as proof that a feature is complete.


## License

AgentBridge AI is proprietary software. All rights are reserved by AgentBridge AI.

See the [LICENSE](LICENSE) file for the applicable terms. No permission is granted to copy, modify, redistribute, or commercially exploit this software without prior written authorization.
