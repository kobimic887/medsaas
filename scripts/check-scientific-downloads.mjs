import assert from "node:assert/strict";
import { generatedRows, smilesFile } from "../client/src/utils/generatedMolecules.js";

const mixed = generatedRows({ molecules: JSON.stringify([
  { sample: "F/C=C/F", score: 0 }, null, { score: 1 }, "C[NH3+]", { smiles: "C", scoring: "0.52" },
]) });
assert.deepEqual(mixed[0], { smiles: "F/C=C/F", score: 0 });
assert.equal(mixed[4].score, 0.52);
assert.equal(smilesFile(mixed), "F/C=C/F\nC[NH3+]\nC\n");
assert.equal(smilesFile(generatedRows({ results: ["CC", "CC"] })), "CC\nCC\n");
assert.equal(smilesFile(generatedRows({ error: "missing" })), "");
assert.equal(smilesFile(generatedRows({ smiles: "[Na+]" })), "[Na+]\n");
