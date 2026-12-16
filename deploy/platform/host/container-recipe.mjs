import { canonical, digest, ensure } from "../backup/schemas.mjs";

function sortedMounts(mounts, field) {
  ensure(Array.isArray(mounts));
  const names = mounts.map((m) => m[field]);
  ensure(
    names.every((name) => typeof name === "string" && name.startsWith("/")) &&
      new Set(names).size === names.length,
  );
  return [...mounts].sort((a, b) => a[field].localeCompare(b[field]));
}
export function containerRecipe(container) {
  const host = { ...container.HostConfig };
  if (host.Mounts) host.Mounts = sortedMounts(host.Mounts, "Target");
  return digest(
    canonical({
      Image: container.Image,
      Config: container.Config,
      HostConfig: host,
      Mounts: sortedMounts(container.Mounts, "Destination"),
    }),
  );
}

// Docker can rehydrate the three unset DNS lists as [] after a daemon restart.
// Recompute the full historical digest only for that one shape of the retained
// database. Never change the pinned descriptor or normalize any nonempty list.
export function matchesRetainedPostgresRecipe(container, expected) {
  if (containerRecipe(container) === expected) return true;
  const labels = container.Config?.Labels;
  const host = container.HostConfig;
  if (
    labels?.["com.docker.compose.project"] !== "markiro-platform" ||
    labels?.["com.docker.compose.service"] !== "postgres" ||
    !["Dns", "DnsOptions", "DnsSearch"].every(
      (key) => Array.isArray(host?.[key]) && host[key].length === 0,
    )
  )
    return false;
  return (
    containerRecipe({
      ...container,
      HostConfig: { ...host, Dns: null, DnsOptions: null, DnsSearch: null },
    }) === expected
  );
}
