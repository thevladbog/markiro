// Run with Node 24 from apps/standalone. Vitest imports the same generator
// without writing files, so a stale checked-in webview module fails CI.
import { readFileSync, writeFileSync } from "node:fs";

const scriptUrl = import.meta.url;
const output = new URL("../src/host/protocol-constants.generated.ts", scriptUrl);

function constant(source: string, name: string, exported = name): string {
  const pattern = new RegExp(
    `^pub const ${name}: (?:u16|u32|usize|&str) = ([0-9]+|"[a-z0-9-]+");$`,
    "mu",
  );
  const literal = pattern.exec(source)?.[1];
  if (!literal) throw new Error(`Missing or unsupported Rust literal for ${name}`);
  return `export const ${exported} = ${literal};`;
}

export function protocolConstants(): string {
  const read = (file: string) => readFileSync(new URL(file, scriptUrl), "utf8");
  const wire = read("../proto/src/lib.rs");
  return [
    "// Generated from Rust by node test/protocol-constants.ts in apps/standalone.",
    constant(wire, "PROTOCOL_VERSION"),
    constant(wire, "MIN_PROTOCOL_VERSION"),
    constant(wire, "DEFAULT_PORT", "DEFAULT_HOST_PORT"),
    constant(wire, "HOST_PRODUCT"),
    constant(read("../host/src/validate.rs"), "MAX_STATIONS"),
    constant(read("../host/src/routes/facts.rs"), "MAX_RECORDS", "MAX_FACT_BATCH"),
    "",
  ].join("\n");
}

if (import.meta.main) writeFileSync(output, protocolConstants());
