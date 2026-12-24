import { CreateosSandboxClient, type Sandbox } from "@nodeops-createos/sandbox";
import { createosKey, SANDBOX_ID, SANDBOX_URL } from "./config";
import { RESEARCH_LIMITS } from "../capabilities";
import { parseProject, validateProject } from "../project";
import { INSPECT_DATA_PY } from "./inspect-data";

// An empty CreateOS allowlist means OPEN egress. A single reserved TEST-NET
// address keeps the host policy restrictive without exposing package registries.
// This is restricted external egress, not a provider-supported deny-all token.
const EXPERIMENT_EGRESS = ["192.0.2.1:443"];
// The SDK's built-in HTTP/2 transport throws from a stream event handler when
// the service closes a stream without a status, which crashes the process and
// leaves the request hanging (SDK 0.8.2). Passing a fetch makes the SDK use
// Node's standard fetch instead, which reports such failures as normal errors.
const sandboxFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);
const CONTROL_REQUEST = { timeoutMs: 30_000, retry: false } as const;
const CONTROL_WAIT = { timeoutMs: 180_000, request: { timeoutMs: 10_000, retry: false } } as const;

export interface ExperimentSandboxMetadata {
  id: string;
  forkedFrom: string;
  egressRestricted: boolean;
}

export interface ExperimentSandboxSession {
  id: string;
  egressRestricted: boolean;
  pause(): Promise<void>;
  resume(): Promise<void>;
}

function sandboxClient() {
  const key = createosKey();
  if (!key) throw new Error("The sandbox is not configured on the server.");
  return new CreateosSandboxClient({ apiKey: key, baseUrl: SANDBOX_URL, fetch: sandboxFetch, timeoutMs: 30_000, retry: false });
}

async function pauseWorkspace(box: Sandbox): Promise<void> {
  // Deliberately independent of the run's AbortSignal: cancellation must still
  // stop compute, including when setup failed before a session was returned.
  await box.refresh(CONTROL_REQUEST);
  if (box.status === "forking") await box.waitUntilPaused(CONTROL_WAIT);
  if (box.status === "resuming" || box.status === "creating") await box.waitUntilRunning(CONTROL_WAIT);
  if (box.status === "running") await box.pause(CONTROL_REQUEST);
  if (box.status === "pausing") await box.waitUntilPaused(CONTROL_WAIT);
  if (box.status !== "paused") throw new Error(`Could not pause experiment workspace ${box.id}: ${box.status}.`);
}

export async function pauseExperimentSandbox(id: string): Promise<void> {
  if (id === SANDBOX_ID) throw new Error("Recovery cannot pause the base workspace.");
  const box = await sandboxClient().getSandbox(id, CONTROL_REQUEST);
  await pauseWorkspace(box);
}

export function isSandboxQuotaError(error: unknown): boolean {
  return error instanceof Error && "statusCode" in error && error.statusCode === 429 && /sandbox concurrent quota reached/i.test(error.message);
}

export async function releaseExperimentSandbox(id: string, forkedFrom: string): Promise<void> {
  if (id === SANDBOX_ID || forkedFrom !== SANDBOX_ID) throw new Error("Only this app’s experiment forks can be released.");
  const box = await sandboxClient().getSandbox(id, CONTROL_REQUEST);
  if (box.status === "destroyed") return;
  if (box.status !== "paused" || box.data.forked_from !== forkedFrom || !box.data.envs?.includes("TRACE_EXPERIMENT_ID")) throw new Error("The old workspace could not be confirmed as a paused Trace experiment fork.");
  await box.destroy(CONTROL_REQUEST);
  await box.waitUntilDestroyed(CONTROL_WAIT);
}

async function resumeWorkspace(box: Sandbox, signal?: AbortSignal): Promise<void> {
  const request = { ...CONTROL_REQUEST, signal };
  const wait = { ...CONTROL_WAIT, signal };
  await box.refresh(request);
  if (box.status === "forking" || box.status === "pausing") await box.waitUntilPaused(wait);
  if (box.status === "paused" || box.status === "error") await box.resume(request);
  if (box.status !== "running") await box.waitUntilRunning(wait);
}

export async function createExperimentSandbox(
  runId: string,
  signal: AbortSignal,
  onCreated: (metadata: ExperimentSandboxMetadata) => void | Promise<void>,
  onProgress: (message: string) => void | Promise<void> = () => {},
): Promise<ExperimentSandboxSession> {
  const client = sandboxClient();
  const request = { ...CONTROL_REQUEST, signal };
  const wait = { ...CONTROL_WAIT, signal };
  await onProgress("Connecting to the sandbox.");
  const base = await client.getSandbox(SANDBOX_ID, request);
  const restoreBase = base.status === "running" || base.status === "resuming";
  let child: Sandbox | undefined;

  try {
    await onProgress("Preparing the base workspace for an isolated fork.");
    if (base.status === "resuming") await base.waitUntilRunning(wait);
    if (base.status === "running") await base.pause(request);
    if (base.status !== "paused") await base.waitUntilPaused(wait);
    await onProgress("Creating an isolated copy of the workspace.");
    child = await base.fork({
      start_paused: true,
      ingress_enabled: false,
      egress: EXPERIMENT_EGRESS,
      // A nonempty map replaces inherited declared environment variables.
      // The base snapshot itself must contain no credentials or secret files.
      envs: { TRACE_EXPERIMENT_ID: runId },
    }, request);
    // Persist before polling: a crash or cancellation must leave an identity
    // that recovery can find. Never blindly retry an ambiguous fork request.
    await onCreated({ id: child.id, forkedFrom: base.id, egressRestricted: false });
    await onProgress("The fork was created. Waiting for its Python runtime to be ready.");
    await child.waitUntilPaused(wait);

    await onProgress("Starting the experiment workspace.");
    await resumeWorkspace(child, signal);
    await child.setAutoPause(300, request);
    await onProgress("Checking the experiment workspace’s network restrictions.");
    const policy = await child.getEgress(request);
    if (policy.egress.length !== EXPERIMENT_EGRESS.length ||
      !EXPERIMENT_EGRESS.every(rule => policy.egress.includes(rule))) {
      throw new Error("The experiment workspace network policy could not be verified. No experiment was executed.");
    }
    await onCreated({ id: child.id, forkedFrom: base.id, egressRestricted: true });
    const sessionBox = child;
    return {
      id: child.id,
      egressRestricted: true,
      pause: async () => {
        try { await pauseWorkspace(sessionBox); }
        finally { if (restoreBase) await resumeWorkspace(base); }
      },
      resume: () => resumeWorkspace(sessionBox, signal),
    };
  } catch (error) {
    try { if (child) {
      try { await pauseWorkspace(child); }
      catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Experiment setup failed and its workspace could not be confirmed paused.");
      }
    } } finally { if (restoreBase) await resumeWorkspace(base); }
    throw error;
  }
}

export function numericalRunner(code: string): string {
  const encoded = Buffer.from(code, "utf8").toString("base64");
  return `import ast, base64, builtins, sys, resource, signal
resource.setrlimit(resource.RLIMIT_CPU, (55, 56))
resource.setrlimit(resource.RLIMIT_AS, (3 * 1024**3, 3 * 1024**3))
signal.alarm(60)
code = base64.b64decode('${encoded}').decode('utf8')
tree = ast.parse(code)
modules = {'numpy', 'math', 'statistics', 'random', 'json', 'itertools', 'collections', 'functools', 'decimal', 'fractions', 'time'}
attributes = set('array asarray arange linspace zeros ones empty full eye identity zeros_like ones_like empty_like copy reshape shape ndim size dtype astype flatten ravel transpose T dot matmul einsum sum mean std var min max argmin argmax abs absolute sqrt square power exp log log2 log10 sin cos tan pi e inf nan isfinite isnan all any allclose isclose clip maximum minimum where select stack vstack hstack column_stack concatenate split array_split take repeat tile broadcast_to unique sort argsort cumsum cumprod diff round floor ceil sign prod median percentile quantile count_nonzero nonzero norm linalg random default_rng normal uniform integers choice permutation shuffle seed RandomState Random multivariate_normal binomial poisson exponential randint random_sample randn rand Generator default_rng standard_normal set_printoptions tolist item append extend insert pop remove keys values items get update setdefault dumps loads Counter defaultdict deque combinations product permutations islice reduce partial factorial comb gamma erf log1p expm1 copysign dist hypot fsum isinf isfinite median mean stdev pstdev variance pvariance perf_counter time sleep Decimal Fraction getcontext precision dtype float64 float32 int64 int32 bool_ integer floating number ndarray bool float int real imag nbytes newaxis finfo eps bincount divide multiply add subtract true_divide outer inner trace diag diagonal solve svd eig eigh det inv lstsq qr cholesky cov corrcoef meshgrid histogram histogram2d unravel_index put_along_axis take_along_axis flat vectorize'.split())
for node in ast.walk(tree):
    if isinstance(node, ast.Import):
        if any(n.name not in modules for n in node.names): raise ValueError('Only approved numerical modules are allowed')
    if isinstance(node, ast.ImportFrom):
        if node.module not in modules or node.level or any(n.name not in attributes or n.name == '*' for n in node.names): raise ValueError('Import is outside the numerical policy')
    if isinstance(node, ast.Attribute) and node.attr not in attributes: raise ValueError('Attribute outside numerical policy: ' + node.attr)
    if isinstance(node, ast.Name) and node.id.startswith('__') and node.id != '__name__': raise ValueError('Private names are not allowed')
    if isinstance(node, (ast.ClassDef, ast.Global, ast.Nonlocal)): raise ValueError('This syntax is outside the numerical policy')
safe_names = 'abs all any bool dict enumerate filter float int isinstance issubclass len list map max min next object pow print range reversed round set slice sorted str sum tuple zip Exception ValueError TypeError RuntimeError AssertionError IndexError KeyError StopIteration NotImplementedError ArithmeticError ZeroDivisionError'.split()
safe = {name: getattr(builtins, name) for name in safe_names}
def safe_import(name, globals=None, locals=None, fromlist=(), level=0):
    if (name not in modules and name != 'numpy._core._methods') or level: raise ImportError('Module is not allowed: ' + name)
    return builtins.__import__(name, globals, locals, fromlist, level)
safe['__import__'] = safe_import
class LimitedOutput:
    def __init__(self, target): self.target, self.remaining = target, 32000
    def write(self, value):
        if self.remaining <= 0: raise RuntimeError('Output limit reached')
        value = value[:self.remaining]
        self.remaining -= len(value)
        return self.target.write(value)
    def flush(self): self.target.flush()
sys.stdout = LimitedOutput(sys.stdout)
sys.stderr = LimitedOutput(sys.stderr)
exec(compile(tree, '<approved-experiment>', 'exec'), {'__builtins__': safe, '__name__': '__main__'})
`;
}

export async function executeNumerical(code: string, runId: string, attempt: number, signal: AbortSignal, sandboxId = SANDBOX_ID) {
  const key = createosKey();
  if (!key) throw new Error("The sandbox is not configured on the server.");
  const client = new CreateosSandboxClient({ apiKey: key, baseUrl: SANDBOX_URL, fetch: sandboxFetch, timeoutMs: 75_000, retry: false });
  const box = await client.getSandbox(sandboxId, { signal, timeoutMs: 15_000 });
  if (box.status !== "running") throw new Error("The sandbox is not running. Retry the investigation in a moment.");
  const path = `/tmp/repro-${runId}-${attempt}.py`;
  await box.files.upload(path, numericalRunner(code), { signal, timeoutMs: 15_000 });
  const started = Date.now();
  let confirmedFinished = false;
  try {
    const { result } = await box.runCommand("env", ["-i", "PATH=/usr/local/bin:/usr/bin:/bin", "OPENBLAS_NUM_THREADS=1", "OMP_NUM_THREADS=1", "timeout", "--signal=TERM", "--kill-after=3", "60", "python3", "-I", path], { signal, timeoutMs: 70_000 });
    confirmedFinished = true;
    return { stdout: result.stdout.slice(0, 32_000), stderr: (result.error ? `${result.stderr}\nSandbox agent error: ${result.error}` : result.stderr).slice(0, 32_000), exitCode: result.error ? -1 : result.exit_code, durationMs: Date.now() - started };
  } finally {
    if (!confirmedFinished) await holdExecutionLease(started);
  }
}

export async function holdExecutionLease(started: number, now = Date.now(), wait = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds)), deadlineMs = 65_000) {
  // Aborting HTTP does not confirm that the remote process stopped. Keep this sandbox's queue leased until its process deadline.
  const remaining = Math.max(0, started + deadlineMs - now);
  if (remaining) await wait(remaining);
}

// ---------------------------------------------------------------------------
// Shared workers are provisioned on demand and reused until the pool is idle.
// Each run writes only its own /tmp/repro-<run>-<attempt>.py file, and the
// numerical policy forbids file and process access, so runs cannot read or
// change each other's data.
// ---------------------------------------------------------------------------

export const POOL_SIZE = Math.min(5, Math.max(1, Math.floor(Number(process.env.TRACE_SANDBOX_POOL_SIZE) || 1)));
const poolMarker = (slot: number) => `TRACE_POOL_SLOT_${slot}`;
const SANDBOX_SHAPE = process.env.TRACE_SANDBOX_SHAPE || "s-2vcpu-4gb";
const SANDBOX_ROOTFS = process.env.TRACE_SANDBOX_ROOTFS || "devbox:1";
const LIVE_STATUSES = new Set(["creating", "forking", "running", "resuming", "pausing", "paused"]);

// Only operate on the ID in this backend's database. Other deployments can
// share a CreateOS account and use the same slot numbers.
async function savedSandbox(client: CreateosSandboxClient, slot: number, id: string, signal?: AbortSignal) {
  if (id === SANDBOX_ID) throw new Error("The base sandbox cannot be a pool worker.");
  let box: Sandbox;
  try { box = await client.getSandbox(id, { ...CONTROL_REQUEST, signal }); }
  catch (error) {
    if (error instanceof Error && "statusCode" in error && error.statusCode === 404) return;
    throw error;
  }
  if (box.status === "destroyed") return;
  if (box.id !== id || !box.data.envs?.includes(poolMarker(slot))) throw new Error("Unable to verify sandbox ownership.");
  if (box.status === "destroying") {
    await box.waitUntilDestroyed({ ...CONTROL_WAIT, signal });
    return;
  }
  return box;
}

export async function destroyPoolSandbox(slot: number, id: string) {
  const box = await savedSandbox(sandboxClient(), slot, id);
  if (!box) return;
  await box.destroy(CONTROL_REQUEST);
  await box.waitUntilDestroyed(CONTROL_WAIT);
}

/** Destroys per-run forks left by the previous one-fork-per-run design. They hold CreateOS capacity the pool needs. */
export async function releaseLegacyForks(signal: AbortSignal): Promise<number> {
  const client = sandboxClient();
  const request = { ...CONTROL_REQUEST, signal };
  const boxes = await client.listSandboxes(request);
  let released = 0;
  for (const box of boxes) {
    if (box.id === SANDBOX_ID || !LIVE_STATUSES.has(box.status) || box.data.forked_from !== SANDBOX_ID) continue;
    if (!box.data.envs?.includes("TRACE_EXPERIMENT_ID")) continue;
    await box.destroy(request);
    await box.waitUntilDestroyed({ ...CONTROL_WAIT, signal });
    released++;
  }
  return released;
}

/**
 * Creates a fresh shared sandbox from the stock image, which already ships
 * Python 3.13 with numpy, scipy, scikit-learn, pandas, numba and friends.
 * Creating is fast and does not depend on restoring a paused snapshot.
 */
async function createPoolSandbox(client: CreateosSandboxClient, slot: number, signal: AbortSignal, onProgress: (message: string) => void | Promise<void>): Promise<Sandbox> {
  await onProgress(`Creating a fresh shared sandbox ${slot}.`);
  // Once submitted, finish receiving the ID even if the run is cancelled.
  const create = () => {
    signal.throwIfAborted();
    return client.createSandbox({
      shape: SANDBOX_SHAPE, rootfs: SANDBOX_ROOTFS, ingress_enabled: false, egress: EXPERIMENT_EGRESS,
      envs: { [poolMarker(slot)]: "1" }, auto_pause_after_seconds: BACKUP_PAUSE_SECONDS, disk_mib: 40_960,
    }, CONTROL_REQUEST);
  };
  try { return await create(); }
  catch (error) {
    if (!isSandboxQuotaError(error)) throw error;
    await onProgress("Sandbox capacity is full. Releasing old workspaces.");
    if (!(await releaseLegacyForks(signal))) throw new Error("Sandbox capacity is full right now. Try again in a few minutes.");
    return create();
  }
}

/** Raised when no shared sandbox can be started; the message is shown to users. */
export class SandboxUnavailableError extends Error {
  constructor() { super("The sandbox did not start, so the experiment could not run. Your experiment is saved. Press \"Run it again\" in a minute."); }
}

const START_TIMEOUT_MS = 100_000;
// Crash fallback only. The pool destroys idle workers after two minutes.
// A provider pause during a long command or repair would interrupt active work.
const BACKUP_PAUSE_SECONDS = 900;

/**
 * Wakes a sandbox and reports whether it reached "running". CreateOS can accept
 * a resume, show "resuming", then silently fall back to "paused"; the SDK's own
 * wait would then hang until its timeout. Detect that and give up early.
 */
export async function startSandbox(box: Sandbox, signal: AbortSignal, pollMs = 2_000): Promise<boolean> {
  const request = { ...CONTROL_REQUEST, signal };
  const deadline = Date.now() + START_TIMEOUT_MS;
  const status = (): string => box.status;
  let resumed = false;
  await box.refresh(request);
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const current = status();
    if (current === "running") return true;
    if (["error", "failed", "destroyed", "destroying"].includes(current)) return false;
    if (current === "paused") {
      if (resumed) return false; // It fell back to paused after a resume attempt.
      try { await box.resume(request); } catch { return false; }
      resumed = true;
    }
    // "creating", "resuming", "forking" and "pausing" settle on their own; keep polling.
    await new Promise(resolve => setTimeout(resolve, pollMs));
    await box.refresh(request);
  }
  return false;
}

async function retireSandbox(box: Sandbox) {
  try { await box.destroy(CONTROL_REQUEST); await box.waitUntilDestroyed(CONTROL_WAIT); } catch { /* Best effort. */ }
}

/** Returns a running, egress-verified pool sandbox for the slot, creating or replacing it if needed. */
export async function preparePoolSandbox(slot: number, knownId: string | undefined, signal: AbortSignal, onProgress: (message: string) => void | Promise<void>, remember: (id: string) => void): Promise<{ id: string; forkedFrom: string }> {
  const client = sandboxClient();
  const request = { ...CONTROL_REQUEST, signal };
  const createWorker = async () => {
    const worker = await createPoolSandbox(client, slot, signal, onProgress);
    try { remember(worker.id); }
    catch (error) { await retireSandbox(worker); throw error; }
    return worker;
  };
  const saved = knownId && await savedSandbox(client, slot, knownId, signal);
  let box = saved || await createWorker();
  await onProgress(`Starting shared sandbox ${slot}.`);
  if (!await startSandbox(box, signal)) {
    // A sandbox that will not wake is replaced automatically with a fresh copy.
    await onProgress(`Shared sandbox ${slot} did not start. Replacing it with a fresh one.`);
    await destroyPoolSandbox(slot, box.id);
    box = await createWorker();
    await onProgress(`Starting the new shared sandbox ${slot}.`);
    if (!await startSandbox(box, signal)) { await retireSandbox(box); throw new SandboxUnavailableError(); }
  }
  if (box.data.auto_pause_after_seconds !== BACKUP_PAUSE_SECONDS) await box.setAutoPause(BACKUP_PAUSE_SECONDS, request);
  const policy = await box.getEgress(request);
  if (policy.egress.length !== EXPERIMENT_EGRESS.length || !EXPERIMENT_EGRESS.every(rule => policy.egress.includes(rule))) {
    throw new Error("The shared sandbox network policy could not be verified. No experiment was executed.");
  }
  return { id: box.id, forkedFrom: SANDBOX_ID };
}

/** Removes a finished run's script files. Best effort; files are tiny and uniquely named. */
export async function cleanupRunFiles(sandboxId: string, runId: string): Promise<void> {
  const key = createosKey();
  if (!key || !/^[0-9a-f-]{36}$/.test(runId)) return;
  const client = new CreateosSandboxClient({ apiKey: key, baseUrl: SANDBOX_URL, fetch: sandboxFetch, timeoutMs: 20_000, retry: false });
  const box = await client.getSandbox(sandboxId, CONTROL_REQUEST);
  if (box.status !== "running") return;
  await box.runCommand("sh", ["-c", `rm -f /tmp/repro-${runId}-*.py; rm -rf /tmp/trace-runs/${runId}`], { timeoutMs: 15_000 });
}

/** Makes sure a pool sandbox is running before an attempt; auto-pause may have stopped it during a repair. */
export async function ensurePoolSandboxRunning(id: string, signal: AbortSignal): Promise<void> {
  const box = await sandboxClient().getSandbox(id, { ...CONTROL_REQUEST, signal });
  if (!await startSandbox(box, signal)) throw new SandboxUnavailableError();
}

/** Maps low-level sandbox failures to a message people can act on. */
export function friendlySandboxError(message: string): string {
  if (/waiting for the expected state|sandbox is (not running|paused)|expected (paused|running)/i.test(message)) return new SandboxUnavailableError().message;
  return message;
}

// ---------------------------------------------------------------------------
// Project executor. Each attempt runs as a fresh random unprivileged user in
// its own private folder, with memory, CPU, file-size and process limits, no
// network (sandbox egress is restricted) and a wall-clock timeout. Any process
// it leaves behind is killed afterwards. This replaces the old allow-list
// runner, so experiments can use scipy, scikit-learn, pandas, numba and their
// own modules while staying isolated from other runs and from the system.
// ---------------------------------------------------------------------------

const RUNS_ROOT = "/tmp/trace-runs";
const PYTHON_RECORD = "/var/lib/trace-python";
const SPLIT = "__TRACE_EXIT__";
// The image installs Python 3.13 and its packages under root's home, which
// other users cannot read. Once per sandbox, open only that install (and
// traverse-only access to its parent folders) and record its interpreter.
const EXPOSE_PYTHON = `[ -s ${PYTHON_RECORD} ] || { PREFIX=$(python3 -c 'import sys; print(sys.prefix)') && d="$PREFIX" && while [ "$d" != "/" ]; do chmod o+x "$d"; d=$(dirname "$d"); done && chmod -R o+rX "$PREFIX" && python3 -c 'import os, sys; print(os.path.realpath(sys.executable))' > ${PYTHON_RECORD}.tmp && mv ${PYTHON_RECORD}.tmp ${PYTHON_RECORD}; }`;

function shellQuote(value: string) { return `'${value.replaceAll("'", `'"'"'`)}'`; }

export async function executeProject(bundle: string, runId: string, attempt: number, signal: AbortSignal, sandboxId: string, dataLinks: { link: string; target: string }[] = []) {
  const key = createosKey();
  if (!key) throw new Error("The sandbox is not configured on the server.");
  if (!/^[0-9a-f-]{36}$/.test(runId)) throw new Error("Invalid run identifier.");
  const files = parseProject(bundle);
  const problem = validateProject(files);
  if (problem) return { stdout: "", stderr: `Project rejected before execution: ${problem}`, exitCode: 2, durationMs: 0 };

  const seconds = RESEARCH_LIMITS.executionSeconds;
  const client = new CreateosSandboxClient({ apiKey: key, baseUrl: SANDBOX_URL, fetch: sandboxFetch, timeoutMs: (seconds + 40) * 1000, retry: false });
  const box = await client.getSandbox(sandboxId, { signal, timeoutMs: 15_000 });
  if (box.status !== "running") throw new Error("The sandbox is not running. Retry the investigation in a moment.");

  const uid = 20_000 + Math.floor(Math.random() * 40_000);
  const directory = `${RUNS_ROOT}/${runId}/a${attempt}`;
  const prepare = [
    EXPOSE_PYTHON,
    `mkdir -p ${RUNS_ROOT} && chmod 711 ${RUNS_ROOT}`,
    `rm -rf ${shellQuote(directory)} && mkdir -p ${shellQuote(directory)}`,
    ...[...new Set(files.map(file => file.path.split("/").slice(0, -1).join("/")).filter(Boolean))].map(folder => `mkdir -p ${shellQuote(`${directory}/${folder}`)}`),
    // Fetched datasets are linked read-only into the project folder under data/.
    ...dataLinks.filter(item => /^data\/[A-Za-z0-9_./-]+$/.test(item.link) && !item.link.includes("..") && item.target.startsWith(`${DATA_ROOT}/`)).map(item => `mkdir -p ${shellQuote(`${directory}/${item.link.split("/").slice(0, -1).join("/")}`)} && ln -sfn ${shellQuote(item.target)} ${shellQuote(`${directory}/${item.link}`)}`),
  ].join(" && ");
  await box.runCommand("sh", ["-c", prepare], { signal, timeoutMs: 120_000 });
  for (const file of files) await box.files.upload(`${directory}/${file.path}`, file.content, { signal, timeoutMs: 20_000 });

  const limits = [
    "--as=3221225472",          // 3 GB address space per process
    "--fsize=268435456",        // 256 MB per written file
    "--nproc=128",              // processes for this user (no fork bombs)
    "--nofile=512",
    `--cpu=${seconds * 2 + 10}`, // CPU seconds across both cores
  ].join(" ");
  const environment = [
    "PATH=/usr/local/bin:/usr/bin:/bin", `HOME=${directory}`, "MPLBACKEND=Agg", "PYTHONDONTWRITEBYTECODE=1", "PYTHONUNBUFFERED=1",
    "OPENBLAS_NUM_THREADS=2", "OMP_NUM_THREADS=2", "MKL_NUM_THREADS=2", "NUMBA_NUM_THREADS=2", `NUMBA_CACHE_DIR=${directory}/.numba`, `MPLCONFIGDIR=${directory}/.matplotlib`,
  ].map(shellQuote).join(" ");
  const script = [
    `cd ${shellQuote(directory)}`,
    `chown -hR ${uid}:${uid} . && chmod 700 .`,
    `PY=$(cat ${PYTHON_RECORD} 2>/dev/null); [ -x "$PY" ] || PY=python3`,
    `prlimit ${limits} -- setpriv --reuid=${uid} --regid=${uid} --clear-groups --no-new-privs -- timeout --signal=TERM --kill-after=5 ${seconds} env -i ${environment} "$PY" -E -s -u -B -W ignore::FutureWarning -W ignore::DeprecationWarning main.py > .stdout 2> .stderr`,
    "code=$?",
    `pkill -KILL -u ${uid} 2>/dev/null`,
    // Long output keeps its beginning and its complete last line, where the
    // metrics JSON is printed, so measurements are never cut in half.
    `if [ "$(wc -c < .stdout)" -gt 40000 ]; then head -c 24000 .stdout; printf '\\n... output truncated ...\\n'; tail -n 1 .stdout | head -c 60000; else cat .stdout; fi`,
    `printf '\\n${SPLIT}%s\\n' "$code"`,
    "head -c 20000 .stderr >&2",
    "exit 0",
  ].join("; ");

  const started = Date.now();
  let confirmedFinished = false;
  try {
    const { result } = await box.runCommand("sh", ["-c", script], { signal, timeoutMs: (seconds + 30) * 1000 });
    confirmedFinished = true;
    const marker = result.stdout.lastIndexOf(`\n${SPLIT}`);
    const stdout = marker >= 0 ? result.stdout.slice(0, marker) : result.stdout;
    const exit = marker >= 0 ? Number(result.stdout.slice(marker + SPLIT.length + 1).trim()) : -1;
    const timedOut = exit === 124 || exit === 137;
    const stderr = [result.stderr, timedOut ? `\nThe program was stopped after the ${seconds}-second limit.` : "", result.error ? `\nSandbox agent error: ${result.error}` : ""].join("").slice(0, 32_000);
    return { stdout: stdout.slice(0, 90_000), stderr, exitCode: result.error ? -1 : Number.isFinite(exit) ? exit : -1, durationMs: Date.now() - started };
  } finally {
    if (!confirmedFinished) await holdExecutionLease(started, Date.now(), undefined, (seconds + 10) * 1000);
  }
}

// ---------------------------------------------------------------------------
// Dataset fetch. Trusted code, never the experiment, downloads chosen files.
// Egress opens only to the exact download hosts and is restored and verified
// before any experiment code runs. Files are cached per sandbox by URL.
// ---------------------------------------------------------------------------

export const DATA_ROOT = "/var/cache/trace-data";
const DATA_UID = 19_999;

export type FetchFile = { key: string; url: string; filename: string; link: string; maxBytes: number };
export type FetchedFile = { key: string; ok: boolean; bytes: number; sha256?: string; error?: string; extracted?: boolean; fileCount?: number; listing: string[]; previews: { path: string; text: string }[]; target: string; extractedTarget?: string };

export async function fetchDatasets(sandboxId: string, files: FetchFile[], signal: AbortSignal, onProgress?: (bytes: number) => void): Promise<FetchedFile[]> {
  if (!files.length) return [];
  const box = await sandboxClient().getSandbox(sandboxId, { ...CONTROL_REQUEST, signal });
  if (box.status !== "running") throw new SandboxUnavailableError();
  for (const file of files) {
    if (!/^[a-f0-9]{20}$/.test(file.key) || !/^[A-Za-z0-9._-]{1,120}$/.test(file.filename) || !/^https:\/\//.test(file.url)) throw new Error("A dataset file was rejected before download.");
  }
  const hosts = [...new Set(files.map(file => new URL(file.url).hostname))];
  const downloads = files.map(file => {
    const folder = `${DATA_ROOT}/${file.key}`;
    const path = `${folder}/${file.filename}`;
    return `if [ -f ${folder}/.complete ]; then echo "cached ${file.key}"; else rm -rf ${folder} && mkdir -p ${folder} && curl -fsSL --proto =https --tlsv1.2 --max-filesize ${file.maxBytes} --retry 2 --connect-timeout 20 -m 900 -A TraceResearchAgent -o ${shellQuote(path)} ${shellQuote(file.url)} && sha256sum ${shellQuote(path)} | cut -d' ' -f1 > ${folder}/.sha256 && touch ${folder}/.complete && echo "fetched ${file.key}" || echo "failed ${file.key} $?"; fi`;
  });
  let log = "";
  try {
    await box.setEgress(hosts.map(host => `${host}:443`), { ...CONTROL_REQUEST, signal });
    const download = box.runCommand("sh", ["-c", [`mkdir -p ${DATA_ROOT} && chmod 755 ${DATA_ROOT}`, ...downloads].join("; ")], { signal, timeoutMs: 20 * 60_000 });
    // Report the downloaded size every few seconds so people can see progress.
    let finished = false;
    const watcher = (async () => {
      if (!onProgress) return;
      const folders = files.map(file => shellQuote(`${DATA_ROOT}/${file.key}`)).join(" ");
      while (!finished && !signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 4_000));
        if (finished) break;
        try {
          const { result } = await box.runCommand("sh", ["-c", `du -scb ${folders} 2>/dev/null | tail -1 | cut -f1`], { signal, timeoutMs: 10_000 });
          const bytes = Number(result.stdout.trim());
          if (Number.isFinite(bytes)) onProgress(bytes);
        } catch { /* Progress is best effort. */ }
      }
    })();
    try {
      const { result } = await download;
      log = result.stdout + result.stderr;
    } finally { finished = true; await watcher.catch(() => {}); }
  } finally {
    // Always lock the network again; refuse to continue if that cannot be confirmed.
    await box.setEgress(EXPERIMENT_EGRESS, CONTROL_REQUEST);
    const policy = await box.getEgress(CONTROL_REQUEST);
    if (policy.egress.length !== EXPERIMENT_EGRESS.length || !EXPERIMENT_EGRESS.every(rule => policy.egress.includes(rule))) {
      await retireSandbox(box);
      throw new Error("The sandbox network could not be locked again after downloading data. No experiment was executed.");
    }
  }

  const ready = files.filter(file => log.includes(`fetched ${file.key}`) || log.includes(`cached ${file.key}`));
  const failed = files.filter(file => !ready.includes(file));
  let inspected: any[] = [];
  if (ready.length) {
    const entries = ready.map(file => ({ key: file.key, dir: `${DATA_ROOT}/${file.key}`, filename: file.filename }));
    await box.files.upload("/var/lib/trace-inspect.py", INSPECT_DATA_PY, { signal, timeoutMs: 20_000 });
    const owned = ready.map(file => `${DATA_ROOT}/${file.key}`).map(shellQuote).join(" ");
    const script = [
      EXPOSE_PYTHON,
      "chmod 644 /var/lib/trace-inspect.py",
      `chown -hR ${DATA_UID}:${DATA_UID} ${owned}`,
      `PY=$(cat ${PYTHON_RECORD} 2>/dev/null); [ -x "$PY" ] || PY=python3`,
      `prlimit --as=3221225472 --fsize=6442450944 --nproc=64 -- setpriv --reuid=${DATA_UID} --regid=${DATA_UID} --clear-groups --no-new-privs -- timeout 600 env -i PATH=/usr/local/bin:/usr/bin:/bin HOME=/tmp "$PY" -E -s /var/lib/trace-inspect.py ${shellQuote(JSON.stringify(entries))}`,
      "code=$?",
      `pkill -KILL -u ${DATA_UID} 2>/dev/null; chmod -R a+rX ${owned}`,
      "exit $code",
    ].join("; ");
    const { result } = await box.runCommand("sh", ["-c", script], { signal, timeoutMs: 12 * 60_000 });
    try { inspected = JSON.parse(result.stdout.trim().split("\n").at(-1) || "[]"); } catch { inspected = []; }
    const sums = await box.runCommand("sh", ["-c", ready.map(file => `printf '%s %s\\n' ${file.key} "$(cat ${DATA_ROOT}/${file.key}/.sha256 2>/dev/null)"`).join("; ")], { signal, timeoutMs: 20_000 });
    for (const line of sums.result.stdout.split("\n")) {
      const [key, sha] = line.trim().split(" ");
      const item = inspected.find(entry => entry.key === key);
      if (item && sha) item.sha256 = sha;
    }
  }
  return files.map(file => {
    const item = inspected.find(entry => entry.key === file.key);
    const target = `${DATA_ROOT}/${file.key}/${file.filename}`;
    if (failed.includes(file) || !item) return { key: file.key, ok: false, bytes: 0, error: failed.includes(file) ? "download failed" : "could not be inspected", listing: [], previews: [], target };
    return { key: file.key, ok: true, bytes: item.bytes, sha256: item.sha256, error: item.error, extracted: item.extracted, fileCount: item.fileCount, listing: item.listing ?? [], previews: item.previews ?? [], target, extractedTarget: item.extracted ? `${DATA_ROOT}/${file.key}/extracted` : undefined };
  });
}
