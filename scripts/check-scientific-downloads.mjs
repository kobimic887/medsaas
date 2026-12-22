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

import { pubmedRis } from "../client/src/utils/scientificDownloads.js";
const ris = pubmedRis([
  { title: "α\nβ", authors: ["A", "B"], pubdate: "2025 Mar", pmid: "12", doi: "10.1/test" },
  { title: "Second", pmid: "23" },
]);
assert.ok(ris.includes("TI  - α β\r\nAU  - A\r\nAU  - B\r\nPY  - 2025\r\nDO  - 10.1/test"));
assert.equal(ris.split("ER  -").length, 3);
assert.ok(ris.endsWith("TI  - Second\r\nDB  - PubMed\r\nAN  - 23\r\nER  - \r\n"));
assert.ok(!pubmedRis([{ title: "(no title)", pmid: "42" }]).includes("TI  -"));
console.log("Generated SMILES and PubMed RIS checks passed");
