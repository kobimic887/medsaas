import { rowDisplayCode, rowSmiles } from './resultTableCore.js';

function compoundCode(row, index) {
  const code = rowDisplayCode(row, index);
  return code === `Row ${index + 1}` ? '' : code.trim();
}

export function selectedList(rows, selected, selectionId, field) {
  const values = [];
  let skipped = 0;
  rows.forEach((row, index) => {
    if (!selected.has(selectionId(row, index))) return;
    const value = field === 'codes' ? compoundCode(row, index) : rowSmiles(row);
    if (value && !/[\r\n]/.test(value)) values.push(value);
    else skipped++;
  });
  return { text: values.join('\n'), count: values.length, skipped };
}
