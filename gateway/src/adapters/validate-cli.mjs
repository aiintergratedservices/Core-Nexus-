#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { validateAdapterManifest } from "./manifest.mjs";

const input = process.argv[2];
if (!input) {
  process.stderr.write("Usage: npm run validate:adapter -- path/to/adapter.manifest.json\n");
  process.exitCode = 2;
} else {
  try {
    const [manifest, schema] = await Promise.all([
      readFile(resolve(input), "utf8").then(JSON.parse),
      readFile(new URL("../../adapters/adapter-manifest.schema.json", import.meta.url), "utf8").then(JSON.parse)
    ]);
    const result = validateAdapterManifest(manifest, schema);
    process.stdout.write(JSON.stringify({
      valid: result.valid,
      adapterId: manifest.adapterId ?? null,
      adapterVersion: manifest.adapterVersion ?? null,
      lifecycle: manifest.lifecycle ?? null,
      errors: result.errors,
      notice: "Manifest validation is not compatibility certification, owner approval, or permission to execute an adapter."
    }, null, 2) + "\n");
    if (!result.valid) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(`Could not validate adapter manifest: ${error.message}\n`);
    process.exitCode = 1;
  }
}
