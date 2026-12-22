import { compoundCsvCell } from "./compoundExport.js";

export function downloadText(filename, text, type = "text/plain") {
  const url = URL.createObjectURL(new Blob([text], { type: type + ";charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function similarityCsv(results, search) {
  const headers = ["Query", "Mode", "Dataset filter ID", "Fingerprint", "Metric", "Threshold",
    "Molecule ID", "Canonical SMILES", "Similarity", "Compound ID", "Formula", "Monoisotopic mass", "Activity"];
  const rows = results.map(({ molecule_id, canonical_smiles, similarity, metadata }) => [
    search.query, search.mode, search.datasetId, search.fingerprint, search.metric, search.threshold,
    molecule_id, canonical_smiles, similarity, metadata?.compound_id, metadata?.molecular_formula,
    metadata?.monoisotopic_mass, metadata?.activity_score,
  ]);
  return [headers, ...rows].map(row => row.map(compoundCsvCell).join(",")).join("\r\n") + "\r\n";
}
