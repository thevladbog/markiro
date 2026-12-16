// A terminal, independently reviewed handoff for the interrupted, publisher-only
// rollout. There is deliberately no resume/retry or general lock reclamation API.
import { link, lstat, readFile, readdir, readlink, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { canonical, digest, ensure, hash, keys } from "../backup/schemas.mjs";
import { hashArchive } from "../backup/files.mjs";
import { readProtectedEnv } from "../preflight.mjs";
import {
  assertNoCatalogPeers,
  verifyUpgradeDispatch,
  RECONCILE_EDGE_PHASE,
} from "../upgrade-dispatch.mjs";
import { readVerifiedBackup } from "./backup-gate.mjs";
import { verifyAdmission, verifyPlatformSmoke } from "./command.mjs";
import {
  assertPrivateFileSync,
  createPrivateDirectory,
  inventoryDocumentOptions,
  readPrivateFile,
  syncPrivateDirectory,
  writePrivateFile,
} from "./files.mjs";
import { extractProductMigrationProof } from "./forward-product.mjs";
import { observeHealthyForwardCatalogCustody } from "./healthy-forward-backup.mjs";
import { createHealthyForwardCandidateObserver } from "./healthy-forward-candidate.mjs";
import { verifyHealthyForwardPreflight } from "./healthy-forward-preflight.mjs";
import { validateHealthyForwardRolloutOperation } from "./healthy-forward-rollout-runtime.mjs";
import { createDockerCommand } from "./observe.mjs";
import { runHostArchiveProcess, runHostProcess } from "./process.mjs";
import { validateIdentity } from "./state-validation.mjs";

// SHA-256 of the canonical private binding observed after run 49829167269.
// The binding includes the old operation and journal bytes plus lock content,
// device, inode and mtime. A new lock or even a different incident is rejected.
const incident = "8063057d8b3b7fa25cf03515321c75f04ed2c640dc64605fbdbbab408c4c0cc5";
const same = (a, b) => ensure(canonical(a) === canonical(b));
const document = (value) => Buffer.from(JSON.stringify(value) + "\n");
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
const journal = (id) => "healthy-forward-rollouts/" + id;

async function verifyLock(root, binding, links = 1) {
  const file = join(root, ".deploy.lock");
  if (links === 1) assertPrivateFileSync(file);
  const stat = await lstat(file, { bigint: true });
  ensure(
    stat.isFile() &&
      stat.nlink === BigInt(links) &&
      stat.uid === BigInt(process.getuid()) &&
      (stat.mode & 0o7777n) === 0o600n &&
      stat.size === 37n,
  );
  ensure(
    String(stat.dev) === binding.dev &&
      String(stat.ino) === binding.ino &&
      String(stat.mtimeNs) === binding.mtimeNs,
  );
  const bytes = await readFile(file);
  ensure(
    digest(bytes) === binding.lockSha256 &&
      uuid(bytes.toString().slice(0, -1)) &&
      bytes.at(-1) === 10,
  );
}

// Linux production hosts retain the descriptor while an executor owns the lock.
// A disappearing process is harmless. An unreadable descriptor is not.
async function assertNoOwner(root) {
  ensure(process.platform === "linux");
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/u.test(pid)) continue;
    const dir = join("/proc", pid, "fd");
    try {
      for (const fd of await readdir(dir)) {
        try {
          ensure((await readlink(join(dir, fd))) !== join(root, ".deploy.lock"));
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
}

export async function verifyEdgeInterruption(root, binding) {
  keys(binding, [
    "operationId",
    "operationSha256",
    "stateSha256",
    "lockSha256",
    "dev",
    "ino",
    "mtimeNs",
  ]);
  const { operationId, operationSha256, stateSha256 } = binding;
  ensure(uuid(operationId) && hash(operationSha256) && hash(stateSha256));
  await verifyLock(root, binding);
  const directory = journal(operationId);
  const bytes = await readPrivateFile(root, directory + "/state.json");
  const state = JSON.parse(bytes);
  ensure(bytes.equals(document(state)) && digest(bytes) === stateSha256);
  keys(state, [
    "version",
    "kind",
    "operationId",
    "operationSha256",
    "predecessorOperationId",
    "predecessorIndexSha256",
    "phase",
    "sequence",
    "backupProofSha256",
    "api",
  ]);
  ensure(
    state.version === 1 &&
      state.kind === "platform-healthy-forward-rollout-state" &&
      state.operationId === operationId &&
      state.operationSha256 === operationSha256 &&
      state.phase === "edge-entered" &&
      state.sequence === 7 &&
      hash(state.backupProofSha256) &&
      hash(state.api),
  );
  const index = await readPrivateFile(root, "upgrade-index.json");
  const predecessor = JSON.parse(index);
  ensure(
    predecessor.kind === "platform-healthy-forward-rollout-index" &&
      predecessor.operationId === state.predecessorOperationId &&
      digest(index) === state.predecessorIndexSha256,
  );
  ensure((await readPrivateFile(root, directory + "/predecessor-index.json")).equals(index));
  return state;
}

// Internal persistence primitive. A new exclusive directory serializes all
// protected attempts for this incident, including attempts with different IDs.
export async function finalizeRetainedEdge(
  { root, binding, recoveryId, edge, postgres },
  { verify, authorize },
) {
  const state = await verifyEdgeInterruption(root, binding);
  ensure(
    uuid(recoveryId) &&
      recoveryId !== state.operationId &&
      hash(edge) &&
      hash(postgres) &&
      new Set([state.api, edge, postgres]).size === 3,
  );
  const directory = journal(state.operationId);
  const archive = directory + "/reconciliation";
  await verify();
  await authorize();
  same(await verifyEdgeInterruption(root, binding), state);
  await createPrivateDirectory(root, archive);
  const save = async (name, value, replace = false) => {
    const bytes = document(value);
    await writePrivateFile(root, name, bytes, { replace });
    ensure((await readPrivateFile(root, name)).equals(bytes));
  };
  await save(archive + "/edge-entered.json", state);
  await save(archive + "/decision.json", { version: 1, recoveryId, binding, edge, postgres });
  const started = { ...state, edge, phase: "edge-started", sequence: 8 };
  const healthy = { ...started, postgres, phase: "healthy", sequence: 9 };
  const index = {
    version: 1,
    kind: "platform-healthy-forward-rollout-index",
    operationId: state.operationId,
    predecessorIndexSha256: state.predecessorIndexSha256,
    stateSha256: digest(document(healthy)),
  };
  same(await verifyEdgeInterruption(root, binding), state);
  await save(archive + "/edge-started.json", started);
  await save(directory + "/state.json", healthy, true);
  await verifyLock(root, binding);
  ensure(
    digest(await readPrivateFile(root, "upgrade-index.json")) === state.predecessorIndexSha256,
  );
  await save("upgrade-index.json", index, true);
  // Preserve the exact inode before retiring its live name. A failure at any
  // earlier step keeps the original blocking name. Never replace an archive.
  const source = join(root, ".deploy.lock");
  const target = join(root, archive, "lock");
  await verifyLock(root, binding);
  await link(source, target);
  await syncPrivateDirectory(dirname(target));
  await verifyLock(root, binding, 2);
  const info = await lstat(target, { bigint: true });
  ensure(String(info.ino) === binding.ino && String(info.dev) === binding.dev && info.nlink === 2n);
  ensure((await readPrivateFile(root, directory + "/state.json")).equals(document(healthy)));
  ensure((await readPrivateFile(root, "upgrade-index.json")).equals(document(index)));
  await unlink(source);
  await syncPrivateDirectory(root);
}

async function interrupted(loaded) {
  const { record, verifyInstalledSources } = loaded;
  const { root, binding, admission } = record.operation;
  const { operationId } = binding;
  const state = await verifyEdgeInterruption(root, binding);
  const directory = join(
    dirname(root),
    "upgrade-operations",
    operationId,
    "healthy-forward-rollout",
  );
  const bytes = await readPrivateFile(directory, "operation.json");
  ensure(digest(bytes) === binding.operationSha256);
  const previous = JSON.parse(bytes);
  const op = previous.operation;
  const { identity } = op.admission;
  ensure(
    op.root === root &&
      identity.operationId === operationId &&
      previous.dispatch.runId === "49829167269",
  );
  ensure(
    previous.dispatch.runId !== record.dispatch.runId &&
      identity.operationId !== admission.identity.operationId,
  );
  same(
    {
      ...identity,
      operationId: admission.identity.operationId,
      executorSha: admission.identity.executorSha,
    },
    admission.identity,
  );
  same(op.runtime.observationPolicy, record.observationPolicy);
  ensure(
    op.predecessor.operationId === state.predecessorOperationId &&
      op.predecessor.indexSha256 === state.predecessorIndexSha256,
  );
  ensure(
    op.pinnedPublisherConfig.workflows.length === 1 &&
      op.pinnedPublisherConfig.workflows[0].product === "standalone",
  );
  const fence = {
    version: 1,
    phase: previous.phase,
    executorSha: identity.executorSha,
    operationId,
    dispatch: previous.dispatch,
  };
  for (const name of ["execution-fence.json", "command-started.json"])
    same(JSON.parse(await readPrivateFile(directory, name)), fence);
  // Re-validate the old record strictly as data under the new reviewed code.
  // Never import an executor selected by a historical JSON file.
  const validate = await validateHealthyForwardRolloutOperation({
    record: previous,
    verifyInstalledSources,
  });
  return { previous, state, ...(await validate()) };
}

export async function validateHealthyEdgeReconciliationOperation(loaded) {
  const { record } = loaded;
  const { root, dockerConfig, admission, binding } = record.operation;
  ensure(
    record.phase === RECONCILE_EDGE_PHASE && record.kind === "platform-healthy-edge-reconciliation",
  );
  keys(record.operation, ["root", "dockerConfig", "admission", "binding"]);
  keys(admission, ["version", "authority", "identity", "executorCi", "dispatch"]);
  ensure(
    admission.version === 2 &&
      admission.authority === "protected-dispatch-once" &&
      dockerConfig === join(root, "docker"),
  );
  validateIdentity(admission.identity);
  ensure(digest(binding) === incident);
  await interrupted(loaded);
  return async () => {
    await verifyEdgeInterruption(root, binding);
  };
}

async function verifyBackup(root, identity, state) {
  const directory = "backup-" + identity.operationId;
  const inventory = directory + "/inventory.json";
  const evidence = "restore-" + identity.operationId + "/evidence.json";
  const archivePath = join(root, directory, "database.dump");
  const { backupProof, document: inventoryDocument } = await readVerifiedBackup({
    root,
    identity,
    backup: {
      archivePath,
      archiveSha256: (await hashArchive(root, archivePath)).sha256,
      inventoryPath: join(root, inventory),
      inventorySha256: digest(await readPrivateFile(root, inventory, inventoryDocumentOptions)),
    },
    restoreEvidence: {
      evidencePath: join(root, evidence),
      evidenceSha256: digest(await readPrivateFile(root, evidence)),
    },
  });
  ensure(
    inventoryDocument.provenance === "live-source" &&
      inventoryDocument.catalogBackup !== undefined &&
      digest(backupProof) === state.backupProofSha256,
  );
}

export async function verifyTerminalRollout(previous, token, request = fetch) {
  const url =
    "https://api.github.com/repos/thevladbog/markiro/actions/runs/" + previous.dispatch.runId;
  const res = await request(url, {
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token },
  });
  ensure(res.ok);
  const run = await res.json();
  ensure(
    String(run.id) === previous.dispatch.runId &&
      run.run_attempt === 1 &&
      run.status === "completed" &&
      run.conclusion === "failure" &&
      run.head_sha === previous.dispatch.toolingSha &&
      run.head_branch === "main" &&
      run.path === ".github/workflows/upgrade-platform.yml" &&
      run.event === "workflow_dispatch" &&
      run.repository?.full_name === "thevladbog/markiro" &&
      String(run.actor?.id) === previous.authorization.actorId,
  );
}

export async function executeHealthyEdgeReconciliationOperation(loaded, options = {}) {
  const { record, operationDirectory, verifySources: verifyAuthority } = loaded;
  await validateHealthyEdgeReconciliationOperation(loaded);
  const { root, dockerConfig, admission, binding } = record.operation;
  const { previous, state, predecessorIdentity, custodyOperationId, candidateRuntime } =
    await interrupted(loaded);
  const op = previous.operation;
  const { identity } = op.admission;
  const { configuration, runtime } = op;
  const source = runtime.containers;
  const operation = { root, dockerConfig, identity, configuration };
  const token = String(await readPrivateFile(operationDirectory, "github-token"));
  ensure(token.length > 0 && !/\s/u.test(token));
  const authorize = async () => {
    await verifyAuthority();
    ensure(String(await readPrivateFile(operationDirectory, "github-token")) === token);
    await verifyTerminalRollout(previous, token, options.request);
    same(
      await verifyUpgradeDispatch(record.dispatch, token, {
        actorLogin: record.authorization.actorLogin,
        request: options.request,
      }),
      record.authorization,
    );
    await assertNoCatalogPeers(record.dispatch, token, options.request);
    await assertNoOwner(root);
    await verifyAuthority();
  };
  const runProcess = async (request, recheck) => {
    await verifyAuthority();
    const run = request.outputLimitBytes === 16 * 1048576 ? runHostArchiveProcess : runHostProcess;
    const result = await run(request, recheck);
    await verifyAuthority();
    return result;
  };
  await authorize();
  same(predecessorIdentity.admission, identity.admission);
  await verifyAdmission(
    {
      operationDirectory,
      receipt: loaded.receipt,
      record: { installedRoot: record.installedRoot, deployment: operation },
    },
    runProcess,
    options.request,
  );
  await verifyBackup(root, identity, state);
  const proof = await extractProductMigrationProof({
    root,
    identity,
    verifySources: verifyAuthority,
    runProcess,
  });
  const candidate = await createHealthyForwardCandidateObserver(
    operation,
    runtime.observationPolicy,
    op.composeHashes,
    { verifyAuthority, runProcess },
  );
  const observe = async () => {
    const api = await candidate.observe("api", state.api);
    const edge = await candidate.observe("edge", source.edge.id);
    same(edge, source.edge);
    const result = await verifyHealthyForwardPreflight(
      {
        root,
        predecessor: op.predecessor,
        runtime,
        candidateRuntime,
        pinnedPublisherConfig: op.pinnedPublisherConfig,
        candidateIdentity: identity,
        predecessorMigrationProof: proof,
        candidateMigrationProof: proof,
      },
      { verifyAuthority, runProcess },
      { phase: "edge-retained", candidateContainers: { api } },
    );
    same(result.containers, { api, edge, postgres: source.postgres });
    const env = await readProtectedEnv(configuration.runtimeSnapshot.path);
    await observeHealthyForwardCatalogCustody(
      {
        hostRoot: dirname(root),
        acceptedOperationId: custodyOperationId,
        api,
        postgres: source.postgres,
        observationPolicy: runtime.observationPolicy,
        workers: op.catalogCustody.workers,
        guards: new Map(op.catalogCustody.guards.map(({ path, sha256 }) => [path, sha256])),
        catalogEnvironment: {
          RELEASE_CATALOG_CACHE_DIR: env.RELEASE_CATALOG_CACHE_DIR,
          RELEASE_CATALOG_JOURNAL_DIR: env.RELEASE_CATALOG_JOURNAL_DIR,
        },
      },
      createDockerCommand(operation, runProcess),
    );
  };
  await observe();
  await verifyPlatformSmoke(operation, options.httpsRequest);
  const verify = async () => {
    await verifyBackup(root, identity, state);
    await observe();
    await interrupted(loaded);
  };
  await finalizeRetainedEdge(
    {
      root,
      binding,
      recoveryId: admission.identity.operationId,
      edge: source.edge.id,
      postgres: source.postgres.id,
    },
    { verify, authorize },
  );
}
