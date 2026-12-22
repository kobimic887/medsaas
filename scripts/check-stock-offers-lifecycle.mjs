import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const simulation = readFileSync(path.join(root, 'client/src/pages/dashboard/simulation.jsx'), 'utf8') + ['QueryControls', 'ResultTables', 'Feedback']
  .map((name) => readFileSync(path.join(root, `client/src/pages/dashboard/simulation/${name}.jsx`), 'utf8')).join('\n');
const { workbookPacksForRow, PRICE_GUIDE_EUR_USD } = await import(pathToFileURL(path.join(root, 'client/src/utils/compoundPriceGuide.js')).href);
let passed = 0;
let failed = 0;
function check(label, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${label}`);
  if (condition) passed++; else failed++;
}
console.log('Owned collection reference-pricing lifecycle:\n');
const ownedTables = simulation.split('export function OwnedResults')[1].split('export function OpenResults')[0];
const [macroTable, stockTable] = ownedTables.split(') : macrocycleLabel ? (')[1].split(') : (');
check('stock rows use their server-owned offer', stockTable.includes('{renderOwnedRows()}') && simulation.includes('<CompoundShopPacks offer={mol.shopOffer}'));
check('macrocycle rows use their server-owned offer', macroTable.includes('{renderOwnedRows()}') && simulation.includes('<CompoundShopPacks offer={mol.shopOffer}'));
check('page never requests stock offers', !simulation.includes('/stock-offers'));
check('shop discloses approved tier and review step', simulation.includes('up to 3 distinct compounds') && simulation.includes('review shipping and terms before checkout'));
// Independently transcribed: stock from the December 2025 USD list (1–10 block),
// macrocycles from the EUR workbook Sheet1 (1–3 tier).
for (const [source, code, category, cell, values, firstUsd] of [
  ['stock', 'BAS 123', 'not LAS', (i) => `ASINEX Price List USD!C${13 - i}`, [132, 158, 184, 211, 277, 330, 422, 587], '$132.00'],
  ['stock', 'LAS 123', 'LAS', (i) => `ASINEX Price List USD!D${13 - i}`, [194, 224, 254, 284, 375, 466, 568, 786], '$194.00'],
  ['stock', 'PRO 123', 'PRO', (i) => `ASINEX Price List USD!E${13 - i}`, [251, 291, 330, 370, 487, 606, 739, 1022], '$251.00'],
  ['real', 'RPX 123', 'RPX', (i) => `Sheet1!E${12 - i}`, [317, 365, 420], '$360.33'],
  ['virtual', 'VPX 123', 'VPX', (i) => `Sheet1!F${12 - i}`, [400, 460, 529], '$454.68'],
]) {
  const row = workbookPacksForRow(source, code);
  check(`${category} maps all approved list prices and cells`, row?.category === category && row.packs.length === values.length && row.packs.every((pack, i) => pack.listValue === values[i] && pack.sourceCell === cell(i) && pack.mg === [1, 2, 5, 10, 20, 30, 50, 100][i]));
  check(`${category} USD conversion retains cents`, row.packs[0].usd === firstUsd);
  check(`${category} compact/lowercase identifiers keep the same category`, JSON.stringify(workbookPacksForRow(source, code.replace(' ', '').toLowerCase())) === JSON.stringify(row));
}
check('conversion rate has dated source provenance', PRICE_GUIDE_EUR_USD.rate === 1.1367 && PRICE_GUIDE_EUR_USD.sourceUrl.startsWith('https://www.ecb.europa.eu/'));
check('RPX USD cents round consistently', workbookPacksForRow('real', 'RPX123').packs.map(({ usd }) => usd).join(',') === '$360.33,$414.90,$477.41');
check('unknown or mismatched sources never acquire a price', workbookPacksForRow('open', 'CHEMBL1') === null && workbookPacksForRow('stock', 'RPX 1') === null && workbookPacksForRow('real', 'VPX 1') === null && workbookPacksForRow('both', 'RPX 1') === null);
// --- Cart enquiry email: one currency throughout, legacy lines never priced ---
{
  const { SHOP_COLLECTION_NAMES, buildCartEnquiryText } = await import(pathToFileURL(path.join(root, 'client/src/utils/compoundShop.js')).href);
  const { OWNED_COLLECTIONS } = await import(pathToFileURL(path.join(root, 'client/src/utils/ownedSearch.js')).href);
  const line = { source: 'pyxis', offerToken: 'signed', catalogSource: 'real', code: 'RPX 123', name: 'RPX 123', smiles: 'CCO', amountMg: 5, quantity: 2, unitAmountCents: 13200, eurCents: 11600 };
  const legacy = { name: 'Old item', smiles: 'CCN', amount: 10, price: 999 };
  const details = { name: 'Alice', email: 'alice@example.test', credits: 7, now: new Date(0) };
  const eur = buildCartEnquiryText([line], { ...details, currency: 'eur' });
  const usd = buildCartEnquiryText([line], { ...details, currency: 'usd' });
  const mixed = buildCartEnquiryText([line, legacy], { ...details, currency: 'eur' });
  check('EU cart enquiry has a euro total and no dollar sign', eur.includes('Price: €232.00 EUR') && eur.includes('TOTAL PRICE: €232.00 EUR') && !eur.includes('$'));
  check('US cart enquiry has a dollar total and no euro sign', usd.includes('Price: $264.00 USD') && usd.includes('TOTAL PRICE: $264.00 USD') && !usd.includes('€'));
  check('cart enquiry names code, collection, pack and quantity', eur.includes('1. RPX 123') && eur.includes('Collection: Macrocycles, Real RPX') && eur.includes('Pack: 5mg × 2') && eur.includes('TOTAL AMOUNT: 10mg'));
  check('legacy cart lines are listed but excluded from the enquiry total', mixed.includes('2. Old item') && mixed.includes('Unavailable legacy item') && mixed.includes('TOTAL PRICE: €232.00 EUR (excludes 1 unavailable legacy item)'));
  check('enquiry collection names match the search collections', OWNED_COLLECTIONS.every(({ value, fullLabel }) => SHOP_COLLECTION_NAMES[value] === fullLabel.replace(' · ', ', ')) && Object.keys(SHOP_COLLECTION_NAMES).length === OWNED_COLLECTIONS.length);
  const navbar = readFileSync(path.join(root, 'client/src/widgets/layout/dashboard-navbar.jsx'), 'utf8');
  check('navbar sends the shared enquiry text', navbar.includes('buildCartEnquiryText(cartItems, {') && !navbar.includes('TOTAL PRICE'));
}
console.log(`\nsimulation pricing lifecycle: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
