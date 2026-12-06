import { readFile, writeFile } from "node:fs/promises";
import { runSim } from "../src/lib/desk/sim.ts";

const [inputFile, outputFile] = process.argv.slice(2);
if (!inputFile || !outputFile) {
  console.error("Usage: node scripts/replay-evidence.mjs <aligned-candle-input.json> <report.json>");
  process.exitCode = 2;
} else {
  const input = JSON.parse(await readFile(inputFile, "utf8"));
  const report = runSim({ entryPolicy: "evidence", forwardDays: 5, ...input, keepAll: true });
  await writeFile(outputFile, JSON.stringify(report));
  console.log(report.headline);
}
