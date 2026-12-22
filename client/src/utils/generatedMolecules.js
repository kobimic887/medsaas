export function generatedRows(data) {
  let rows = data?.molecules ?? data?.results ?? data?.smiles ?? data;
  if (typeof rows === "string") {
    try {
      rows = JSON.parse(rows);
    } catch {
      // Some providers return a single unwrapped SMILES.
    }
  }
  if (!Array.isArray(rows)) rows = [rows];
  return rows.map(row => {
    const value = typeof row === "string" ? row : row?.sample || row?.smiles;
    const score = row?.score ?? row?.scoring ?? row?.value;
    return {
      smiles: typeof value === "string" ? value.trim() : "",
      score: (typeof score === "number" || (typeof score === "string" && score.trim())) &&
        Number.isFinite(Number(score)) ? Number(score) : null,
    };
  });
}

export function smilesFile(rows) {
  return rows.filter(row => row.smiles).map(row => row.smiles + "\n").join("");
}
