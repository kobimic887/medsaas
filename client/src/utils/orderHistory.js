// Compound orders are loaded newest first, one server page at a time. `nextCursor`
// is the server's position after the last loaded order, or null at the end.
export const EMPTY_ORDER_HISTORY = Object.freeze({ orders: [], nextCursor: null });
export const orderIdOf = (order) => order?.orderId || order?.id || order?._id;

const without = (orders, known) => {
  const ids = new Set(known.map(orderIdOf));
  return orders.filter((order) => !ids.has(orderIdOf(order)));
};

export function readOrderPage(body) {
  return {
    orders: Array.isArray(body?.orders) ? body.orders : [],
    nextCursor: typeof body?.nextCursor === 'string' ? body.nextCursor : null,
  };
}

/** Payment checks re-read the first page. Older pages the reader opened stay. */
export function refreshFirstPage(current, page) {
  const older = without(current.orders, page.orders);
  // Nothing in common: orders may be missing in between, so start over.
  if (older.length === current.orders.length) return page;
  return { orders: [...page.orders, ...older], nextCursor: current.nextCursor };
}

/** Adds the page read from `cursor`, unless the list has moved on since the request. */
export function appendOlderPage(current, page, cursor) {
  if (current.nextCursor !== cursor) return current;
  return { orders: [...current.orders, ...without(page.orders, current.orders)], nextCursor: page.nextCursor };
}

/** The order the buyer returned to comes first and is listed once. */
export const withReturnedOrder = (orders, returned) => (returned ? [returned, ...without(orders, [returned])] : orders);
