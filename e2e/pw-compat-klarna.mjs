#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
// Live check of Klarna Payments in the Hyperion checkout, against a Klarna playground account.
// Usage: node e2e/pw-compat-klarna.mjs <baseUrl> <installDir> [--only <part,...>] [--shots dir] [--trace]
// <installDir> is the Magento install directory (Docker Compose project with the services php-fpm and db).
//
//   guest       a guest pays with Klarna's sample customers for Italy and Germany: nothing requested from Klarna
//               before a Klarna method is selected, the form in the row, Klarna's purchase flow, the success page
//               through the extension's own route, one order, the amount and currency Klarna authorized
//   customer    the same as a signed-in customer
//   titles      the rows read Klarna's own names of the options, and follow the country in one page view
//   offer       Klarna's sentence in the selected row (its installments) is the one of the shopper's country and of the
//               total, also after another country and after a coupon in the same page view; then the cart pays
//   offer-customer  the same sentence for a signed-in customer: the stored address, then a new one in another country
//   denied      Klarna's sample customer who is refused (Klarna says so in its own flow): back on the checkout with
//               a message, announced once, no order, the cart intact, then another method pays in the same checkout
//   network     Klarna approves and the order request fails on its way: a message, no order, the next attempt pays;
//               the order is placed and its answer never arrives: the success page all the same, one order
//   withdrawn   the store answers that Klarna Payments cannot be offered for the cart: the shopper reads why, once,
//               in the payment section, and pays with another method; as a guest and as a signed-in customer
//   limit       the session controller above its budget of requests: HTTP 429, a message in place of the form, and the
//               purchase works once the window is over
//   closed      the shopper closes Klarna's purchase flow: no order, the cart intact, then the same form pays
//   changes     a coupon and another address after the method was selected: Klarna is asked for the new total
//   virtual     a cart without shipping
//   reload      a reload with the method selected
//   agreements  a checkout agreement: Place Order waits for the box, the order request carries it
//   currency    a display currency other than the base currency
//   callback    a Klarna session that registers an authorization callback (one created before the adapter was
//               there) is replaced by one without, with one log line, and pays
//   a11y        the row by keyboard, into Klarna's form and out of it, a 320 px viewport
//
// Needs: Klarna's extension configured for the playground, the adapter, EUR as a currency of the store, Italy and
// Germany among the allowed countries, a customer login without a CAPTCHA, and a checkout of the Hyperion repository
// for the helpers of its own e2e scripts: HYPERION_E2E=<hyperion>/frontend/e2e (default: ../hyperion beside this
// repository). The orders stay, with the stock they took; the customer, the coupons and the agreement of the run are
// removed at the end. Settings changed for a part are put back as they were found, also when the run is interrupted.
// Prints numbered PASS / FAIL / SKIP lines, NOTE lines for observed facts, KNOWN lines for behavior the adapter
// cannot change, and a JSON summary; exit code 1 on a failure, 2 when the install is refused before the first order
// (the modules are not both enabled, a store view is not on the playground, a website or store view row overrides a
// setting the script reads).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HYPERION_E2E = path.resolve(process.env.HYPERION_E2E ?? path.join(HERE, '..', '..', 'hyperion', 'frontend', 'e2e'));
if (!existsSync(path.join(HYPERION_E2E, 'lib', 'harness.mjs'))) {
    console.error(`No Hyperion e2e helpers at ${HYPERION_E2E}: set HYPERION_E2E=<hyperion checkout>/frontend/e2e`);
    process.exit(2);
}
const { createHarness, sleep } = await import(path.join(HYPERION_E2E, 'lib', 'harness.mjs'));
const { createCheckoutJourney } = await import(path.join(HYPERION_E2E, 'lib', 'checkout-journey.mjs'));

const PARTS = ['guest', 'customer', 'titles', 'offer', 'offer-customer', 'denied', 'closed', 'withdrawn', 'limit', 'network', 'changes', 'virtual', 'reload', 'agreements', 'currency', 'callback', 'a11y'];
const h = await createHarness({ usage: `<baseUrl> <installDir> [--only ${PARTS.join(',')}] [--shots dir] [--trace]`, parts: PARTS });
const { base, check, skip, compose, sql, quote, copyToPhp, onCleanup, withConfig, newJourney, shot, runScenarios } = h;
const c = createCheckoutJourney(h);
const TRACE = process.argv.includes('--trace');
const note = (text) => console.log(`NOTE       ${text}`);
const knownGaps = [];
/** A behavior the adapter cannot change from its side of the extension API: reported, never a failure. */
const known = (name, detail) => {
    knownGaps.push(`${name}: ${detail}`);
    console.log(`KNOWN      ${name}  -- ${detail}`);
};

const RUN = String(Date.now()).slice(-8);
const PREFIX = 'klarna_';
// The pattern of the pool entry, read from the module itself: a copy here would only be compared with itself.
const FAMILY = (() => {
    const pattern = readFileSync(path.join(HERE, '..', 'etc', 'frontend', 'di.xml'), 'utf8').match(/<item name="pattern" xsi:type="string">([^<]+)<\/item>/)?.[1];
    if (!pattern) throw new Error('etc/frontend/di.xml has no pattern');
    return new RegExp(`^(?:${pattern})$`);
})();
const TAG = 'compat-klarna-payments';
const SESSION_ROUTE = '/hyperioncompatklarna/session/index';
const SESSION_LIMIT = 'hyperion_compat_klarna/security/session_limit';
/** The requests to the session controller a client has per 10 seconds, as the module ships the limit. */
const SESSION_BUDGET = Number(readFileSync(path.join(HERE, '..', 'etc', 'config.xml'), 'utf8').match(/<session_limit>(\d+)<\/session_limit>/)?.[1] ?? 0);
const PRODUCT = '/fusion-backpack.html';
// Klarna's sample customers and one-time code for the playground:
// https://docs.klarna.com/resources/test-environment/sample-customer-data/
const OTP = '123456';
const PEOPLE = {
    IT: { email: 'customer+it@klarna.com', address: { firstname: 'Test', lastname: 'Person-it', country: 'IT', street: 'Test Street 13', postcode: '00146', city: 'Roma', region: 'Roma', telephone: '+393339741231' } },
    IT_DENIED: { email: 'customer+it+denied@klarna.com', address: { firstname: 'Test', lastname: 'Person-it', country: 'IT', street: 'Test Street 13', postcode: '00146', city: 'Roma', region: 'Roma', telephone: '+393312232389' } },
    DE: { email: 'customer+de@klarna.com', address: { firstname: 'Test', lastname: 'Person-de', country: 'DE', street: 'Test Street 13', postcode: '10178', city: 'Berlin', region: 'Berlin', telephone: '+4917614284340' } },
};
const CUSTOMER = { email: `klarna.customer.${RUN}@example.com`, password: `Klarna-${RUN}-pay` };
const mask = (text) => String(text).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => `${id.slice(0, 8)}...`);

// ------------------------------------------------------------ the install
const configured = (configPath, fallback = '') => {
    const value = sql(`select ifnull(value, '') from core_config_data where scope = 'default' and path = ${quote(configPath)}`);
    return value === '' ? fallback : value;
};
/** The run would prove nothing, or is not safe: say why and stop with a code no caller takes for a pass. */
const refuse = (reason) => {
    console.error(`pw-compat-klarna: ${reason}`);
    h.runCleanups();
    process.exit(2);
};
const enabled = (() => {
    try {
        return (h.magento('module:status Klarna_Kp Magentofullstackdev_HyperionCompatKlarna').match(/Module is enabled/g) ?? []).length === 2;
    } catch {
        return false;
    }
})();
if (!enabled) refuse("Klarna's extension and the adapter are not both enabled in this install");
if (configured('payment/klarna_kp/active') !== '1') refuse('Klarna Payments is not switched on in the default scope, where this script reads its settings');
const scoped = h.scopedOverrides(['payment/klarna_kp/active', 'klarna/api/region', 'hyperion_checkout/general/enabled']);
if (scoped.length > 0) refuse(`a website or store view row overrides a setting this script reads in the default scope: ${scoped.join('; ')}`);
copyToPhp(path.join(HERE, 'fixtures', 'klarna-orders.php'));
onCleanup('fixture files', () => compose('php-fpm', 'rm -f /tmp/klarna-orders.php /tmp/customer-fixture.php /tmp/checkout-flow-fixture.php'));
const lastJson = (output) => JSON.parse(output.trim().split('\n').pop());
// Before any order: every store view with Klarna Payments on uses the playground. A live one would get real purchases.
try {
    compose('php-fpm', 'php /tmp/klarna-orders.php /var/www/html --check', 'www-data');
} catch (error) {
    const said = String(error?.stdout ?? '').trim().split('\n').pop() ?? '';
    refuse(`this install is not safe to test against (${/^\{.*"error"/.test(said) ? JSON.parse(said).error : 'the playground check did not run'})`);
}
const BASE_CURRENCY = configured('currency/options/base', 'USD');
/** What Klarna holds for an order id of the store. */
const klarnaOrder = (id) => {
    const answer = lastJson(compose('php-fpm', `php /tmp/klarna-orders.php /var/www/html ${id}`, 'www-data'));
    if (answer.error) throw new Error(`Klarna could not be read: ${answer.error}`);
    return answer.orders[0];
};
const lastOrderId = () => Number(sql('select ifnull(max(entity_id), 0) from sales_order'));
const ordersSince = (id) => {
    const rows = sql(`select concat_ws('|', o.entity_id, o.increment_id, o.state, o.status, o.grand_total, o.order_currency_code, o.base_grand_total, o.base_currency_code, ifnull(p.last_trans_id, ''), p.method, o.quote_id, o.customer_is_guest, o.customer_email, ifnull(o.coupon_code, '')) from sales_order o join sales_order_payment p on p.parent_id = o.entity_id where o.entity_id > ${Number(id)} order by o.entity_id`);
    return rows === '' ? [] : rows.split('\n').map((row) => {
        const [entity, increment, state, status, total, currency, baseTotal, baseCurrency, transaction, method, quoteId, guest, email, coupon] = row.split('|');
        return { id: Number(entity), increment, state, status, total: Number(total), currency, baseTotal: Number(baseTotal), baseCurrency, transaction, method, quoteId: Number(quoteId), guest: guest === '1', email, coupon };
    });
};
/** The cart of the browser, read where the store keeps it: a guest's by the id in its web API requests, a customer's by the account. */
const cartOf = async (j) => {
    const masked = j.requests.map((r) => r.url.match(/\/guest-carts\/([^/?]+)\//)?.[1]).filter(Boolean).at(-1);
    const id = masked
        ? Number(sql(`select quote_id from quote_id_mask where masked_id = ${quote(masked)}`))
        : Number(sql(`select ifnull(max(entity_id), 0) from quote where is_active = 1 and customer_email = ${quote(CUSTOMER.email)}`));
    return Number.isFinite(id) && id > 0 ? id : null;
};
const activeCartItems = (quoteId) => Number(sql(`select count(*) from quote q join quote_item i on i.quote_id = q.entity_id and i.parent_item_id is null where q.entity_id = ${Number(quoteId)} and q.is_active = 1`));
const sessionsOf = (quoteId) => {
    const [all, open] = sql(`select concat(count(*), ' ', ifnull(sum(is_active), 0)) from klarna_payments_quote where quote_id = ${Number(quoteId)}`).trim().split(' ').map(Number);
    return { all, open };
};
const klarnaSession = (quoteId) => {
    const row = sql(`select concat_ws('|', is_active, ifnull(payment_methods, ''), if(ifnull(auth_callback_token, '') = '', 0, 1)) from klarna_payments_quote where quote_id = ${Number(quoteId)} order by payments_quote_id desc limit 1`);
    if (row === '') return null;
    const [active, methods, callback] = row.split('|');
    return { active: active === '1', methods, callback: callback === '1' };
};
/** Klarna's own names of the options of a cart, from the session record of the extension: method code => name. */
const optionNames = (quoteId) => {
    // As hexadecimal digits: the database client escapes what a JSON text is full of.
    const stored = sql(`select hex(ifnull(payment_method_info, '')) from klarna_payments_quote where quote_id = ${Number(quoteId)} order by payments_quote_id desc limit 1`);
    const options = JSON.parse(Buffer.from(stored, 'hex').toString('utf8') || '[]');
    return Object.fromEntries((options ?? []).map((option) => [`${PREFIX}${option.identifier}`, String(option.name).trim()]));
};
const storedTitle = (orderId) => sql(`select ifnull(json_unquote(json_extract(additional_information, '$.method_title')), '') from sales_order_payment where parent_id = ${Number(orderId)}`);

// ------------------------------------------------------------ the page
const KLARNA_HOST = /(^|\.)(klarna\.com|klarnacdn\.net|klarnaevt\.com|klarnaservices\.com)$/;
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
const klarnaRequests = (requests) => requests.filter((r) => KLARNA_HOST.test(hostOf(r.url)));
const journeyWithConsole = async (options) => {
    const j = await newJourney(options);
    j.consoleErrors = [];
    j.ownCsp = [];
    j.frameCsp = [];
    // The harness counts every violation against the page; Klarna's frames have policies of their own.
    await j.ctx.exposeBinding('__klarnaE2eCsp', (source, violation) => {
        (source.frame === source.page?.mainFrame() ? j.ownCsp : j.frameCsp).push(`CSP ${violation.directive} blocked ${violation.blocked} (${violation.source})`);
    });
    await j.ctx.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (e) => {
            window.__klarnaE2eCsp?.({ directive: e.violatedDirective, blocked: String(e.blockedURI).slice(0, 60), source: String(e.sourceFile).slice(0, 60) });
        });
    });
    j.thirdParty = [];
    j.page.on('console', (message) => {
        if (message.type() !== 'error' || !j.page.url().startsWith(base)) return;
        const text = message.text();
        if (/Content Security Policy/.test(text)) return;
        const from = message.location()?.url ?? '';
        // A resource of another host that fails to load is that host's answer (the playground throttles): it is
        // noted, and the checks of the purchase say whether it mattered.
        if (/Failed to load resource/.test(text) && from !== '' && !from.startsWith(base)) {
            j.thirdParty.push(`${text.replace('Failed to load resource: ', '').slice(0, 80)} (${from.split('?')[0].slice(0, 80)})`);
            return;
        }
        j.consoleErrors.push(`${text.slice(0, 200)}${from ? ` (${from.split('?')[0].slice(0, 100)})` : ''}`);
    });
    j.offers = [];
    // What Klarna's library asks its text service for, and the sentence it gets for the row. The library draws it in
    // a closed shadow root and keeps another sentence in the readable part of its form: only the answer tells.
    j.page.on('response', async (response) => {
        const url = new URL(response.url());
        if (!KLARNA_HOST.test(url.host) || !/\/kp\/messaging$/.test(url.pathname) || response.request().method() !== 'GET') return;
        const offer = { locale: url.searchParams.get('locale') ?? '', amount: Number(url.searchParams.get('payment_amount')), text: '' };
        j.offers.push(offer);
        try { offer.text = (await response.json()).content.nodes.find((node) => node.name === 'TEXT_MAIN').value; } catch { /* no sentence for this request */ }
    });
    j.sessions = [];
    j.page.on('response', async (response) => {
        if (!response.url().includes(SESSION_ROUTE)) return;
        let body = null;
        try { body = await response.json(); } catch { /* not JSON */ }
        j.sessions.push({ status: response.status(), cache: response.headers()['cache-control'] ?? '', body, at: Date.now() });
    });
    return j;
};
// What Klarna Payments' own library does to the store's page under an enforced policy; the purchase works without it.
const LIBRARY_CSP = /^CSP (script-src-(?:elem|attr) blocked inline \(https:\/\/x\.klarnacdn\.net\/kp\/lib\/|frame-src blocked blob)/;
let libraryCspSeen = false;
const thirdPartySeen = new Set();
/** Klarna's pages have errors and policies of their own: only what happened on the store's pages counts. */
const clean = (j, label, expected = []) => {
    const library = j.ownCsp.filter((line) => LIBRARY_CSP.test(line));
    if (library.length > 0 && !libraryCspSeen) {
        libraryCspSeen = true;
        known("content security policy: Klarna Payments' library", `on a checkout that enforces its policy the library's inline script, its inline event attribute and its blob frame are blocked and reported (${[...new Set(library)].join(' | ')}); the purchase flow works without them`);
    }
    // Each one once per run: Klarna's playground refuses its own event reports from a test store.
    for (const line of new Set(j.thirdParty)) {
        if (thirdPartySeen.has(line.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/g, '<id>'))) continue;
        thirdPartySeen.add(line.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}/g, '<id>'));
        note(`${label}: a resource of another host did not load: ${mask(line)}`);
    }
    const own = [...j.problems.filter((problem) => !problem.startsWith('CSP ')), ...j.ownCsp.filter((line) => !LIBRARY_CSP.test(line)), ...j.consoleErrors]
        .filter((line) => !expected.some((pattern) => pattern.test(line)));
    return check(`${label}: no page error, HTTP 5xx, console error or policy violation of the store's own on the store's pages`, own.length === 0, own.slice(0, 4).join(' | '));
};
/**
 * Chrome routes a click by the positions of the last drawn frame. A click sent in the same instant as the
 * scroll that brings Place Order into view can land on what was at that point before. A shopper cannot click
 * that fast, so the scroll settles first.
 */
async function placeOrder(page) {
    await page.locator('[data-hyperion-place-order] button').scrollIntoViewIfNeeded();
    await sleep(300);
    await c.pressPlaceOrder(page);
}
/**
 * Klarna's form is what its library puts into the element: a frame, or for some sessions a shadow host with the
 * terms of the payment option. The library keeps helpers without a size next to it.
 */
const formShown = (page, timeout = 25000) => page.waitForFunction((tag) => [...document.querySelectorAll(`${tag} [role="group"] *`)].some((part) => {
    const box = part.getBoundingClientRect();
    return box.width > 40 && box.height > 20;
}), TAG, { timeout }).then(() => true, () => false);
const klarnaRows = async (page) => (await c.offeredRows(page)).filter((code) => code.startsWith(PREFIX));
const waitForRows = async (page, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    let rows = [];
    do { rows = await klarnaRows(page); if (rows.length) return rows; await sleep(500); } while (Date.now() < deadline);
    return rows;
};
/**
 * What the Klarna rows read, checked against Klarna's names of the options. The list may still be on its way after
 * a change of the address, so the two are read until they agree.
 */
async function rowTitles(j, label) {
    const cart = await cartOf(j);
    const text = (titles) => Object.entries(titles).sort(([a], [b]) => a.localeCompare(b)).map(([code, title]) => `${code.replace(PREFIX, '')} "${title}"`).join(', ');
    const deadline = Date.now() + 20000;
    let named = {};
    let read = {};
    do {
        named = cart === null ? {} : Object.fromEntries(Object.entries(optionNames(cart)).map(([code, name]) => [code, /klarna/i.test(name) ? name : `Klarna: ${name}`]));
        read = await j.page.evaluate((prefix) => Object.fromEntries([...document.querySelectorAll(`input[id^="hc-pay-${prefix}"]`)]
            .map((input) => [input.id.replace('hc-pay-', ''), (document.querySelector(`label[for="${input.id}"]`)?.textContent ?? '').replace(/\s+/g, ' ').trim()])), PREFIX);
        if (text(read) !== '' && text(read) === text(named)) break;
        await sleep(700);
    } while (Date.now() < deadline);
    check(`${label}: every row reads Klarna's own name of its option`, text(read) !== '' && text(read) === text(named), `the rows read ${text(read) || 'nothing'}; Klarna's names give ${text(named) || 'nothing'}`);
    const titles = Object.values(read);
    check(`${label}: no two rows read the same`, titles.length > 0 && new Set(titles).size === titles.length, text(read));
    return read;
}
async function atPayment(person, { product = PRODUCT, journey = {}, currency = '', mode = 'shipping' } = {}) {
    const j = await journeyWithConsole(journey);
    if (currency !== '' && currency !== BASE_CURRENCY) await j.page.goto(`${base}/directory/currency/switch/?currency=${currency}`, { waitUntil: 'load' });
    await c.addToCart(j, product);
    j.checkoutMark = j.mark();
    await c.openCheckout(j);
    await c.fillEmail(j, person.email);
    await c.fillAddress(j, person.address, mode);
    return j;
}
/** Klarna's sentence in the selected row, read from what its library asked for, against the total on the page. */
function klarnaSentence(j) {
    const total = () => j.page.evaluate(() => Math.round(Number((document.querySelector('[data-hyperion-place-order] button')?.textContent.match(/[\d.,]*\d/)?.[0] ?? '').replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.')) * 100));
    /** Waits for a sentence for this country and the total on the page, and answers the last request seen. */
    const offerFor = async (country) => {
        const deadline = Date.now() + 15000;
        for (;;) {
            const last = j.offers.at(-1);
            if (last && last.amount > 0 && last.locale.endsWith(`-${country}`) && last.amount === await total() && last.text !== '') return { ok: true, last };
            if (Date.now() > deadline) return { ok: false, last };
            await sleep(400);
        }
    };
    const say = ({ last }, expected) => (last ? `asked for ${last.locale}, ${last.amount}: "${last.text}"; the page shows ${expected}` : 'Klarna was not asked for a sentence');
    return { total, offerFor, say };
}
/** Selects the Klarna method and waits for Klarna's form in the row. */
async function choose(j, label, wanted = null) {
    const rows = await waitForRows(j.page);
    const method = wanted ?? rows[0] ?? null;
    if (!check(`${label}: a Klarna method is offered and served by the pool entry`, method !== null && rows.includes(method) && rows.every((code) => FAMILY.test(code)), (await c.offeredRows(j.page)).join(', '))) return null;
    const before = klarnaRequests(j.requestsSince(j.checkoutMark));
    check(`${label}: nothing is requested from Klarna before a Klarna method is selected`, before.length === 0, `${before.length} requests, first ${before[0]?.url.slice(0, 80)}`);
    await c.selectPayment(j, method);
    // The form first: Place Order can still be usable from the method that was selected before.
    const form = await formShown(j.page);
    const usable = await c.gateOpens(j.page);
    if (!check(`${label}: Klarna's form is shown in the row and Place Order is usable`, usable && form, `${form ? 'form shown' : 'no form'} ${await c.visibleErrors(j.page)} ${(await j.page.locator(`#hc-pay-${method}`).locator('xpath=ancestor::*[self::li or self::div][1]').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)}`)) { await shot(j.page, `${label.replace(/\W+/g, '-')}-no-form`); if (TRACE) console.log(`TRACE      ${label}: ${await j.page.evaluate((tag) => [...document.querySelectorAll(`${tag} *`)].map((e) => { const b = e.getBoundingClientRect(); return `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${e.shadowRoot ? '(shadow)' : ''} ${Math.round(b.width)}x${Math.round(b.height)}`; }).join(' ; ').slice(0, 700), TAG)}`); }
    const session = j.sessions.at(-1);
    check(`${label}: the client token comes from the adapter's controller, never cacheable, for a session without a callback`,
        session?.status === 200 && typeof session.body?.client_token === 'string' && session.body.callback_enabled === false && /no-store/.test(session.cache),
        `HTTP ${session?.status} ${session?.cache} callback_enabled ${session?.body?.callback_enabled} reason ${session?.body?.reason ?? ''}`);
    return usable && form ? method : null;
}
const klarnaFrames = (j) => j.ctx.pages().flatMap((p) => p.frames()).filter((f) => KLARNA_HOST.test(hostOf(f.url())));
const visibleIn = async (j, selector) => {
    for (const frame of klarnaFrames(j)) {
        const found = frame.locator(selector).first();
        if (await found.isVisible().catch(() => false)) return found;
    }
    return null;
};
const waitIn = async (j, selector, timeout = 45000) => {
    const deadline = Date.now() + timeout;
    do { const found = await visibleIn(j, selector); if (found) return found; await sleep(400); } while (Date.now() < deadline);
    return null;
};
const trace = async (j, label) => {
    if (!TRACE) return;
    for (const frame of klarnaFrames(j)) {
        const found = await frame.evaluate(() => [...(document.querySelector('#opf-dialog-title')?.closest('[role="dialog"], dialog, [aria-modal="true"]') ?? document).querySelectorAll('button, input, [role="button"], h1, h2, [role="alert"]')].filter((e) => e.getClientRects().length > 0).slice(0, 14)
            .map((e) => `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}${e.getAttribute('data-testid') ? `[testid=${e.getAttribute('data-testid')}]` : ''} "${(e.innerText || e.value || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 50)}"`)).catch(() => []);
        if (found.length) console.log(`TRACE      ${label}: ${hostOf(frame.url())}: ${found.join(' ; ')}`);
    }
};
const flowOpen = async (j) => (await visibleIn(j, '#onContinue, #otp_field, [data-testid="confirm-and-pay"], #offers-selector-continue-button, #user-account-dialog__nav-bar__right-icon')) !== null;
/** The steps of Klarna's purchase flow that only confirm what the sample customer already has. */
const ADVANCE = ['#offers-selector-continue-button', '[data-testid="confirm-and-pay"]', '[data-testid="pick-plan"]', '[data-testid="SmoothCheckoutPopUp:skip"]', '[data-testid="summary-continue-button"]'];
/** Signs in at Klarna with the phone number of the address and the one-time code. */
async function signInAtKlarna(j, label) {
    const start = await waitIn(j, '#onContinue');
    if (!check(`${label}: Klarna's purchase flow opens`, start !== null, await c.visibleErrors(j.page).catch(() => ''))) return false;
    await start.click();
    const code = await waitIn(j, '#otp_field');
    if (!check(`${label}: Klarna asks for the one-time code`, code !== null)) { await trace(j, label); return false; }
    await code.pressSequentially(OTP, { delay: 60 });
    return true;
}
/** Walks Klarna's purchase flow until the checkout moves on: 'success', 'checkout' (back on the checkout) or 'stuck'. */
async function throughKlarna(j, label, timeout = 120000) {
    if (!await signInAtKlarna(j, label)) return 'stuck';
    const deadline = Date.now() + timeout;
    let idle = 0;
    while (Date.now() < deadline) {
        if (j.page.url().includes('/checkout/onepage/success')) return 'success';
        let moved = false;
        for (const selector of ADVANCE) {
            const button = await visibleIn(j, selector);
            if (button && await button.isEnabled().catch(() => false)) {
                await button.click().catch(() => {});
                moved = true;
                break;
            }
        }
        if (!moved && !await flowOpen(j)) {
            idle += 1;
            // Klarna's flow is gone and the page did not leave: the checkout has the answer.
            if (idle >= 8 && !await j.page.locator('[data-hyperion-place-order] button[aria-busy="true"], [data-hyperion-place-order] button[aria-disabled="true"]').count()) return 'checkout';
        } else {
            idle = 0;
        }
        if (!moved) await trace(j, label);
        await sleep(moved ? 2500 : 1000);
    }
    return 'stuck';
}
/** The same walk for a second attempt in one browser, where Klarna may or may not ask the shopper to sign in again. */
async function throughKlarnaAgain(j, label, timeout = 120000) {
    const deadline = Date.now() + timeout;
    let typed = false;
    let seen = false;
    while (Date.now() < deadline) {
        if (j.page.url().includes('/checkout/onepage/success')) return 'success';
        const code = await visibleIn(j, '#otp_field');
        const start = code ? null : await visibleIn(j, '#onContinue');
        let moved = false;
        if (code && !typed) {
            await code.pressSequentially(OTP, { delay: 60 });
            typed = true;
            moved = true;
        } else if (start) {
            await start.click().catch(() => {});
            moved = true;
        } else {
            for (const selector of ADVANCE) {
                const button = await visibleIn(j, selector);
                if (button && await button.isEnabled().catch(() => false)) { await button.click().catch(() => {}); moved = true; break; }
            }
        }
        seen = seen || moved || await flowOpen(j);
        if (!moved) await trace(j, label);
        await sleep(moved ? 2500 : 1000);
    }
    check(`${label}: Klarna's purchase flow opens again`, seen);
    return 'stuck';
}
/** The sample customer Klarna refuses: Klarna says so in a dialog, and the shopper closes it and the flow. */
async function refusedAtKlarna(j, label, timeout = 90000) {
    if (!await signInAtKlarna(j, label)) return 'stuck';
    const deadline = Date.now() + timeout;
    let told = false;
    while (Date.now() < deadline) {
        if (j.page.url().includes('/checkout/onepage/success')) return 'success';
        const refusal = await visibleIn(j, '#rejections-dialog__navbar__right-icon');
        if (refusal) {
            told = true;
            await refusal.click().catch(() => {});
        } else if (told) {
            // Klarna's flow is still open behind its dialog: the shopper leaves it.
            // Klarna asks once more ("your payment plan is waiting") and then why; "back to the store" ends the flow.
            const leave = await visibleIn(j, '#feedback-form-submit')
                ?? await visibleIn(j, '[id^="exit-dialog"][id$="-close"]')
                ?? await visibleIn(j, 'button[aria-label="Chiudi"], button[aria-label="Close"], button:text-is("Chiudi"), button:text-is("Close")');
            if (leave) await leave.click().catch(() => {});
            else if (!await flowOpen(j)) return 'checkout';
            else await trace(j, label);
        } else {
            for (const selector of ADVANCE) {
                const button = await visibleIn(j, selector);
                if (button && await button.isEnabled().catch(() => false)) { await button.click().catch(() => {}); break; }
            }
        }
        await sleep(1500);
    }
    return told ? 'told, flow not closed' : 'stuck';
}
const checkoutMessage = (page) => page.evaluate(() => [...new Set([...document.querySelectorAll('[data-error-banner], hc-section-status [data-section-status], [role="alert"]')]
    .map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean))].join(' | ')).catch(() => '');
/** The live regions that carry a text, counted without the regions that only wrap another one. */
const announcedIn = (page, text) => page.evaluate((wanted) => [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [role="status"], [aria-live="polite"]')]
    .filter((e) => e.textContent.includes(wanted) && ![...e.querySelectorAll('[role="alert"], [role="status"], [aria-live]')].some((inner) => inner.textContent.includes(wanted)))
    .map((e) => e.getAttribute('role') ?? e.getAttribute('aria-live')), text);
const focusOf = (page) => page.evaluate(() => {
    const e = document.activeElement;
    if (!e || e === document.body) return 'body';
    if (e.closest('[data-hyperion-place-order]')) return 'place-order';
    return `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}`;
});

/** Place Order, Klarna's flow, the success page, and everything the order must show. */
async function pay(j, label, { method, since = lastOrderId(), expectCoupon = null, again = false, expected = [] } = {}) {
    const cart = await cartOf(j);
    await placeOrder(j.page);
    const outcome = await (again ? throughKlarnaAgain : throughKlarna)(j, label);
    const arrived = outcome === 'success' || await c.onSuccessPage(j.page, 30000);
    if (!check(`${label}: Klarna approves and the shopper lands on the success page`, arrived, `${outcome} ${j.page.url().replace(base, '')} ${await checkoutMessage(j.page)}`)) {
        await shot(j.page, `${label.replace(/\W+/g, '-')}-stuck`);
        return null;
    }
    const placed = ordersSince(since);
    const order = placed.at(-1) ?? null;
    if (!check(`${label}: exactly one order`, placed.length === 1, `${placed.length} orders since the checkout opened`) || !order) return null;
    check(`${label}: the order is in processing (or complete without shipping) with Klarna's order id as its transaction`,
        ['processing', 'complete'].includes(order.state) && /^[0-9a-f-]{36}$/.test(order.transaction) && order.method.startsWith(PREFIX), `state ${order.state}, method ${order.method}, transaction ${mask(order.transaction) || 'none'}`);
    if (cart !== null) check(`${label}: the order is the cart of the checkout`, order.quoteId === cart, `order quote ${order.quoteId}, cart ${cart}`);
    // The extension prints "Klarna" before this title in the admin and in emails: the title of the row must not get there.
    const name = optionNames(order.quoteId)[method] ?? '';
    check(`${label}: the order keeps Klarna's plain name of the option as the title of its payment`, name !== '' && storedTitle(order.id) === name, `stored "${storedTitle(order.id)}", Klarna's name "${name}"`);
    if (/^[0-9a-f-]{36}$/.test(order.transaction)) {
        const held = klarnaOrder(order.transaction);
        check(`${label}: Klarna authorized the order's amount and currency, for this order`,
            held.status === 'AUTHORIZED' && held.order_amount === Math.round(order.total * 100) && held.purchase_currency === order.currency && held.merchant_reference1 === order.increment,
            `Klarna ${held.status} ${held.order_amount} ${held.purchase_currency} for ${held.merchant_reference1}; order ${order.increment} ${order.total} ${order.currency}`);
    }
    const sent = j.bodies.filter((b) => /payment-information$/.test(b.url.split('?')[0]) && b.body?.paymentMethod).at(-1)?.body?.paymentMethod;
    const keys = Object.keys(sent?.additional_data ?? {}).sort().join(',');
    check(`${label}: the order request carries the method and the authorization token`, sent?.method === method && typeof sent?.additional_data?.authorization_token === 'string' && keys === 'authorization_token,logo,method_title', `${sent?.method} [${keys}]`);
    const after = j.requests.filter((r) => r.url.startsWith(base) && /\/checkout\/klarna\/cookie/.test(r.url));
    check(`${label}: the success page is reached through the extension's own route`, after.length === 1, `${after.length} requests to checkout/klarna/cookie`);
    if (expectCoupon !== null) check(`${label}: the order carries the coupon`, order.coupon === expectCoupon, order.coupon);
    const session = klarnaSession(order.quoteId);
    check(`${label}: the Klarna session of the cart is closed and never had a callback`, session !== null && !session.active && !session.callback, JSON.stringify(session));
    clean(j, label, expected);
    return order;
}
/** Nothing was ordered and the cart is as it was. */
function nothingOrdered(label, since, cart) {
    const placed = ordersSince(since);
    check(`${label}: no order`, placed.length === 0, placed.map((order) => `${order.increment} ${order.state}`).join(', '));
    if (cart !== null) check(`${label}: the cart is intact`, activeCartItems(cart) === 1, `${activeCartItems(cart)} items in an active cart`);
}

// ------------------------------------------------------------ fixtures
const hyperionFixture = (name, args) => {
    copyToPhp(path.join(HYPERION_E2E, 'fixtures', name));
    return lastJson(compose('php-fpm', `php /tmp/${name} /var/www/html ${args}`, 'www-data'));
};
const withCustomer = (person) => {
    onCleanup('customer of the run', () => hyperionFixture('customer-fixture.php', `${CUSTOMER.email} --remove`));
    const id = Number(hyperionFixture('customer-fixture.php', `${CUSTOMER.email} '${CUSTOMER.password}' --apply`).customer_id);
    const a = person.address;
    // The fixture's address is in the United States; Klarna's sample customer lives at this one.
    sql(`update customer_address_entity set firstname = ${quote(a.firstname)}, lastname = ${quote(a.lastname)}, country_id = ${quote(a.country)}, street = ${quote(a.street)}, postcode = ${quote(a.postcode)}, city = ${quote(a.city)}, telephone = ${quote(a.telephone)}, region = ${quote(a.region)}, region_id = (select region_id from directory_country_region where country_id = ${quote(a.country)} and default_name = ${quote(a.region)} limit 1) where parent_id = ${id}`);
    return id;
};
const AGREEMENT = 'Hyperion Klarna e2e agreement';
const removeAgreement = () => sql(`delete a, s from checkout_agreement a left join checkout_agreement_store s on s.agreement_id = a.agreement_id where a.name = '${AGREEMENT}'`);
const logLines = (needle) => Number(compose('php-fpm', `grep -c -F ${JSON.stringify(needle)} /var/www/html/var/log/system.log || true`, 'www-data').trim().split('\n').pop());

await runScenarios({
    guest: async () => {
        for (const [country, person] of [['Italy', PEOPLE.IT], ['Germany', PEOPLE.DE]]) {
            // Every category Klarna offers the sample customer, each in a checkout of its own.
            let offered = null;
            for (let i = 0; offered === null || i < offered.length; i += 1) {
                const since = lastOrderId();
                const j = await atPayment(person);
                const rows = await waitForRows(j.page);
                if (offered === null) {
                    offered = rows;
                    note(`guest, ${country}: Klarna offers ${rows.map((code) => code.replace(PREFIX, '')).join(', ') || 'nothing'}`);
                    const titles = await rowTitles(j, `guest, ${country}`);
                    note(`guest, ${country}: the rows read ${Object.values(titles).map((title) => `"${title}"`).join(', ')}`);
                }
                const label = `guest, ${country}, ${(offered[i] ?? 'no method').replace(PREFIX, '')}`;
                const method = await choose(j, label, offered[i] ?? null);
                if (method) {
                    const cart = await cartOf(j);
                    const session = cart === null ? null : klarnaSession(cart);
                    check(`${label}: the web API cart is the cart of the browser session (its Klarna session lists the method)`, session !== null && session.active && session.methods.split(',').includes(method), JSON.stringify(session));
                    const order = await pay(j, label, { method, since });
                    if (order) check(`${label}: the order is a guest's`, order.guest && order.email === person.email, `${order.email} guest ${order.guest}`);
                }
                await j.close();
                if (offered.length === 0) break;
            }
        }
    },

    customer: async () => {
        withCustomer(PEOPLE.IT);
        const since = lastOrderId();
        const j = await journeyWithConsole();
        await c.signIn(j, CUSTOMER);
        await c.addToCart(j, PRODUCT);
        j.checkoutMark = j.mark();
        await c.openCheckout(j);
        await waitForRows(j.page);
        await rowTitles(j, 'customer');
        const method = await choose(j, 'customer');
        if (method) {
            const order = await pay(j, 'customer', { method, since });
            if (order) check('customer: the order belongs to the customer', !order.guest && order.email === CUSTOMER.email, `${order.email} guest ${order.guest}`);
        }
        await j.close();
    },

    titles: async () => {
        // Klarna names its options per country: one page view, two countries.
        const j = await atPayment(PEOPLE.DE);
        await waitForRows(j.page);
        const germany = await rowTitles(j, 'titles, Germany');
        await shot(j.page, 'titles-germany');
        await c.fillAddress(j, PEOPLE.IT.address);
        const italy = await rowTitles(j, 'titles, then Italy');
        await shot(j.page, 'titles-italy');
        const shared = Object.keys(germany).filter((code) => code in italy);
        if (shared.length === 0) skip('titles: a row that stays takes the name of the other country', 'the two countries share no option');
        else check('titles: a row that stays takes the name of the other country', shared.some((code) => germany[code] !== italy[code]), shared.map((code) => `${code}: "${germany[code]}", then "${italy[code]}"`).join(' | '));
        clean(j, 'titles');
        await j.close();
    },

    offer: async () => {
        onCleanup('coupons of the run', () => hyperionFixture('checkout-flow-fixture.php', '--remove'));
        hyperionFixture('checkout-flow-fixture.php', '--apply');
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.DE);
        const wanted = 'klarna_pay_later';
        const method = await choose(j, 'offer', wanted);
        if (!method) return j.close();
        const cart = await cartOf(j);
        const { total, offerFor, say } = klarnaSentence(j);
        const germany = await offerFor('DE');
        check("offer: the sentence in the row is Klarna's for Germany and the total", germany.ok, say(germany, await total()));
        await shot(j.page, 'offer-germany');

        await c.fillAddress(j, PEOPLE.IT.address);
        await c.fillEmail(j, PEOPLE.IT.email);
        await c.quiet(j, 2000);
        if (!await j.page.locator(`#hc-pay-${method}`).isChecked().catch(() => false)) await c.selectPayment(j, method);
        const italy = await offerFor('IT');
        check('offer: another country in the same page view brings the sentence of that country', italy.ok && italy.last.text !== germany.last?.text, say(italy, await total()));
        await shot(j.page, 'offer-italy');
        const sessions = sessionsOf(cart);
        check('offer: the cart has one open Klarna session, and one was created per country', sessions.open === 1 && sessions.all <= 3, `${sessions.open} open of ${sessions.all} (the default country, Germany, Italy)`);

        const before = await total();
        if (await j.page.locator('coupon-form input[name="coupon_code"]').count() === 0) await j.page.locator('coupon-form button').first().click();
        await j.page.fill('coupon-form input[name="coupon_code"]', 'HYPFLOW60');
        await j.page.locator('coupon-form hc-button[variant="primary"] button').click();
        await j.page.waitForFunction(() => document.querySelector('coupon-form code') !== null, null, { timeout: 30000 }).catch(() => {});
        await c.quiet(j, 2500);
        const reduced = await offerFor('IT');
        check('offer: the installments follow a total that changes after the method was selected', await total() !== before && reduced.ok && reduced.last.text !== italy.last?.text, `${before} -> ${say(reduced, await total())}`);
        check('offer: a new total creates no Klarna session', sessionsOf(cart).all === sessions.all, `${sessions.all}, then ${sessionsOf(cart).all}`);
        await shot(j.page, 'offer-coupon');
        if (await c.gateOpens(j.page)) await pay(j, 'offer', { method, since, expectCoupon: 'HYPFLOW60' });
        else check('offer: Place Order is usable after the changes', false, await c.visibleErrors(j.page));
        await j.close();
    },

    'offer-customer': async () => {
        withCustomer(PEOPLE.IT);
        const j = await journeyWithConsole();
        await c.signIn(j, CUSTOMER);
        await c.addToCart(j, PRODUCT);
        j.checkoutMark = j.mark();
        await c.openCheckout(j);
        const wanted = 'klarna_pay_later';
        if (!await choose(j, 'offer, customer', wanted)) return j.close();
        const { total, offerFor, say } = klarnaSentence(j);
        const stored = await offerFor('IT');
        check("offer, customer: the sentence in the row is Klarna's for the stored address and the total", stored.ok, say(stored, await total()));

        await j.page.locator('[data-hyperion-address-new] button').click();
        await j.page.waitForSelector('#hc-shipping-street_0', { timeout: 15000 });
        await c.fillAddress(j, PEOPLE.DE.address);
        await waitForRows(j.page);
        await c.quiet(j, 2000);
        if (!await j.page.locator(`#hc-pay-${wanted}`).isChecked().catch(() => false)) await c.selectPayment(j, wanted);
        const typed = await offerFor('DE');
        check('offer, customer: a new address in another country brings the sentence of that country', typed.ok && typed.last.text !== stored.last?.text, say(typed, await total()));
        await shot(j.page, 'offer-customer');

        // The page is built with the default address of the customer, the requests after it with the one of the cart:
        // a reload can create a session for each, not more, and the shopper keeps the sentence of the cart.
        const cart = await cartOf(j);
        const before = sessionsOf(cart);
        j.offers.length = 0;
        await j.page.reload({ waitUntil: 'load' });
        await waitForRows(j.page);
        await c.quiet(j, 2000);
        if (!await j.page.locator(`#hc-pay-${wanted}`).isChecked().catch(() => false)) await c.selectPayment(j, wanted);
        const reloaded = await offerFor('DE');
        const after = sessionsOf(cart);
        check('offer, customer: the sentence is the one of the new address after a reload', reloaded.ok, say(reloaded, await total()));
        check('offer, customer: one Klarna session is open and a reload creates two at most', after.open === 1 && before.all <= 3 && after.all - before.all <= 2, `${before.all} before, ${after.all} after, ${after.open} open`);
        // The cart is not bought: the next part signs the same customer in.
        sql(`update quote set is_active = 0 where entity_id = ${Number(cart)}`);
        clean(j, 'offer, customer');
        await j.close();
    },

    denied: async () => {
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT_DENIED);
        const method = await choose(j, 'denied');
        if (!method) return j.close();
        const cart = await cartOf(j);
        await placeOrder(j.page);
        const outcome = await refusedAtKlarna(j, 'denied');
        if (outcome !== 'checkout') { await trace(j, 'denied'); await shot(j.page, 'denied-stuck'); }
        // Klarna tells this sample customer inside its own flow that the purchase cannot be approved, and offers its
        // other options there. The page learns only that nothing was approved, with the form still on offer.
        const text = 'The Klarna purchase was not completed';
        const message = await checkoutMessage(j.page);
        check('denied: Klarna refuses in its own flow and the shopper is back on the checkout with a message', outcome === 'checkout' && message.includes(text), `${outcome} ${j.page.url().replace(base, '')} "${message.slice(0, 160)}"`);
        const regions = await announcedIn(j.page, text);
        check('denied: the message is announced once', regions.length === 1, regions.join(', ') || 'no live region carries it');
        note(`denied: focus after the refusal is on ${await focusOf(j.page)}`);
        check('denied: focus is not lost after the refusal', await focusOf(j.page) !== 'body', await focusOf(j.page));
        nothingOrdered('denied', since, cart);
        await c.selectPayment(j, 'checkmo');
        if (check('denied: another method is usable in the same checkout', await c.gateOpens(j.page), await c.visibleErrors(j.page))) {
            await placeOrder(j.page);
            check('denied: the other method places the order', await c.onSuccessPage(j.page), j.page.url().replace(base, ''));
            const placed = ordersSince(since);
            check('denied: one order, not paid through Klarna', placed.length === 1 && placed[0].method === 'checkmo', placed.map((order) => `${order.increment} ${order.method}`).join(', '));
        }
        clean(j, 'denied');
        await j.close();
    },

    withdrawn: async () => {
        // The store's answer is replaced by the one it gives for a cart that carries an express checkout session:
        // Klarna Payments cannot be offered, and the element withdraws the row for this page view.
        const withdraw = async (label, j, since) => {
            await j.page.route(`**${SESSION_ROUTE}**`, (route) => route.fulfill({
                status: 200,
                contentType: 'application/json',
                headers: { 'cache-control': 'no-store, private' },
                body: JSON.stringify({ client_token: null, categories: [], business: false, callback_enabled: null, reason: 'express_session' }),
            }));
            const rows = await waitForRows(j.page);
            if (!check(`${label}: a Klarna method is offered`, rows.length > 0, (await c.offeredRows(j.page)).join(', '))) return j.close();
            const cart = await cartOf(j);
            await c.selectPayment(j, rows[0]);
            const text = 'Klarna is not available for this order';
            await j.page.waitForFunction((wanted) => document.body.textContent.includes(wanted), text, { timeout: 15000 }).catch(() => {});
            const message = await checkoutMessage(j.page);
            check(`${label}: the shopper reads that Klarna is not available`, message.includes(text), `"${message.slice(0, 160)}"`);
            const places = await j.page.evaluate((wanted) => [...document.querySelectorAll('[data-section-status], [data-error-banner]')]
                .filter((e) => e.textContent.includes(wanted)).map((e) => (e.matches('[data-error-banner]') ? 'banner' : 'payment section')), text);
            check(`${label}: the message stands once, in the payment section`, places.join(', ') === 'payment section', places.join(', ') || 'nowhere');
            const regions = await announcedIn(j.page, text);
            check(`${label}: the message is announced once`, regions.length === 1, regions.join(', ') || 'no live region carries it');
            check(`${label}: the Klarna method is no longer selected`, !await j.page.locator(`#hc-pay-${rows[0]}`).isChecked().catch(() => false));
            note(`${label}: focus after the row is withdrawn is on ${await focusOf(j.page)}`);
            nothingOrdered(label, since, cart);
            await c.selectPayment(j, 'checkmo');
            if (check(`${label}: another method is usable in the same checkout`, await c.gateOpens(j.page), await c.visibleErrors(j.page))) {
                await placeOrder(j.page);
                check(`${label}: the other method places the order`, await c.onSuccessPage(j.page), j.page.url().replace(base, ''));
            }
            // The checkout logs a payment element that gives up; that is what this part provokes.
            clean(j, label, [/the payment element of "klarna_payments" (gave up|did not report ready in time)/]);
            await j.close();
        };
        await withdraw('withdrawn, guest', await atPayment(PEOPLE.IT), lastOrderId());
        withCustomer(PEOPLE.IT);
        const j = await journeyWithConsole();
        await c.signIn(j, CUSTOMER);
        await c.addToCart(j, PRODUCT);
        await c.openCheckout(j);
        await withdraw('withdrawn, customer', j, lastOrderId());
    },

    limit: async () => {
        const restore = withConfig('one session request per window', { [SESSION_LIMIT]: '1', 'hyperion/security/rate_limit_enabled': '1' });
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const rows = await waitForRows(j.page);
        if (!check('limit: a Klarna method is offered', rows.length > 0, (await c.offeredRows(j.page)).join(', '))) return j.close();
        const cart = await cartOf(j);
        const burst = () => j.page.evaluate(async ([url, count]) => {
            const key = document.cookie.match(/(?:^|; )form_key=([^;]+)/)?.[1] ?? '';
            const answers = [];
            // One after the other: the limiter counts without a lock, so parallel requests could all be the first.
            while (answers.length < count) {
                const answer = await fetch(url, { method: 'POST', headers: { 'X-Requested-With': 'XMLHttpRequest' }, body: new URLSearchParams({ form_key: key }) });
                answers.push({ status: answer.status, retryAfter: Number(answer.headers.get('retry-after') ?? 0) });
            }
            return answers;
        }, [base + SESSION_ROUTE, 3]);
        // The windows are fixed: the next request has to go out in the one that is used up, so not at its very end.
        let answers = [];
        let limited = [];
        for (let round = 0; round < 5; round += 1) {
            answers = await burst();
            limited = answers.filter((answer) => answer.status === 429);
            const left = Math.min(...limited.map((answer) => answer.retryAfter));
            if (limited.length === 0 || left >= 5) break;
            await sleep((left + 1) * 1000);
        }
        check('limit: the session controller answers HTTP 429 above its budget, with the seconds to wait, and serves the requests within it',
            limited.length > 0 && limited.every((answer) => Number.isInteger(answer.retryAfter) && answer.retryAfter >= 1 && answer.retryAfter <= 10) && answers.every((answer) => [200, 429].includes(answer.status)),
            answers.map((answer) => `HTTP ${answer.status}${answer.retryAfter ? ` retry after ${answer.retryAfter}` : ''}`).join(', '));
        const before = j.sessions.length;
        await c.selectPayment(j, rows[0]);
        const text = 'Klarna could not be loaded';
        await j.page.waitForFunction((wanted) => document.body.textContent.includes(wanted), text, { timeout: 15000 }).catch(() => {});
        const asked = j.sessions.slice(before).map((session) => session.status);
        check('limit: a shopper above the budget reads that Klarna could not be loaded, and keeps the row', asked[0] === 429 && (await checkoutMessage(j.page)).includes(text) && await j.page.locator(`#hc-pay-${rows[0]}`).isChecked(), `HTTP ${asked.join(', ')} "${(await checkoutMessage(j.page)).slice(0, 160)}"`);
        await shot(j.page, 'limit');
        nothingOrdered('limit', since, cart);
        // The limit as the module ships it. "Try again" of the row starts it over with a new element.
        restore();
        await sleep(11000);
        await j.page.locator('[data-payment-load-error] button').first().click({ timeout: 10000 }).catch(() => {});
        const form = await formShown(j.page);
        // Klarna's library draws the form before it answers, and the message goes with the answer.
        const gone = await j.page.waitForFunction((wanted) => !(document.querySelector('[data-error-banner]')?.textContent ?? '').includes(wanted), text, { timeout: 15000 }).then(() => true, () => false);
        check('limit: "Try again" of the row shows Klarna\'s form, and the message of the failure is gone', form && gone, `${form ? 'form shown' : 'no form'} "${(await checkoutMessage(j.page)).slice(0, 160)}"`);
        if (check('limit: Place Order is usable for the next attempt', await c.gateOpens(j.page), await c.visibleErrors(j.page))) {
            await pay(j, 'limit, next attempt', { method: rows[0], since, expected: [/status of 429/, /compat-klarna-payments: /] });
        }
        await j.close();
    },

    network: async () => {
        // Klarna approves and the order request never reaches the store: nothing is ordered, and the next attempt
        // asks Klarna again and pays.
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const method = await choose(j, 'network');
        if (!method) return j.close();
        const cart = await cartOf(j);
        const matcher = /\/payment-information(\?|$)/;
        let cut = 0;
        const refuse = (route) => (route.request().method() === 'POST' && cut++ === 0 ? route.abort('connectionreset') : route.fallback());
        await j.page.route(matcher, refuse);
        await placeOrder(j.page);
        const outcome = await throughKlarna(j, 'network', 90000);
        await j.page.waitForFunction(() => [...document.querySelectorAll('[data-error-banner], [role="alert"]')].some((e) => e.textContent.trim() !== ''), null, { timeout: 30000 }).catch(() => {});
        const message = await checkoutMessage(j.page);
        check('network: an order request that fails on the way leaves the shopper on the checkout with a message', outcome === 'checkout' && cut === 1 && message !== '', `${outcome}, ${cut} order requests cut, "${message.slice(0, 160)}"`);
        nothingOrdered('network', since, cart);
        await j.page.unroute(matcher, refuse);
        check('network: Place Order is usable again', await c.gateOpens(j.page, 60000), await c.visibleErrors(j.page));
        const asked = j.sessions.length;
        await pay(j, 'network, again', { method, since, again: true, expected: [/Failed to load resource|ERR_CONNECTION_RESET|payment-information/] });
        note(`network: the Klarna session was asked for ${j.sessions.length - asked} more time(s) for the second attempt`);
        await j.close();

        // The store places the order, which Klarna has authorized by then, and the answer is lost on its way back.
        const before = lastOrderId();
        const k = await atPayment(PEOPLE.IT);
        const second = await choose(k, 'lost answer');
        if (!second) return k.close();
        let sent = 0;
        await k.page.route(matcher, async (route) => {
            if (route.request().method() !== 'POST' || sent++ > 0) return route.fallback();
            await route.fetch({ timeout: 120000 });
            return route.abort('connectionreset');
        });
        await pay(k, 'lost answer', { method: second, since: before, expected: [/Failed to load resource|ERR_CONNECTION_RESET|payment-information/] });
        check('lost answer: the order request is not sent again', sent === 1, `${sent} order requests`);
        await k.close();
    },

    closed: async () => {
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const method = await choose(j, 'closed');
        if (!method) return j.close();
        const cart = await cartOf(j);
        await placeOrder(j.page);
        const close = await waitIn(j, '#user-account-dialog__nav-bar__right-icon');
        if (!check("closed: Klarna's purchase flow opens with a way to close it", close !== null)) return j.close();
        await close.click();
        // Klarna may ask whether the shopper really wants to leave.
        const confirm = await waitIn(j, '[data-testid="confirm-close"], #confirm-dialog-confirm, button:has-text("Leave"), button:has-text("Esci"), button:has-text("Abbandona")', 5000);
        if (confirm) await confirm.click().catch(() => {});
        else await trace(j, 'closed');
        const text = 'The Klarna purchase was not completed';
        const shown = await j.page.waitForFunction((wanted) => document.body.textContent.includes(wanted), text, { timeout: 30000 }).then(() => true, () => false);
        check('closed: the shopper is back on the checkout with the message', shown && !j.page.url().includes('success'), `"${(await checkoutMessage(j.page)).slice(0, 160)}"`);
        const regions = await announcedIn(j.page, text);
        check('closed: the message is announced once', regions.length === 1, regions.join(', ') || 'no live region carries it');
        note(`closed: focus after the closed flow is on ${await focusOf(j.page)}`);
        check('closed: focus is not lost', await focusOf(j.page) !== 'body', await focusOf(j.page));
        nothingOrdered('closed', since, cart);
        if (check('closed: Place Order is usable again with the same form', await c.gateOpens(j.page), await c.visibleErrors(j.page))) await pay(j, 'closed, second attempt', { method, since });
        await j.close();
    },

    changes: async () => {
        onCleanup('coupons of the run', () => hyperionFixture('checkout-flow-fixture.php', '--remove'));
        hyperionFixture('checkout-flow-fixture.php', '--apply');
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const method = await choose(j, 'changes');
        if (!method) return j.close();
        const total = () => j.page.evaluate(() => document.querySelector('[data-hyperion-place-order] button')?.textContent.replace(/\s+/g, ' ').trim() ?? '');
        const first = await total();
        let asked = j.sessions.length;
        if (await j.page.locator('coupon-form input[name="coupon_code"]').count() === 0) await j.page.locator('coupon-form button').first().click();
        await j.page.fill('coupon-form input[name="coupon_code"]', 'HYPFLOW60');
        await j.page.locator('coupon-form hc-button[variant="primary"] button').click();
        await j.page.waitForFunction(() => document.querySelector('coupon-form code') !== null, null, { timeout: 30000 }).catch(() => {});
        await c.quiet(j, 2500);
        check('changes: the coupon changes the total and the Klarna session is asked again', await total() !== first && j.sessions.length > asked && j.sessions.at(-1)?.body?.client_token, `${first} -> ${await total()}, ${j.sessions.length - asked} session requests`);
        asked = j.sessions.length;
        await j.page.fill('#hc-shipping-street_0', 'Test Street 14');
        await j.page.locator('#hc-shipping-street_0').blur();
        await c.quiet(j, 2500);
        check('changes: another street asks for the Klarna session again', j.sessions.length > asked && j.sessions.at(-1)?.body?.client_token, `${j.sessions.length - asked} session requests`);
        const still = await j.page.locator(`#hc-pay-${method}`).isChecked().catch(() => false);
        if (check('changes: the method is still selected and Place Order usable', still && await c.gateOpens(j.page), `${still ? 'selected' : 'not selected'} ${await c.visibleErrors(j.page)}`)) {
            const order = await pay(j, 'changes', { method, since, expectCoupon: 'HYPFLOW60' });
            if (order) note(`changes: paid ${order.total} ${order.currency} after "${first}"`);
            const busiest = Math.max(...j.sessions.map((session) => j.sessions.filter((other) => other.at >= session.at && other.at < session.at + 10000).length));
            check('changes: a shopper who changes the cart and the address stays far below the budget of session requests', busiest * 3 <= SESSION_BUDGET, `${busiest} requests in the busiest 10 seconds, ${SESSION_BUDGET} allowed`);
        }
        await j.close();
    },

    virtual: async () => {
        const productPath = sql("select request_path from url_rewrite where entity_type = 'product' and redirect_type = 0 and metadata is null and entity_id = (select min(entity_id) from catalog_product_entity where type_id = 'virtual') order by url_rewrite_id limit 1");
        if (productPath === '') return skip('every check', 'the catalog has no virtual product');
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT, { product: `/${productPath}`, mode: 'billing' });
        const method = await choose(j, 'virtual');
        if (method) {
            const order = await pay(j, 'virtual', { method, since });
            if (order) note(`virtual: the order without shipping is ${order.state}`);
        }
        await j.close();
    },

    reload: async () => {
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        let method = await choose(j, 'reload');
        if (!method) return j.close();
        await j.page.reload({ waitUntil: 'load' });
        await c.quiet(j, 2500);
        const selected = await j.page.locator(`#hc-pay-${method}`).isChecked().catch(() => false);
        note(`reload: after the reload the method is ${selected ? 'still selected' : 'not selected (the selection is not written to the cart before the order)'}`);
        if (!selected) await c.selectPayment(j, method);
        const form = await formShown(j.page);
        if (check("reload: Klarna's form loads again and Place Order is usable", form && await c.gateOpens(j.page), await c.visibleErrors(j.page))) await pay(j, 'reload', { method, since });
        await j.close();
    },

    agreements: async () => {
        onCleanup('agreement of the run', removeAgreement);
        removeAgreement();
        sql(`insert into checkout_agreement (name, content, checkbox_text, is_active, is_html, mode) values ('${AGREEMENT}', 'Terms used by e2e/pw-compat-klarna.mjs. Safe to delete.', 'I agree to the e2e terms', 1, 0, 1)`);
        const id = sql(`select agreement_id from checkout_agreement where name = '${AGREEMENT}' order by agreement_id desc limit 1`);
        sql(`insert into checkout_agreement_store (agreement_id, store_id) values (${id}, 0)`);
        withConfig('checkout agreements on', { 'checkout/options/enable_agreements': '1' });
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const rows = await waitForRows(j.page);
        if (!check('agreements: a Klarna method is offered', rows.length > 0, (await c.offeredRows(j.page)).join(', '))) return j.close();
        await c.selectPayment(j, rows[0]);
        const box = j.page.locator(`#hc-agreement-${id}`);
        check('agreements: the box is shown and Place Order waits for it', await box.count() === 1 && !await c.gateOpens(j.page, 4000), await c.visibleErrors(j.page));
        await box.check();
        if (check('agreements: Place Order is usable once the box is ticked', await c.gateOpens(j.page), await c.visibleErrors(j.page))) {
            const order = await pay(j, 'agreements', { method: rows[0], since });
            const sent = j.bodies.filter((b) => /payment-information$/.test(b.url.split('?')[0]) && b.body?.paymentMethod).at(-1)?.body?.paymentMethod;
            if (order) check('agreements: the order request carries the agreement', String(sent?.extension_attributes?.agreement_ids ?? '') === String(id), JSON.stringify(sent?.extension_attributes ?? null));
        }
        await j.close();
    },

    currency: async () => {
        const allowed = configured('currency/options/allow', BASE_CURRENCY).split(',').filter((code) => code !== BASE_CURRENCY);
        if (allowed.length === 0) return skip('every check', `the store has one currency (${BASE_CURRENCY})`);
        const display = allowed.includes('USD') ? 'USD' : allowed[0];
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT, { currency: display });
        const rows = await waitForRows(j.page, 8000);
        if (rows.length === 0) {
            note(`currency: with ${display} displayed (base ${BASE_CURRENCY}) Klarna's extension offers no Klarna method for Italy`);
            check('currency: without a Klarna method the checkout still offers the others', (await c.offeredRows(j.page)).includes('checkmo'), (await c.offeredRows(j.page)).join(', '));
            return j.close();
        }
        const method = await choose(j, `currency ${display}`);
        if (method) {
            const order = await pay(j, `currency ${display}`, { method, since });
            if (order) note(`currency: displayed ${display}, base ${BASE_CURRENCY}: the order is ${order.total} ${order.currency} (base ${order.baseTotal} ${order.baseCurrency}), and Klarna authorized the order amount in ${order.currency}`);
        }
        await j.close();
    },

    callback: async () => {
        const line = 'registered an authorization callback';
        const before = logLines(line);
        const since = lastOrderId();
        const j = await atPayment(PEOPLE.IT);
        const rows = await waitForRows(j.page);
        const cart = await cartOf(j);
        if (!check('callback: a Klarna method is offered for the cart', rows.length > 0 && cart !== null, (await c.offeredRows(j.page)).join(', '))) return j.close();
        // What a session created outside the Hyperion checkout looks like: it registers the callback.
        sql(`update klarna_payments_quote set auth_callback_token = 'e2e-${RUN}' where quote_id = ${cart} and is_active = 1`);
        const method = await choose(j, 'callback');
        const records = sql(`select group_concat(concat(is_active, ':', if(ifnull(auth_callback_token, '') = '', 'none', 'callback')) order by payments_quote_id separator ' ') from klarna_payments_quote where quote_id = ${cart}`);
        // A session made for the default country of the store may stand before it: the address replaced that one.
        check('callback: the session with the callback is retired and the cart has a new one without', /^(0:none )?0:callback 1:none$/.test(records), records);
        check('callback: one line in the log says so', logLines(line) - before === 1, `${logLines(line) - before} lines`);
        if (method) await pay(j, 'callback', { method, since });
        await j.close();
    },

    a11y: async () => {
        const j = await atPayment(PEOPLE.IT);
        const rows = await waitForRows(j.page);
        if (!check('keyboard: a Klarna method is offered', rows.length > 0, (await c.offeredRows(j.page)).join(', '))) return j.close();
        const method = rows[0];
        await j.page.locator(`#hc-pay-${method}`).focus();
        await j.page.keyboard.press('Space');
        const selected = await j.page.locator(`#hc-pay-${method}`).isChecked();
        await formShown(j.page);
        await c.gateOpens(j.page);
        const group = await j.page.locator(`${TAG} [role="group"]`).getAttribute('aria-label').catch(() => null);
        check('keyboard: Space selects the row and the form is a named group', selected && group === 'Klarna payment details', `${selected ? 'selected' : 'not selected'}, group "${group}"`);
        const where = () => j.page.evaluate((tag) => {
            const e = document.activeElement;
            if (!e || e === document.body) return 'body';
            if (e.closest('[data-hyperion-place-order]')) return 'place-order';
            if (e.closest(tag)) return 'klarna-form';
            return `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ''}`;
        }, TAG);
        // What Klarna's form holds for the keyboard depends on the payment option: some forms are text only.
        const focusable = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
        const stops = await j.page.evaluate(([tag, selector]) => {
            const all = (node) => [...node.querySelectorAll('*')].flatMap((e) => [e, ...(e.shadowRoot ? all(e.shadowRoot) : [])]);
            return all(document.querySelector(`${tag} [role="group"]`)).filter((e) => e.matches(selector) && e.getClientRects().length > 0)
                .map((e) => `${e.tagName.toLowerCase()} "${(e.textContent || '').trim().slice(0, 30)}"`);
        }, [TAG, focusable]);
        for (const frame of j.page.frames()) {
            const inForm = await frame.frameElement().then((e) => e.evaluate((node, tag) => Boolean(node.closest(tag)) && node.getClientRects().length > 0 && node.getBoundingClientRect().height > 0, TAG), () => false);
            if (inForm) stops.push(...await frame.evaluate((selector) => [...document.querySelectorAll(selector)].filter((e) => e.getClientRects().length > 0).map((e) => `frame ${e.tagName.toLowerCase()} "${(e.textContent || '').trim().slice(0, 30)}"`), focusable).catch(() => []));
        }
        const walk = [];
        for (let i = 0; i < 40 && walk.at(-1) !== 'place-order'; i += 1) { await j.page.keyboard.press('Tab'); walk.push(await where()); }
        const short = walk.filter((stop, i) => stop !== walk[i - 1]);
        if (stops.length === 0) note('keyboard: Klarna\'s form for this payment option holds no tab stop');
        check("keyboard: Tab passes through the tab stops of Klarna's form and reaches Place Order", walk.at(-1) === 'place-order' && (stops.length === 0 || walk.includes('klarna-form')), `${short.join(' > ')} (tab stops of the form: ${stops.join(', ') || 'none'})`);
        clean(j, 'keyboard');
        await j.close();

        const phone = await atPayment(PEOPLE.IT, { journey: { viewport: { width: 320, height: 800 } } });
        if (!await choose(phone, '320 px')) return phone.close();
        const layout = await phone.page.evaluate((tag) => {
            const frame = [...document.querySelectorAll(`${tag} [role="group"] *`)].map((part) => part.getBoundingClientRect()).sort((a, b) => b.height - a.height)[0];
            return { page: document.documentElement.scrollWidth, left: Math.round(frame.left), right: Math.round(frame.right) };
        }, TAG);
        check("320 px: the page does not scroll sideways and Klarna's form fits", layout.page <= 320 && layout.left >= 0 && layout.right <= 320, JSON.stringify(layout));
        await shot(phone.page, 'a11y-320');
        clean(phone, '320 px');
        await phone.close();
    },
}, () => ({ base_currency: BASE_CURRENCY, known: knownGaps }));
