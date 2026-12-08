export function packCis(value: string): string {
  if (/^\d{18}$/u.test(value)) return `00${value}`;
  if (/^\(00\)\d{18}$/u.test(value)) return `00${value.slice(4)}`;
  return value;
}

export function comparePackContents(local: readonly string[], remote: readonly string[]) {
  const localCodes = new Set(local.map(packCis));
  const remoteCodes = new Set(remote.map(packCis));
  return {
    onlyLocal: [...localCodes].filter((code) => !remoteCodes.has(code)),
    onlyRemote: [...remoteCodes].filter((code) => !localCodes.has(code)),
  };
}
