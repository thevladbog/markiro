// Only return to this document's own registry. Legacy selected URLs redirect to a detail.
export function registryReturnTo(
  section: "/offers" | "/billing-acts" | "/tenants" | "/billing-requests" | "/leads",
  state: unknown,
): string {
  const target =
    state && typeof state === "object" && "returnTo" in state ? state.returnTo : undefined;
  if (typeof target !== "string" || !target.startsWith(section + "?") || /[\\#\r\n]/.test(target))
    return section;
  const params = new URLSearchParams(target.slice(section.length + 1));
  params.delete("selected");
  return params.size ? section + "?" + params.toString() : section;
}
