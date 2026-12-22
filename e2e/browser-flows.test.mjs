// The main user flows in a real browser: what the user sees and what was stored.
// Run after a build: `bun run build && bun run test:e2e`
// One flow: `node --test --test-name-pattern="History" e2e/browser-flows.test.mjs`
import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { signVerificationToken } from '../server/utils/emailVerification.js';
import { JWT_SECRET, flow, signIn, startApp, until } from './harness.mjs';
import { DONE_ORDER, LOCAL_RUN, PAID_ORDER, PASSWORD, UNPAID_ORDER } from './seed.mjs';
import { COMPOUND } from './stub.mjs';

let app;
before(async () => { app = await startApp(); });
after(async () => { await app?.close(); });
const run = (name, options, steps) => flow(() => app, name, options, steps);

const heading = (page, name, options) => page.getByRole('heading', { name, exact: true, ...options });
const homeReady = (page) => heading(page, 'Find compounds').waitFor();
const pathOf = (page) => { const { pathname, search } = new URL(page.url()); return pathname + search; };

async function palette(page, action) {
  await page.keyboard.press('ControlOrMeta+k');
  const input = page.getByRole('combobox', { name: 'Search pages, saved sets, projects, and actions' });
  // Reopened, it shows the last search for a moment; text typed before it is cleared is lost.
  await input.and(page.locator(':focus')).and(page.locator('[value=""]')).waitFor();
  await input.fill(action);
  await page.getByRole('option', { name: new RegExp(`^${action}`) }).click();
  await input.waitFor({ state: 'hidden' });
}

// The page keeps the reader's place while it fills in, so wait until it stands there.
const scrolledTo = (page, wanted) => page.waitForFunction((top) => Math.abs(window.scrollY - top) <= 2, wanted);

run('sign up, sign out, wrong password and sign in', {}, async ({ page, app: { db }, expect }) => {
  expect('401 POST /api/signin');
  await page.goto('/auth/sign-in');
  await page.getByRole('link', { name: 'Create one' }).click();
  await page.getByLabel('Email', { exact: true }).fill('nina@example.test');
  await page.getByLabel('Username').fill('nina');
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Organization').fill('Nina Lab');
  await page.getByRole('button', { name: 'Create account' }).click();
  await homeReady(page);
  assert.equal(pathOf(page), '/dashboard/simulation');

  const stored = await db.collection('users').findOne({ username: 'nina' });
  assert.equal(stored.email, 'nina@example.test');
  assert.equal(stored.role, 'member');
  assert.equal(stored.simulationTokens, 50);
  assert.ok(!JSON.stringify(stored).includes(PASSWORD), 'the password must be stored hashed');
  assert.equal((await db.collection('companies').findOne({ companyId: stored.companyId })).name, 'Nina Lab');

  await page.getByRole('button', { name: 'Open user menu for nina' }).click();
  await page.getByText('Simulation Tokens: 50').waitFor();
  await page.getByRole('menuitem', { name: 'Sign Out' }).click();
  await heading(page, 'Welcome back').waitFor();
  assert.equal(pathOf(page), '/auth/sign-in');

  await signIn(page, 'nina', 'NotThePassword1!');
  await page.getByRole('alert').filter({ hasText: 'Invalid' }).waitFor();
  assert.equal(pathOf(page), '/auth/sign-in');

  await signIn(page, 'nina');
  await homeReady(page);
});

run('an old unverified account asks for a link, verifies and signs in', {}, async ({ page, app: { db }, expect }) => {
  const users = db.collection('users');
  const { _id: _carla, ...carla } = await users.findOne({ username: 'carla' });
  const email = 'legacybuyer@example.test';
  const { insertedId } = await users.insertOne({
    ...carla, username: 'legacybuyer', usernameLower: 'legacybuyer', email, emailLower: email, companyId: 'cust_legacybuyer', verified: false,
  });
  const { _id: _company, ...company } = await db.collection('companies').findOne({ companyId: 'cust_carla' });
  await db.collection('companies').insertOne({ ...company, companyId: 'cust_legacybuyer', slug: 'cust-legacybuyer' });

  expect('403 POST /api/signin');
  await page.goto('/auth/sign-in');
  await signIn(page, 'legacybuyer');
  await page.getByRole('alert').filter({ hasText: 'not verified yet' }).waitFor();
  await page.getByRole('button', { name: 'Get a new verification link' }).click();
  await heading(page, 'Verify your email').waitFor();
  assert.equal(await page.getByLabel('Email or username').inputValue(), 'legacybuyer');
  await page.getByRole('button', { name: 'Send verification link' }).click();
  await page.getByRole('status').filter({ hasText: 'a link has been sent' }).waitFor();

  // An unusable link leads back to the request form.
  expect('400 GET /api/verify-email');
  await page.goto('/api/verify-email?token=expired');
  await page.getByRole('link', { name: 'Request a new verification email' }).click();
  await heading(page, 'Verify your email').waitFor();
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await heading(page, 'Welcome back').waitFor();
  assert.equal(pathOf(page), '/auth/sign-in');

  // No mail leaves these tests, so make the link the server would have mailed.
  const token = signVerificationToken({ _id: insertedId, email }, JWT_SECRET);
  await page.goto(`/api/verify-email?token=${token}`);
  await page.getByRole('link', { name: 'Sign In to Your Account' }).click();
  await signIn(page, 'legacybuyer');
  await homeReady(page);
});

run('a deep link opens its page after sign-in', {}, async ({ page }) => {
  await page.goto('/dashboard/paid-plans?from=mail');
  await heading(page, 'Welcome back').waitFor();
  await signIn(page, 'carla');
  await heading(page, 'Plans & Credits').waitFor();
  assert.equal(pathOf(page), '/dashboard/paid-plans?from=mail');
});

run('search, cart, manual order and order again', { as: 'carla' }, async ({ page, app: { db } }) => {
  await page.goto('/dashboard/simulation');
  await page.getByRole('textbox', { name: 'Query SMILES' }).fill(COMPOUND.smiles);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  const row = page.getByRole('row', { name: `Select ${COMPOUND.code}` });
  await row.getByText('0.970').waitFor();
  const saved = await until(() => db.collection('compound_searches').findOne({ queries: COMPOUND.smiles }), 'the search in History');
  assert.equal(saved.ownerCompanyId, 'cust_carla');

  await row.getByRole('combobox', { name: `Pack size for ${COMPOUND.code}` }).selectOption('5');
  await row.getByRole('button', { name: 'Add to cart' }).click();
  await page.getByRole('button', { name: 'Open molecule cart with 1 items' }).click();
  await page.getByRole('button', { name: 'Review order' }).click();

  const quote = page.getByRole('region', { name: 'Verified order quote' });
  const total = await quote.getByText(/^Order total: /).innerText();
  await quote.getByRole('cell', { name: '5 mg', exact: true }).waitFor();
  const billing = page.getByRole('group', { name: 'Billing address' });
  for (const [label, value] of [
    ['Full name', 'Carla Customer'], ['Address line 1', '7 Canal Road'], ['City', 'Utrecht'],
    ['Postal code', '3511 AA'], ['Country (2-letter code)', 'NL'],
  ]) await billing.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('button', { name: 'Submit order' }).click();

  await heading(page, 'Compound orders').waitFor();
  const card = page.getByRole('article').filter({ hasText: COMPOUND.code });
  await card.getByText('Submitted · No payment taken').waitFor();
  await card.getByText('7 Canal Road').first().waitFor();
  await page.getByRole('button', { name: 'Open molecule cart with 0 items' }).waitFor();

  const orders = await db.collection('compound_orders').find({ username: 'carla' }).toArray();
  assert.equal(orders.length, 1);
  const [order] = orders;
  assert.equal(order.status, 'submitted');
  assert.equal(order.orderMethod, 'manual');
  assert.equal(order.shipping.address.city, 'Utrecht');
  assert.deepEqual(order.items.map(({ code, amountMg, quantity }) => ({ code, amountMg, quantity })), [{ code: COMPOUND.code, amountMg: 5, quantity: 1 }]);
  assert.ok(total.includes((order.totalCents / 100).toFixed(2)), `${total} should show ${order.totalCents} cents`);

  await card.getByRole('button', { name: /^Order again/ }).click();
  await heading(page, 'Review order').waitFor();
  await quote.getByRole('cell', { name: '5 mg', exact: true }).waitFor();
  assert.equal(await db.collection('compound_orders').countDocuments({ username: 'carla' }), 1, 'Order again must not place an order by itself');
});

run('order history goes past the first 50 orders', { as: 'milo' }, async ({ page, expect, app: { db } }) => {
  const { _id: userId } = await db.collection('users').findOne({ username: 'milo' });
  const id = (index) => `pc_${index.toString(16).padStart(64, '0')}`;
  await db.collection('compound_orders').insertMany(Array.from({ length: 120 }, (_, index) => ({
    _id: id(index), username: 'milo', companyId: 'orbit', userId: String(userId), status: 'submitted', orderMethod: 'manual', fulfillmentStatus: 'pending',
    currency: 'usd', totalCents: 100, items: [], createdAt: new Date(1_700_000_000_000 + index), updatedAt: new Date(),
  })));
  await page.goto('/dashboard/compound-orders');
  await page.getByText('50 orders shown. Older orders are available.').waitFor();

  // A failed page keeps the list and can be asked for again.
  expect('503 GET /api/compound-shop/orders');
  await page.route('**/compound-shop/orders?before=*', (route) => route.fulfill({ status: 503, json: { error: 'Try later.' } }), { times: 1 });
  await page.getByRole('button', { name: 'Show older orders' }).click();
  await page.getByRole('alert').filter({ hasText: 'Try later.' }).waitFor();
  assert.equal(await page.getByRole('article').count(), 50);
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('100 orders shown. Older orders are available.').waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.id), `order-${id(69)}`);

  await page.getByRole('button', { name: 'Show older orders' }).focus();
  await page.keyboard.press('Enter');
  await page.getByText('120 orders shown.', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Show older orders' }).count(), 0);
  assert.deepEqual(await page.getByRole('article').getByRole('heading', { level: 2 }).allInnerTexts(), Array.from({ length: 120 }, (_, index) => `Order ${id(119 - index)}`));

  await page.getByRole('button', { name: 'Refresh orders' }).click();
  await page.getByText('50 orders shown. Older orders are available.').waitFor();
});

run('History: saved work, refresh, Back and a palette jump', { as: 'carla' }, async ({ page, app: { db } }) => {
  await page.goto('/dashboard/simulation');
  await homeReady(page);
  await palette(page, 'Open Past Simulations');
  await page.getByText('Showing 25 of 60 recent simulations').waitFor();
  const searches = page.getByRole('region', { name: 'Compound searches' });
  await searches.getByRole('button', { name: /^c1ccccc1/ }).waitFor();

  const seeded = await db.collection('compound_searches').findOne({ searchId: 'cs_seed_0' });
  await db.collection('compound_searches').insertOne({ ...seeded, _id: undefined, key: 'late', searchId: 'cs_late', queries: ['CCOCC'], lastRunAt: new Date() });
  await db.collection('simulation_logs').insertOne({ username: 'carla', companyId: 'cust_carla', simulationKey: 'late-run', pdbid: '1cx7', smiles: 'CCO', timestamp: new Date() });
  await page.getByRole('button', { name: 'History actions' }).click();
  await page.getByRole('menuitem', { name: 'Refresh all' }).click();
  await page.getByText('Showing 25 of 61 recent simulations').waitFor();
  await searches.getByRole('button', { name: /^CCOCC/ }).waitFor();

  await page.getByRole('button', { name: 'Show more' }).click();
  await page.getByText('Showing 50 of 61 recent simulations').waitFor();
  const open = page.getByRole('row', { name: LOCAL_RUN.key }).getByRole('button', { name: 'Open' });
  await open.scrollIntoViewIfNeeded();
  // A place of the reader's own, away from the section the jump above went to.
  await page.mouse.move(700, 450);
  await searches.scrollIntoViewIfNeeded();
  const left = await page.evaluate(() => { window.scrollBy({ top: 60, behavior: 'instant' }); return window.scrollY; });
  assert.ok(left > 0, 'History must be long enough to scroll');
  await scrolledTo(page, left);
  // From the keyboard, because a mouse click would scroll the page to the button first.
  await open.evaluate((button) => button.focus({ preventScroll: true }));
  await page.keyboard.press('Enter');
  await heading(page, 'Molstar 3D Structure Viewer').waitFor();

  await page.goBack();
  await page.getByText('Showing 50 of 61 recent simulations').waitFor();
  await scrolledTo(page, left);

  for (const [action, id] of [
    ['Open Past Simulations', 'past-simulations'],
    ['Open Saved Compound Searches', 'compound-search-history'],
  ]) {
    await palette(page, action);
    await page.waitForFunction((target) => {
      const top = document.getElementById(target).getBoundingClientRect().top;
      const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
      return document.activeElement?.id === `${target}-heading` && top >= 0 && (top < 200 || atEnd);
    }, id);
  }
});

run('a credit pack goes to the payment page and only a signed payment adds credits', { as: 'olga' }, async ({ page, app: { db, stub, origin } }) => {
  const credits = async () => (await db.collection('users').findOne({ username: 'olga' })).simulationTokens;
  const before = await credits();
  await page.goto('/dashboard/paid-plans');
  await page.getByText(`${before} credits`, { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Purchase Standard credit pack' }).click();
  await heading(page, 'Stub payment page').waitFor();

  const session = stub.checkouts.at(-1);
  assert.equal(page.url(), session.url);
  assert.equal(session.amount_total, 2000);
  assert.equal(session.metadata.username, 'olga');
  const pending = await db.collection('billing_events').findOne({ stripeSessionId: session.id });
  assert.equal(pending.status, 'pending');
  assert.equal(await credits(), before, 'opening the payment page must not add credits');

  // The address alone, as anyone could type it, adds nothing.
  await page.goto(session.success_url.replace('{CHECKOUT_SESSION_ID}', session.id));
  await page.getByText('Stripe is confirming the payment').waitFor();
  assert.equal(await credits(), before, 'the return address must not add credits');

  const { payload, headers } = stub.paidEvent(session);
  const forged = await fetch(`${origin}/stripe/webhook`, { method: 'POST', body: payload, headers: { ...headers, 'Stripe-Signature': 't=1,v1=00' } });
  assert.equal(forged.status, 400);
  assert.equal(await credits(), before, 'an unsigned payment notice must not add credits');
  assert.equal((await fetch(`${origin}/stripe/webhook`, { method: 'POST', body: payload, headers })).status, 200);
  assert.equal(await credits(), before + 50);
  await page.getByText(`Payment confirmed. You now have ${before + 50} credits.`).waitFor({ timeout: 30_000 });
});

run('staff see orders that need action and complete a paid one', { as: 'stan' }, async ({ page, app: { db } }) => {
  await page.goto('/dashboard/pyxis-admin');
  await page.getByRole('navigation', { name: 'Pyxis Admin views' }).getByRole('button', { name: 'Orders' }).click();
  const queue = page.getByRole('region', { name: 'Orders from all customers' });
  await queue.getByText(PAID_ORDER).waitFor();
  assert.equal(await queue.getByLabel('Payment').inputValue(), 'needs_action');
  assert.equal(await queue.getByText(DONE_ORDER).count(), 0, 'a completed order needs no action');
  assert.equal(await queue.getByText(UNPAID_ORDER).count(), 0, 'an unpaid checkout needs no action');

  await queue.getByRole('button', { name: `Open order ${PAID_ORDER} in the account of bea` }).click();
  const card = page.getByRole('article', { name: `Order ${PAID_ORDER}` });
  await card.getByRole('checkbox', { name: /Completed/ }).click();
  await card.getByTestId('order-fulfillment-status').filter({ hasText: /completed/i }).waitFor();
  const stored = await until(() => db.collection('compound_orders').findOne({ _id: PAID_ORDER, fulfillmentStatus: 'completed' }), 'the completed order');
  assert.equal(stored.status, 'paid');
  assert.ok(stored.fulfillmentUpdatedAt, 'the change is dated');
  // Put it back, so this flow can run again and in any order.
  await card.getByRole('checkbox', { name: /Completed/ }).click();
  await card.getByTestId('order-fulfillment-status').filter({ hasText: /pending/i }).waitFor();
});

run('an ordinary customer is refused in Pyxis Admin', { as: 'carla' }, async ({ page, app: { origin }, expect }) => {
  expect('403 GET /api/pyxis-admin/orders', `403 PATCH /api/pyxis-admin/orders/${PAID_ORDER}/fulfillment`);
  await page.goto('/dashboard/pyxis-admin');
  await heading(page, 'Pyxis Admin access required').waitFor();
  assert.equal(await page.locator('#sidebar-menu').getByText('Pyxis Admin').count(), 0);
  const statuses = await page.evaluate(async ([base, order]) => {
    const token = Object.values(localStorage).find((value) => /^ey[\w-]+\.[\w-]+\.[\w-]+$/.test(value));
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const read = await fetch(`${base}/api/pyxis-admin/orders`, { headers });
    const write = await fetch(`${base}/api/pyxis-admin/orders/${order}/fulfillment`, { method: 'PATCH', headers, body: '{"fulfillmentStatus":"completed"}' });
    return [read.status, write.status];
  }, [origin, PAID_ORDER]);
  assert.deepEqual(statuses, [403, 403]);
});

run('a company owner sees members and filters the audit log', { as: 'olga' }, async ({ page }) => {
  await page.goto('/dashboard/company-admin');
  await heading(page, 'Team Members').waitFor();
  await page.getByRole('row', { name: /milo@example\.test/ }).waitFor();
  assert.equal(await page.getByText('bea@example.test').count(), 0, 'another company must not be listed');

  await page.getByRole('button', { name: 'Audit', exact: true }).click();
  const rows = page.getByRole('row').filter({ hasText: 'olga' });
  await rows.filter({ hasText: /company member create/i }).first().waitFor();
  // The caption of this field is not tied to it, so it has no name to look up.
  const action = page.locator('form').getByRole('textbox').first();
  await action.fill('usage policy');
  await page.getByRole('button', { name: 'Filter' }).click();
  await rows.filter({ hasText: /member create/i }).first().waitFor({ state: 'hidden' });
  await rows.filter({ hasText: /usage_policy update/i }).waitFor();
  assert.equal(await rows.count(), 1);

  await action.fill('');
  await page.getByRole('combobox', { name: 'Status' }).selectOption('error');
  await page.getByRole('button', { name: 'Filter' }).click();
  await rows.filter({ hasText: /branding update/i }).waitFor();
  assert.equal(await rows.count(), 1);
});

// The dashboard clips what sticks out, so the page width alone never shows it.
// Boxes that scroll sideways on their own, such as wide tables, are fine.
const stickingOut = () => {
  const limit = document.documentElement.clientWidth + 1;
  const found = document.documentElement.scrollWidth > limit ? [`page is ${document.documentElement.scrollWidth} px wide`] : [];
  for (const element of document.querySelectorAll('main *, header *, footer *')) {
    const box = element.getBoundingClientRect();
    if (!box.width || !box.height || box.right <= limit || !element.checkVisibility({ visibilityProperty: true })) continue;
    let parent = element.parentElement;
    while (parent && parent.id !== 'dashboard-layout' && !/auto|scroll|hidden|clip/.test(getComputedStyle(parent).overflowX)) parent = parent.parentElement;
    if (!parent || parent.id === 'dashboard-layout') found.push(`${element.tagName.toLowerCase()} "${element.textContent.trim().slice(0, 40)}" ends at ${Math.round(box.right)} px`);
  }
  return found;
};

for (const width of [390, 1440]) {
  run(`every sidebar page opens at ${width} px`, { as: 'carla', width }, async ({ page, visitor, expect, settled }) => {
    const everyone = [{ page, expect, settled }, await visitor({ as: 'olga', width }), await visitor({ as: 'stan', width })];
    const seen = new Set();
    for (const person of everyone) {
      await person.page.goto('/dashboard/simulation');
      await homeReady(person.page);
      const menu = person.page.locator('#sidebar-menu');
      // The staff link appears once the server has confirmed the account.
      if (person === everyone[2]) await menu.locator('a[href="/dashboard/pyxis-admin"]').waitFor({ state: 'attached' });
      for (const href of await menu.getByRole('link', { includeHidden: true }).evaluateAll((links) => links.map((link) => link.getAttribute('href')))) {
        if (seen.has(href)) continue;
        seen.add(href);
        await person.page.locator('#mobile-menu-toggle').click();
        await menu.locator(`a[href="${href}"]`).click();
        await person.page.waitForURL(`**${href}`);
        await person.page.locator('main').getByRole('heading').filter({ visible: true }).first().waitFor();
        await person.settled();
        assert.equal(await person.page.getByText('This dashboard page could not load.').count(), 0, `${href} crashed`);
        assert.deepEqual(await person.page.evaluate(stickingOut), [], `${href} is wider than ${width} px`);
      }
    }
    for (const href of ['/dashboard/company-admin', '/dashboard/pyxis-admin', '/dashboard/compound-orders']) {
      assert.ok(seen.has(href), `${href} was not in anyone's sidebar`);
    }
    assert.ok(seen.size >= 13, `only ${seen.size} sidebar pages opened`);
  });
}

run('unknown addresses land on a real page', { as: 'carla' }, async ({ page, visitor }) => {
  await page.goto('/dashboard/no-such-page');
  await homeReady(page);
  assert.equal(pathOf(page), '/dashboard/simulation');
  const guest = await visitor();
  await guest.page.goto('/auth/no-such-page');
  await heading(guest.page, 'Welcome back').waitFor();
  assert.equal(pathOf(guest.page), '/auth/sign-in');
  await guest.page.goto('/main/no-such-page');
  await guest.page.waitForURL('**/main/mainHome');
  await guest.page.getByRole('heading', { level: 1 }).waitFor();
});

run('the 3D viewer draws a stored run from local files', { as: 'carla' }, async ({ page, app: { origin } }) => {
  const scripts = [];
  page.on('response', (response) => { if (/\/molstar\/.+\.(js|css)$/.test(response.url())) scripts.push(response.url()); });
  await page.goto(`/dashboard/molstar3d?pdb=${LOCAL_RUN.target}&simulation=${LOCAL_RUN.key}`);
  const viewer = page.frameLocator('iframe[title="Molstar 3D Viewer"]');
  await viewer.getByText('Docking result loaded').waitFor({ timeout: 45_000 });
  await viewer.locator('canvas').first().waitFor();
  await page.getByText('-8.2 kcal/mol').first().waitFor();
  assert.ok(scripts.some((url) => url.endsWith('/molstar.js')) && scripts.some((url) => url.endsWith('/molstar.css')), 'Molstar files were not loaded');
  assert.ok(scripts.every((url) => url.startsWith(`${origin}/molstar/`)));

  await page.goto('/dashboard/moleculeviewer');
  // Until its own chemistry toolkit is ready, this page asks PubChem instead.
  await page.getByText('RDKit ready').waitFor();
  await page.getByRole('button', { name: 'Visualize', exact: true }).click();
  await page.getByText('Current molecule:').waitFor();
  await page.locator('main canvas').first().waitFor();
});
