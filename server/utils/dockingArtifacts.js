// The result list and the individual download must agree even for unsorted
// artifacts. Property names ignore case, but SMILES values must retain it.
function bestBlocks(sdf) {
  const best = new Map();
  for (const block of sdf.replace(/\r\n/g, '\n').split(/^\$\$\$\$[ \t]*\n?/m)) {
    const lines = block.split('\n');
    const fields = new Map();
    for (let i = 0; i < lines.length; i++) {
      const tag = /^>\s*<(smiles|smiles_string|original_smiles|score)>/i.exec(lines[i]);
      if (tag) fields.set(tag[1].toLowerCase(), lines[i + 1]?.trim());
    }
    const smiles = fields.get('smiles') || fields.get('smiles_string') || fields.get('original_smiles');
    if (!smiles) continue;
    const parsed = Number.parseFloat(fields.get('score'));
    const score = Number.isFinite(parsed) ? parsed : Infinity;
    if (!best.has(smiles) || score < best.get(smiles).score) {
      // A blank first line is a valid molecule title. Preserve the header.
      best.set(smiles, { block: block.trimEnd(), score });
    }
  }
  return best;
}

export function reduceToMinimalSdf(sdf) {
  return Array.from(bestBlocks(sdf).values(), ({ block }) => block + '\n$$$$\n').join('');
}

export function extractSpecificSdfBlock(sdf, smiles) {
  return bestBlocks(sdf).get(smiles.trim())?.block;
}
