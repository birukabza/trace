<div align="center">

# 🔬 Trace

**Paste a paper. Watch an agent test its claims.**

Trace reads an arXiv paper or GitHub repo, writes a focused experiment,
runs it in an isolated sandbox, and fixes its own code when it fails.

[![Live demo](https://img.shields.io/badge/demo-trace--two--livid.vercel.app-000?style=for-the-badge&logo=vercel)](https://trace-two-livid.vercel.app)

![Next.js](https://img.shields.io/badge/Next.js-16-000?logo=nextdotjs)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/Node-24-5fa04e?logo=nodedotjs&logoColor=white)
![Supabase](https://img.shields.io/badge/Auth-Supabase-3ecf8e?logo=supabase&logoColor=white)
![CreateOS](https://img.shields.io/badge/Sandbox-CreateOS-ff6b35)
![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen)

</div>

---

## ✨ How it works

```mermaid
flowchart LR
    A[📄 Paper or repo URL] --> B[🧠 Extract testable claims]
    B --> C[✍️ Write a multi-file Python project]
    C --> D[⚙️ Run in CreateOS sandbox]
    D -->|fails or no measurements| E[🔧 Diagnose and repair]
    E --> D
    D -->|success| F[📊 Evidence report]
```

| | |
|---|---|
| 🎯 **Grounded claims** | Every claim quotes an exact excerpt from the source. |
| 🔁 **Self-repair** | Up to 3 attempts, each one learning from the last error. |
| 🔒 **Isolated runs** | Each attempt runs as a throwaway user with no network, plus memory, CPU, file and time limits. |
| 🚦 **Fair queue** | One on-demand worker by default. Users see their place in line. |
| 📥 **Exportable** | Download the protocol, code, output and limitations as a report. |

> [!NOTE]
> A successful run is **partial verification**, not proof a claim is true.

## 🏗️ Architecture

```mermaid
flowchart LR
    U((User)) --> FE["Next.js frontend<br/>Vercel"]
    FE -- auth --> SB[(Supabase)]
    FE -- proxy --> BE["Node backend<br/>Altare + SQLite"]
    BE --> RV["River LLM<br/>DeepSeek V4.1 Flash"]
    BE --> CO["CreateOS on-demand worker<br/>Python 3.13 + SciPy stack"]
```

## 🧪 What it can test

| ✅ Good fit | ❌ Out of scope |
|---|---|
| CPU experiments up to 2 minutes per attempt | GPU training |
| Optimizer, init and normalization math | Large dataset downloads |
| Reduced toy versions of experiments | Full benchmark reproduction |
| arXiv HTML or text PDFs | Scanned PDFs |

**Try it with:** [Adam](https://arxiv.org/abs/1412.6980) · [Attention Is All You Need](https://arxiv.org/abs/1706.03762) · [Layer Norm](https://arxiv.org/abs/1607.06450)

## 🚀 Quick start

You need Node 24, a [Supabase](https://supabase.com) project, a [River](https://river.ai) API key, and CreateOS sandbox access. Trace creates its own Python worker from the `devbox:1` image.

```bash
git clone https://github.com/birukabza/trace.git && cd trace
npm ci

# CreateOS credentials via Stripe Projects (writes .env)
stripe projects init
stripe projects add createos/project
stripe projects env --pull

cp .env.example .env.local   # fill in Supabase and River credentials
npm run dev                  # web on :3000, backend on :4000
```

<details>
<summary><b>🔑 Environment variables</b></summary>

| Variable | Where | What |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | both | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | both | Supabase publishable key |
| `NEXT_PUBLIC_APP_URL` | frontend | Public frontend URL |
| `TRACE_BACKEND_URL` | frontend | Backend URL (server-only) |
| `RIVER_API_KEY` | backend | River API key |
| `RIVER_MODEL` | backend | Optional River model override. Defaults to `deepseek-ai/DeepSeek-V4.1-Flash-1214` |
| `CREATEOS_SANDBOX_API_KEY` | backend | Sandbox API key. Takes precedence over the Stripe Projects key |
| `CREATEOS_PROJECT_API_KEY` | backend | CreateOS key from Stripe Projects |
| `CREATEOS_SANDBOX_ID` | backend | Optional legacy base sandbox ID, excluded from worker cleanup |
| `TRACE_SANDBOX_POOL_SIZE` | backend | Maximum concurrent workers, default `1` (range 1–5) |
| `TRACE_DATA_DIR` | backend | SQLite location, `/data` in production |
| `FRONTEND_URL` | backend | Allowed frontend origin |

In Supabase, enable email/password auth and add `http://localhost:3000/auth/callback**` as a redirect URL.

**How Trace limits idle costs**

Trace creates a worker with 2 vCPUs and 4 GiB of RAM when an experiment needs to run. Queued experiments reuse it in order. After two minutes with no work, Trace asks CreateOS to destroy the worker. The next experiment may take longer to start. Saved reports stay in SQLite. Temporary files and cached datasets disappear with the worker.

Keep the backend running so it can perform cleanup. If it stops, CreateOS has a 15-minute auto-pause fallback. [Paused sandboxes still incur storage and memory charges](https://docs.createos.sh/docs/Sandbox/SDK/Explanation/Lifecycle/). On restart, Trace resumes cleanup for workers recorded in its database.

</details>

<details>
<summary><b>☁️ Deploy</b></summary>

**Backend → Altare**

Production uses one [Docker App](https://docs.altare.gg/apps/docker) named `trace-backend` in Philadelphia. Its public health check is [trace-backend.go.altare.global/healthz](https://trace-backend.go.altare.global/healthz). The app uses `node:24-bookworm`, port `4000`, and a persistent data folder at `/data` with `TRACE_DATA_DIR=/data`. Keep that folder when changing the image.

The start command checks out a pinned GitHub commit, builds the backend as the Node user on first start, and reuses the build on restarts. Pushing to GitHub alone does not update this instance. To release a new commit, wait for active runs to finish and take a backup. Under **Settings → Image**, replace the full commit SHA in the start command and change every matching short revision in the build directory names to the new short SHA. Keep the previous command for rollback. Save and check the public health URL and the signed-in frontend.

**Alternative setup with Altare GitHub App Hosting**

1. In the [Altare console](https://console.altare.gg/), choose **Apps → New app → GitHub repository**. Use `https://github.com/birukabza/trace`, branch `main`, and the repository root. The root contains both apps, so override the detected Next.js commands.

   | [App Hosting setting](https://docs.altare.gg/apps) | Value |
   | --- | --- |
   | Runtime | Node.js 24 |
   | Install | `npm ci --include=dev` |
   | Build | `npm run build:backend` |
   | Start | `npm run start:backend` |
   | Health check | `/healthz` |

2. Run one always-on instance. Leave `PORT` to Altare. Disable pull request previews for the worker and keep its credentials in production variables only.
3. On the deployment machine, run `node scripts/altare-env.mjs` to check the required keys. To paste the variables in bulk from Windows PowerShell, run `node scripts/altare-env.mjs --copy`. This puts secrets on the clipboard. Paste only into the app's production variable editor and clear the clipboard afterward. The helper sets `FRONTEND_URL` to `https://trace-two-livid.vercel.app`. Adjust it if the frontend changes.
4. SQLite and source files default to `./data`. Confirm persistence before relying on run history across deployments. For an explicit persistent folder, build `Dockerfile.backend`, publish the image to a registry and use [Altare Docker Apps](https://docs.altare.gg/apps/docker) with port `4000` and **Data folder** `/data`.
5. Verify the app's HTTPS address returns `{"ok":true}` at `/healthz` and HTTP 401 at `/api/health` without credentials. HTTP 503 there means Supabase authentication needs configuration.

**Backend → Railway**
1. Deploy the repo with `Dockerfile.backend`.
2. Attach a volume at `/data`, keep 1 replica, health check `/healthz`.
3. Set the backend variables above, with `NODE_ENV=production`.

**Frontend → Vercel**
1. Import the repo as a Next.js project on Node 24.x.
2. Set the frontend variables, including the backend HTTPS origin as `TRACE_BACKEND_URL` in Production, then redeploy the frontend.
3. Add your Vercel domain to Supabase's Site URL and redirect URLs.

</details>

## 🛠️ Scripts

```bash
npm run dev         # frontend + backend with reload
npm test            # test suite
npm run typecheck   # TypeScript
npm run verify      # everything: types, tests, both builds
```

## 🤝 Contributing

Issues and pull requests are welcome.

1. Fork the repo and create a branch.
2. Make your change and run `npm run verify`.
3. Open a pull request describing what changed and why.

Good first areas: new source types, richer reports, and more numerical checks.

---

<div align="center">

⭐ Star the repo if Trace helped you.

</div>
