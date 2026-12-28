// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    createCheckoutError,
    createMockPaymentContext,
    createSnapshot,
    createSpy,
    mountPaymentElement,
} from '@magentofullstackdev/hyperion-checkout/testing';

import { klarnaAddress, sessionKey } from '../../view/frontend/web/js/hyperion/payments.js';
import { createFakeKlarna, sessionAnswer } from './fake-klarna.js';

const SESSION_PATH = 'hyperioncompatklarna/session/index';
const AFTER_ORDER_URL = 'https://shop.example/checkout/klarna/cookie/';
const SDK_URL = 'https://x.klarnacdn.net/kp/lib/v1/api.js';
const OPTIONS = { session_path: SESSION_PATH, after_order_url: AFTER_ORDER_URL, sdk_url: SDK_URL };
const PAY_LATER = { code: 'klarna_pay_later', title: 'Klarna' };
const PAY_NOW = { code: 'klarna_pay_now', title: 'Klarna' };
/** The total of the checkout the test kit starts with, in minor units. */
const AMOUNT = Math.round(createSnapshot().totals.display.grandTotal * 100);
const DEBOUNCE_MS = 400;
const LOAD_LIMIT_MS = 12000;

const LOAD_FAILED = 'Klarna could not be loaded. Please try again or choose another payment method.';
const NOT_AVAILABLE = 'Klarna is not available for this order. Please choose another payment method.';
const NOT_READY = 'Klarna is still loading. Please try again in a moment.';
const NOT_APPROVED = 'Klarna did not approve this purchase. Please choose another payment method.';
const DETAILS_REJECTED = 'Klarna could not use the address or contact details of this order. Please check them and try again.';
const NOT_COMPLETED = 'The Klarna purchase was not completed. Please try again.';

let klarna;
let tag;
let mounts;
let consoleSpies;
let copies = 0;

/** Let every pending promise callback run (no timer involved). */
async function flush() {
    for (let i = 0; i < 60; i += 1) await Promise.resolve();
}

/** Let the time of the debounce pass, and what follows it. */
async function debounce() {
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    await flush();
}

/**
 * The element's class from a fresh copy of its module, under a tag of its
 * own: the module keeps the loaded library and the token for the life of a
 * page, and every test is a new page.
 */
async function freshTag() {
    vi.resetModules();
    let elementClass = null;
    const get = vi.spyOn(customElements, 'get').mockReturnValue(undefined);
    const define = vi.spyOn(customElements, 'define').mockImplementation((_name, defined) => { elementClass = defined; });
    await import('../../view/frontend/web/js/hyperion/payments.js');
    get.mockRestore();
    define.mockRestore();
    copies += 1;
    const name = `compat-klarna-payments-copy-${copies}`;
    customElements.define(name, elementClass);
    return name;
}

function createContext({ session = sessionAnswer(), ...overrides } = {}) {
    const context = createMockPaymentContext({
        loadScript: createSpy(async () => klarna.install()),
        ...overrides,
    });
    context.answerStorefront(SESSION_PATH, session);
    return context;
}

/** Mount an element and wait until its first load went as far as it can. */
async function mount({ context = createContext(), method = PAY_LATER, options = OPTIONS } = {}) {
    const mounted = mountPaymentElement(tag, { context, method, options });
    mounts.push(mounted);
    await flush();
    return mounted;
}

/** An answer the test gives by hand: `{ answer, resolve, reject }`. */
function deferred() {
    const out = {};
    const promise = new Promise((resolve, reject) => Object.assign(out, { resolve, reject }));
    return Object.assign(out, { answer: () => promise });
}

const typesOf = (events) => events.all.map((event) => event.type.replace('hyperion-payment:', ''));
const detailsOf = (events, name) => events.of(`hyperion-payment:${name}`).map((event) => event.detail);
const sessions = (context) => context.calls.storefront.length;
const signal = () => new AbortController().signal;
const newCity = (city) => {
    const { shippingAddress } = createSnapshot({ shippingAddress: { city } });
    return { shippingAddress, billingAddress: shippingAddress };
};

async function rejectionOf(promise) {
    try {
        await promise;
    } catch (error) {
        return error;
    }
    throw new Error('the promise did not reject');
}

beforeEach(async () => {
    vi.useFakeTimers();
    klarna = createFakeKlarna();
    mounts = [];
    consoleSpies = ['log', 'info', 'debug', 'warn', 'error'].map((name) => vi.spyOn(console, name).mockImplementation(() => undefined));
    tag = await freshTag();
});

afterEach(() => {
    for (const mounted of mounts) mounted.unmount();
    vi.useRealTimers();
    delete window.Klarna;
});

describe('loading', () => {
    it('requests nothing and loads no script before the element is connected', async () => {
        const context = createContext();
        const element = document.createElement(tag);
        Object.assign(element, { context, options: OPTIONS, method: PAY_LATER, config: {}, token: null });
        await vi.advanceTimersByTimeAsync(5000);
        expect(context.calls.storefront).toEqual([]);
        expect(context.loadScript.calls).toEqual([]);

        document.body.append(element);
        await flush();
        expect(context.calls.storefront).toHaveLength(1);
        expect(context.loadScript.calls).toHaveLength(1);
        element.remove();
    });

    it('asks the controller of the options for the session, with a signal', async () => {
        const context = createContext();
        context.answerStorefront('other/session/path', sessionAnswer());
        await mount({ context, options: { ...OPTIONS, session_path: 'other/session/path' } });
        expect(context.calls.storefront).toEqual([
            { path: 'other/session/path', init: { method: 'POST', body: {}, signal: expect.any(AbortSignal) } },
        ]);
    });

    it('loads the library of the options through the checkout', async () => {
        const url = 'https://x.klarnacdn.example/api.js';
        const { context } = await mount({ options: { ...OPTIONS, sdk_url: url } });
        expect(context.loadScript.calls).toEqual([[url]]);
    });

    it('initializes the client token and loads the category of its method into its own container', async () => {
        const { element } = await mount();
        expect(klarna.argsOf('init')).toEqual([[{ client_token: 'client-token-1' }]]);
        expect(klarna.argsOf('load')).toEqual([[
            { container: expect.stringMatching(/^#./), payment_method_category: 'pay_later', purchase_amount: AMOUNT },
            {},
        ]]);
        const [{ container }] = klarna.argsOf('load')[0];
        expect(document.querySelector(container)).toBe(element.firstElementChild);
        expect(klarna.calls.map((call) => call.name)).toEqual(['init', 'load']);
    });

    it('names no amount for a checkout without totals', async () => {
        await mount({ context: createContext({ snapshot: createSnapshot({ totals: null }) }) });
        expect(klarna.argsOf('load')).toHaveLength(1);
        expect(klarna.argsOf('load')[0][0]).not.toHaveProperty('purchase_amount');
    });

    it('names the group that holds the form with a translated phrase', async () => {
        const { element } = await mount({ context: createContext({ phrases: { 'Klarna payment details': 'Dettagli Klarna' } }) });
        expect(element.querySelector('[role="group"]').getAttribute('aria-label')).toBe('Dettagli Klarna');
    });

    it('waits for a library that defines its global a moment after its script ran', async () => {
        const { events } = await mount({
            context: createContext({ loadScript: async () => { setTimeout(() => klarna.install(), 300); } }),
        });
        expect(typesOf(events)).toEqual([]);
        await vi.advanceTimersByTimeAsync(400);
        expect(typesOf(events)).toEqual(['ready', 'valid']);
    });

    it('reports ready once and valid after every load', async () => {
        const { context, events } = await mount();
        expect(typesOf(events)).toEqual(['ready', 'valid']);
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(typesOf(events)).toEqual(['ready', 'valid', 'valid']);
    });

    it('shares one library and one initialization between two rows with the same token', async () => {
        const context = createContext();
        const later = mountPaymentElement(tag, { context, method: PAY_LATER, options: OPTIONS });
        const now = mountPaymentElement(tag, { context, method: PAY_NOW, options: OPTIONS });
        mounts.push(later, now);
        await flush();
        expect(context.loadScript.calls).toHaveLength(1);
        expect(klarna.argsOf('init')).toHaveLength(1);
        const loads = klarna.argsOf('load').map(([options]) => options);
        expect(loads.map((options) => options.payment_method_category)).toEqual(['pay_later', 'pay_now']);
        expect(new Set(loads.map((options) => options.container)).size).toBe(2);
        expect(typesOf(later.events)).toEqual(['ready', 'valid']);
        expect(typesOf(now.events)).toEqual(['ready', 'valid']);
    });

    it('initializes a new token once', async () => {
        const { context } = await mount();
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: 'client-token-2' }));
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        expect(klarna.argsOf('load')).toHaveLength(3);
        expect(klarna.argsOf('init')).toEqual([[{ client_token: 'client-token-1' }], [{ client_token: 'client-token-2' }]]);
    });
});

describe('a cart Klarna has nothing for', () => {
    it.each([
        ['the extension refuses the store or the cart', sessionAnswer({ client_token: null, categories: [], reason: 'refused' })],
        ['its session belongs to another checkout', sessionAnswer({ client_token: null, categories: [], callback_enabled: true, reason: 'callback' })],
        ['its session is one of the express checkout', sessionAnswer({ client_token: null, categories: [], reason: 'express_session' })],
        ['the method is not among the categories', sessionAnswer({ categories: [{ code: 'klarna_pay_now', identifier: 'pay_now' }] })],
    ])('retires the method when %s, without loading the library', async (_name, session) => {
        const { events, context } = await mount({ context: createContext({ session }) });
        expect(detailsOf(events, 'error')).toEqual([{ message: NOT_AVAILABLE, fatal: true }]);
        expect(typesOf(events)).toEqual(['error']);
        expect(context.loadScript.calls).toEqual([]);
    });

    it('retires the method when Klarna asks to hide the form', async () => {
        klarna.answers.load = () => ({ show_form: false });
        const { element, events } = await mount();
        expect(detailsOf(events, 'error')).toEqual([{ message: NOT_AVAILABLE, fatal: true }]);
        expect(typesOf(events)).toEqual(['error']);
        expect(await element.validate()).toBe(false);
    });
});

describe('the message of a method that goes away', () => {
    it.each([
        ...['refused', 'callback', 'express_session'].map((reason) => [
            `the reason ${reason}`, sessionAnswer({ client_token: null, categories: [], reason }), true,
        ]),
        ['a missing category', sessionAnswer({ categories: [] }), true],
        ['a form Klarna hides', sessionAnswer(), false],
    ])('is the one of the event that removes the row and stands nowhere else, for %s', async (_name, session, showForm) => {
        klarna.answers.load = () => ({ show_form: showForm });
        const { events, context } = await mount({ context: createContext({ session }) });
        expect(detailsOf(events, 'error')).toEqual([{ message: NOT_AVAILABLE, fatal: true }]);
        // The checkout shows the message of the event: a banner with the same sentence would announce it twice.
        expect(context.errors).toEqual([]);
    });

    it('takes the message of an earlier failure away before the event', async () => {
        const context = createContext({ session: createCheckoutError('server', 'down', 500) });
        const { events } = await mount({ context });
        expect(detailsOf(events, 'error')).toEqual([{ message: LOAD_FAILED, fatal: false }]);
        const eventsBefore = [];
        context.setError.implement((message) => { eventsBefore.push([message, events.all.length]); });
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: null, categories: [], reason: 'refused' }));
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(eventsBefore).toEqual([[null, 1]]);
        expect(detailsOf(events, 'error').at(-1)).toEqual({ message: NOT_AVAILABLE, fatal: true });
    });

    it('stays when an order attempt finds out, which adds no other sentence', async () => {
        const context = createContext({ session: createCheckoutError('server', 'down', 500) });
        const { element, events } = await mount({ context });
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: null, categories: [], reason: 'refused' }));
        expect(await element.validate()).toBe(false);
        expect(detailsOf(events, 'error').at(-1)).toEqual({ message: NOT_AVAILABLE, fatal: true });
        expect(context.errors).toEqual([null]);
        expect(detailsOf(events, 'invalid')).toEqual([]);
    });

    it('is the one of the rejection when getPaymentData() finds out', async () => {
        const { element, context } = await mount();
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: null, categories: [], reason: 'refused' }));
        context.setSnapshot({ ...newCity('Lansing'), isPlacingOrder: true });
        const error = await rejectionOf(element.getPaymentData(signal()));
        // The checkout withdraws the row on the event and ends the step itself: the rejection is for a caller that waits on.
        expect(error).toMatchObject({ message: NOT_AVAILABLE, expected: true, reason: 'incomplete' });
        expect(context.errors).toEqual([]);
    });
});

describe('one sentence in one place', () => {
    const down = () => createCheckoutError('server', 'down', 500);

    it('a load that validate() started reports its failure through the invalid event only', async () => {
        const { element, events, context } = await mount({ context: createContext({ session: down() }) });
        expect(typesOf(events)).toEqual(['error']);
        expect(context.errors).toEqual([]);
        events.clear();
        expect(await element.validate()).toBe(false);
        // The banner of the first failure goes before the same sentence appears at the button.
        expect(context.errors).toEqual([null]);
        expect(typesOf(events)).toEqual(['invalid']);
        expect(detailsOf(events, 'invalid')).toEqual([{ message: LOAD_FAILED }]);
        expect(await element.validate()).toBe(false);
        expect(context.errors).toEqual([null]);
        expect(typesOf(events)).toEqual(['invalid', 'invalid']);
    });

    it('a load that getPaymentData() started reports its failure through the rejection only', async () => {
        const { element, events, context } = await mount();
        context.answerStorefront(SESSION_PATH, down());
        context.setSnapshot({ ...newCity('Lansing'), isPlacingOrder: true });
        events.clear();
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error.message).toBe(LOAD_FAILED);
        expect(typesOf(events)).toEqual([]);
        expect(context.errors).toEqual([]);
    });

    it('a load the shopper did not ask for with an order keeps its error event', async () => {
        const { events, context } = await mount();
        context.answerStorefront(SESSION_PATH, down());
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(detailsOf(events, 'error')).toEqual([{ message: LOAD_FAILED, fatal: false }]);
    });

    it('a failure of a change that validate() waited for ends in the invalid event, not in the banner', async () => {
        const { element, events, context } = await mount();
        context.answerStorefront(SESSION_PATH, down());
        context.setSnapshot(newCity('Lansing'));
        const valid = element.validate();
        await vi.advanceTimersByTimeAsync(1000);
        expect(await valid).toBe(false);
        expect(context.errors).toEqual([null]);
        expect(typesOf(events).slice(-2)).toEqual(['error', 'invalid']);
    });

    it.each([
        ['declined', { approved: false, show_form: false }],
        ['not completed', { approved: false, show_form: true }],
    ])('getPaymentData() takes the message of an earlier failure away before it reports a purchase that was %s', async (_name, answer) => {
        const { element, context } = await mount({ context: createContext({ session: down() }) });
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        klarna.answers.authorize = () => answer;
        await rejectionOf(element.getPaymentData(signal()));
        expect(context.errors).toEqual([null]);
    });

    it('a second press after a decline takes the message of the first one away before it repeats it', async () => {
        klarna.answers.authorize = () => ({ approved: false, show_form: false });
        const { element, events, context } = await mount();
        await rejectionOf(element.getPaymentData(signal()));
        expect(context.errors).toEqual([]);
        events.clear();
        const eventsBefore = [];
        context.setError.implement((message) => { eventsBefore.push([message, events.all.length]); });
        expect(await element.validate()).toBe(false);
        expect(eventsBefore).toEqual([[null, 0]]);
        expect(detailsOf(events, 'invalid')).toEqual([{ message: NOT_APPROVED }]);
    });

    it.each([
        ['the same row, started over by the checkout', PAY_LATER, true],
        ['another Klarna row', PAY_NOW, false],
    ])('a load that succeeds in a new element takes the message of the failed one away: %s', async (_name, method, removed) => {
        const context = createContext({ session: down() });
        const first = await mount({ context });
        expect(detailsOf(first.events, 'error')).toEqual([{ message: LOAD_FAILED, fatal: false }]);
        if (removed) first.unmount();
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        const second = await mount({ context, method });
        expect(typesOf(second.events)).toEqual(['ready', 'valid']);
        expect(context.errors).toEqual([null]);
    });

    it('a load that succeeds takes the message of the failed one before it away, once', async () => {
        const { events, context } = await mount();
        context.answerStorefront(SESSION_PATH, down());
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(typesOf(events).at(-1)).toBe('error');
        expect(context.errors).toEqual([]);
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        expect(typesOf(events).at(-1)).toBe('valid');
        expect(context.errors).toEqual([null]);
        context.setSnapshot(newCity('Flint'));
        await debounce();
        expect(sessions(context)).toBe(4);
        expect(context.errors).toEqual([null]);
    });

    it('a load that succeeds after a refused order leaves the message of the checkout alone', async () => {
        const { element, context } = await mount();
        context.setSnapshot({ isPlacingOrder: true });
        await element.getPaymentData(signal());
        element.orderFailed(createCheckoutError('server', 'refused', 400));
        context.setSnapshot({ isPlacingOrder: false });
        await debounce();
        expect(sessions(context)).toBe(2);
        expect(context.errors).toEqual([]);
    });

    it('a load that succeeds after the method was given up touches no message', async () => {
        const { events, context } = await mount();
        context.answerStorefront(SESSION_PATH, down());
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: null, categories: [], reason: 'refused' }));
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        context.setSnapshot(newCity('Flint'));
        await debounce();
        expect(typesOf(events).at(-1)).toBe('valid');
        // The one call took the message of the first failure away when the method was given up.
        expect(context.errors).toEqual([null]);
    });

    it('leaves a message alone that is not its own', async () => {
        const { element, context } = await mount({ context: createContext({ session: deferred().answer }) });
        const valid = element.validate();
        await vi.advanceTimersByTimeAsync(4000);
        expect(await valid).toBe(false);
        const controller = new AbortController();
        const data = rejectionOf(element.getPaymentData(controller.signal));
        controller.abort();
        await data;
        const again = element.validate();
        await vi.advanceTimersByTimeAsync(4000);
        await again;
        expect(context.errors).toEqual([]);
    });
});

describe('a form that cannot be loaded', () => {
    it.each([
        ['the session request fails', { session: createCheckoutError('server', 'down', 500) }],
        ...['error', 'not_available', 'no_cart'].map((reason) => [
            `there is no client token for the reason ${reason}`,
            { session: sessionAnswer({ client_token: null, categories: [], reason }) },
        ]),
        ['there is no client token and no reason', { session: sessionAnswer({ client_token: '', categories: [] }) }],
        ['the session answer is empty', { session: null }],
        ['the library does not load', { loadScript: async () => { throw new Error('blocked'); } }],
        ['the library never starts', { loadScript: async () => undefined }],
    ])('is reported, not as fatal, when %s', async (_name, overrides) => {
        const { events } = await mount({ context: createContext(overrides) });
        await vi.advanceTimersByTimeAsync(6000);
        expect(detailsOf(events, 'error')).toEqual([{ message: LOAD_FAILED, fatal: false }]);
        expect(typesOf(events)).toEqual(['error']);
    });

    it('asks for the library again after a failed download', async () => {
        const context = createContext({ loadScript: createSpy(async () => { throw new Error('blocked'); }) });
        const { element, host, events } = await mount({ context });
        context.loadScript.implement(async () => klarna.install());
        element.remove();
        host.append(element);
        await flush();
        expect(context.loadScript.calls).toHaveLength(2);
        expect(typesOf(events)).toEqual(['error', 'ready', 'valid']);
    });

    it('is loaded again by the next order attempt, which then goes through', async () => {
        const context = createContext();
        const { element, events } = await mount({ context });
        context.answerStorefront(SESSION_PATH, createCheckoutError('network', 'offline'));
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(typesOf(events)).toEqual(['ready', 'valid', 'error']);

        context.answerStorefront(SESSION_PATH, sessionAnswer());
        expect(await element.validate()).toBe(true);
        expect(sessions(context)).toBe(3);
        expect(typesOf(events).at(-1)).toBe('valid');
    });

    it('is loaded by the next order attempt after an answer without a token', async () => {
        const context = createContext({ session: sessionAnswer({ client_token: null, categories: [], reason: 'error' }) });
        const { element, events } = await mount({ context });
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        expect(await element.validate()).toBe(true);
        expect(typesOf(events)).toEqual(['error', 'ready', 'valid']);
    });

    it('is named as such, not as still loading, when the next order attempt cannot load it either', async () => {
        const { element, events, context } = await mount({ context: createContext({ session: createCheckoutError('server', 'down', 500) }) });
        expect(await element.validate()).toBe(false);
        expect(sessions(context)).toBe(2);
        expect(detailsOf(events, 'invalid')).toEqual([{ message: LOAD_FAILED }]);
    });

    it('is not asked for again, and reported once, by a change that is not part of the session', async () => {
        const context = createContext({ session: createCheckoutError('server', 'down', 500) });
        const { events } = await mount({ context });
        context.setSnapshot({ isPlacingOrder: true });
        context.setSnapshot({ isPlacingOrder: false });
        await debounce();
        expect(sessions(context)).toBe(1);
        expect(typesOf(events)).toEqual(['error']);
    });

    it('is reported when Klarna does not answer the load in twelve seconds, and the late answer is ignored', async () => {
        const callbacks = klarna.hold('load');
        const { element, events } = await mount();
        await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS - 1);
        expect(typesOf(events)).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        expect(detailsOf(events, 'error')).toEqual([{ message: LOAD_FAILED, fatal: false }]);
        callbacks[0]({ show_form: true });
        await flush();
        expect(typesOf(events)).toEqual(['error']);

        klarna.release('load');
        expect(await element.validate()).toBe(true);
        expect(typesOf(events)).toEqual(['error', 'ready', 'valid']);
    });

    it('is not reported once Klarna answered in time', async () => {
        const { events } = await mount();
        expect(vi.getTimerCount()).toBe(0);
        await vi.advanceTimersByTimeAsync(LOAD_LIMIT_MS * 2);
        expect(typesOf(events)).toEqual(['ready', 'valid']);
    });
});

describe('a change in the checkout', () => {
    const totals = (grandTotal, currency = 'USD') => ({ display: { currency, grandTotal }, base: { grandTotal } });

    it.each([
        ['address', newCity('Lansing')],
        ['region', { billingAddress: { region: 'Ohio', region_code: 'OH' } }],
        ['email address', { email: 'other@example.com' }],
        ['total', { totals: totals(61.5) }],
        ['display currency', { currency: { display: 'EUR' } }],
        ['shipping method', { shippingMethod: { carrier_code: 'tablerate', method_code: 'bestway' } }],
    ])('of the %s asks for the session again and loads the form for it', async (_name, change) => {
        const { context } = await mount();
        context.setSnapshot(change);
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
        expect(sessions(context)).toBe(1);
        await vi.advanceTimersByTimeAsync(1);
        await flush();
        expect(sessions(context)).toBe(2);
        expect(klarna.argsOf('load')).toHaveLength(2);
    });

    it('of the total reaches Klarna: its installments are worked out from the amount of the load', async () => {
        const { context } = await mount();
        // 46.10 * 100 is 4610.000000000001 for a computer, and 1.15 * 100 is 114.99999999999999.
        for (const grandTotal of [46.1, 1.15]) {
            context.setSnapshot({ totals: totals(grandTotal) });
            await debounce();
        }
        expect(klarna.argsOf('load').map(([options]) => options.purchase_amount)).toEqual([AMOUNT, 4610, 115]);
    });

    it('of the display currency names the amount the shopper sees', async () => {
        const { context } = await mount();
        context.setSnapshot({ currency: { display: 'EUR' }, totals: { display: { currency: 'EUR', grandTotal: 40.5 }, base: { grandTotal: 45 } } });
        await debounce();
        expect(klarna.argsOf('load').at(-1)[0].purchase_amount).toBe(4050);
    });

    it.each([
        ['the accepted agreements', { agreementsAccepted: false }],
        ['the selected payment method', { paymentMethod: 'klarna_pay_later' }],
        ['what blocks the order', { blocker: 'Accept the terms.' }],
        ['a write that changes nothing', { isSettling: true }, { isSettling: false }],
    ])('of %s asks for nothing', async (_name, ...changes) => {
        const { context } = await mount();
        for (const change of changes) context.setSnapshot(change);
        await debounce();
        expect(sessions(context)).toBe(1);
    });

    it('that is not part of the session asks for nothing while the form is loading', async () => {
        const session = deferred();
        const { context, events } = await mount({ context: createContext({ session: session.answer }) });
        context.setSnapshot({ agreementsAccepted: false });
        await vi.advanceTimersByTimeAsync(100);
        session.resolve(sessionAnswer());
        await debounce();
        expect(sessions(context)).toBe(1);
        expect(typesOf(events)).toEqual(['ready', 'valid']);
    });

    it('asks once for a burst of changes, after its last one', async () => {
        const { context } = await mount();
        for (const city of ['L', 'La', 'Lan', 'Lans', 'Lansing']) {
            context.setSnapshot(newCity(city));
            await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 100);
        }
        expect(sessions(context)).toBe(1);
        await vi.advanceTimersByTimeAsync(100);
        await flush();
        expect(sessions(context)).toBe(2);
    });

    it('that is taken back before the request asks for nothing', async () => {
        const { context } = await mount();
        const before = context.snapshot();
        context.setSnapshot(newCity('Lansing'));
        await vi.advanceTimersByTimeAsync(100);
        context.setSnapshot({ shippingAddress: before.shippingAddress, billingAddress: before.billingAddress });
        await debounce();
        expect(sessions(context)).toBe(1);
    });

    it('that is taken back during its request loads the form for the first state again', async () => {
        const { context, element } = await mount();
        const before = context.snapshot();
        const session = deferred();
        context.answerStorefront(SESSION_PATH, session.answer);
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.answerStorefront(SESSION_PATH, sessionAnswer());
        context.setSnapshot({ shippingAddress: before.shippingAddress, billingAddress: before.billingAddress });
        session.resolve(sessionAnswer());
        await debounce();
        expect(sessions(context)).toBe(3);
        await element.getPaymentData(signal());
        expect(sessions(context)).toBe(3);
    });

    it.each(['isSettling', 'isPlacingOrder'])('waits for the end of %s', async (flag) => {
        const { context } = await mount();
        context.setSnapshot({ ...newCity('Lansing'), [flag]: true });
        await debounce();
        expect(sessions(context)).toBe(1);
        context.setSnapshot({ [flag]: false });
        await debounce();
        expect(sessions(context)).toBe(2);
    });

    it.each(['isSettling', 'isPlacingOrder'])('waits for the end of %s that began after the change', async (flag) => {
        const { context } = await mount();
        context.setSnapshot(newCity('Lansing'));
        await vi.advanceTimersByTimeAsync(100);
        context.setSnapshot({ [flag]: true });
        await debounce();
        expect(sessions(context)).toBe(1);
        context.setSnapshot({ [flag]: false });
        await debounce();
        expect(sessions(context)).toBe(2);
    });

    it('that was on its way during the first request asks again once it settled, for the same state too', async () => {
        const { context, events } = await mount({ context: createContext({ snapshot: { isSettling: true } }) });
        expect(typesOf(events)).toEqual(['ready', 'valid']);
        context.setSnapshot({ agreementsAccepted: false });
        await debounce();
        expect(sessions(context)).toBe(1);
        context.setSnapshot({ isSettling: false });
        await debounce();
        expect(sessions(context)).toBe(2);
        context.setSnapshot({ agreementsAccepted: true });
        await debounce();
        expect(sessions(context)).toBe(2);
    });

    it('that settles while the first request still runs replaces that request', async () => {
        const session = deferred();
        const { context, events } = await mount({ context: createContext({ session: session.answer, snapshot: { isSettling: true } }) });
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: 'client-token-settled' }));
        context.setSnapshot({ isSettling: false });
        await debounce();
        session.resolve(sessionAnswer());
        await flush();
        expect(context.calls.storefront.map((call) => call.init.signal.aborted)).toEqual([true, false]);
        expect(klarna.argsOf('init')).toEqual([[{ client_token: 'client-token-settled' }]]);
        expect(typesOf(events)).toEqual(['ready', 'valid']);
    });

    it('asks for nothing while Klarna asks the shopper to confirm', async () => {
        const { context, element } = await mount();
        const callbacks = klarna.hold('authorize');
        const data = element.getPaymentData(signal());
        await flush();
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        expect(sessions(context)).toBe(1);
        callbacks[0]({ approved: true, show_form: true, authorization_token: 'auth-token-1' });
        await data;
    });

    it('asks for nothing while Klarna asks the shopper to confirm, when the change came just before', async () => {
        const { context, element } = await mount();
        context.setSnapshot(newCity('Lansing'));
        const callbacks = klarna.hold('authorize');
        const data = element.getPaymentData(signal());
        await flush();
        expect(callbacks).toHaveLength(1);
        expect(sessions(context)).toBe(2);
        await debounce();
        expect(sessions(context)).toBe(2);
        callbacks[0]({ approved: true, show_form: true, authorization_token: 'auth-token-1' });
        await data;
    });

    it('aborts the request of the change before it', async () => {
        const { context } = await mount();
        context.answerStorefront(SESSION_PATH, deferred().answer);
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        const [, older] = context.calls.storefront;
        expect(older.init.signal.aborted).toBe(false);
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        const [, , newer] = context.calls.storefront;
        expect(older.init.signal.aborted).toBe(true);
        expect(newer.init.signal.aborted).toBe(false);
    });

    it('never makes the form ready with an answer that comes after a newer one was asked for', async () => {
        const { context, element, events } = await mount();
        const older = deferred();
        const newer = deferred();
        context.answerStorefront(SESSION_PATH, older.answer);
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.answerStorefront(SESSION_PATH, newer.answer);
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        events.clear();

        older.resolve(sessionAnswer({ client_token: 'client-token-old' }));
        await flush();
        expect(typesOf(events)).toEqual([]);
        expect(klarna.argsOf('init')).toHaveLength(1);

        newer.resolve(sessionAnswer({ client_token: 'client-token-new' }));
        await flush();
        expect(typesOf(events)).toEqual(['valid']);
        expect(klarna.argsOf('init').at(-1)).toEqual([{ client_token: 'client-token-new' }]);
        expect(await element.validate()).toBe(true);
    });

    it('ignores the answer of an older form that Klarna gives after the newer one', async () => {
        const { context, events } = await mount();
        const callbacks = klarna.hold('load');
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        events.clear();
        callbacks[1]({ show_form: true });
        await flush();
        callbacks[0]({ show_form: false });
        await flush();
        expect(typesOf(events)).toEqual(['valid']);
    });
});

describe('leaving the page and coming back', () => {
    it('loads the form again, without a second ready', async () => {
        const { element, host, context, events } = await mount();
        element.remove();
        expect(context.subscriberCount()).toBe(0);
        host.append(element);
        expect(context.subscriberCount()).toBe(1);
        await flush();
        expect(sessions(context)).toBe(2);
        expect(klarna.argsOf('load')).toHaveLength(2);
        expect(element.children).toHaveLength(1);
        expect(typesOf(events)).toEqual(['ready', 'valid', 'valid']);
    });

    it('cancels the pending refresh', async () => {
        const { element, context } = await mount();
        context.setSnapshot(newCity('Lansing'));
        element.remove();
        await debounce();
        expect(sessions(context)).toBe(1);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('aborts the running request and ignores its answer', async () => {
        const session = deferred();
        const { element, context, events } = await mount({ context: createContext({ session: session.answer }) });
        element.remove();
        expect(context.calls.storefront[0].init.signal.aborted).toBe(true);
        session.resolve(sessionAnswer());
        await flush();
        expect(typesOf(events)).toEqual([]);
        expect(context.loadScript.calls).toEqual([]);
    });

    it('reports nothing when the running request rejects because it was aborted', async () => {
        const session = deferred();
        const { element, events } = await mount({ context: createContext({ session: session.answer }) });
        element.remove();
        session.reject(new DOMException('aborted', 'AbortError'));
        await flush();
        expect(typesOf(events)).toEqual([]);
        expect(consoleSpies.flatMap((spy) => spy.mock.calls)).toEqual([]);
    });
});

describe('validate()', () => {
    it('passes once the form is ready', async () => {
        const { element, events } = await mount();
        expect(await element.validate()).toBe(true);
        expect(detailsOf(events, 'invalid')).toEqual([]);
    });

    it('waits for a running load', async () => {
        const session = deferred();
        const { element } = await mount({ context: createContext({ session: session.answer }) });
        const settled = vi.fn();
        const valid = element.validate().finally(settled);
        await vi.advanceTimersByTimeAsync(1000);
        expect(settled).not.toHaveBeenCalled();
        session.resolve(sessionAnswer());
        expect(await valid).toBe(true);
    });

    it('waits for a pending refresh and for the load it starts', async () => {
        const { element, context } = await mount();
        context.setSnapshot(newCity('Lansing'));
        const session = deferred();
        context.answerStorefront(SESSION_PATH, session.answer);
        const settled = vi.fn();
        const valid = element.validate().finally(settled);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sessions(context)).toBe(2);
        expect(settled).not.toHaveBeenCalled();
        session.resolve(sessionAnswer());
        expect(await valid).toBe(true);
    });

    it('does not wait for the form of an older state that Klarna never answers', async () => {
        const { element, context } = await mount();
        klarna.hold('load');
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        const settled = vi.fn();
        const valid = element.validate().finally(settled);
        klarna.release('load');
        context.setSnapshot(newCity('Detroit'));
        await vi.advanceTimersByTimeAsync(DEBOUNCE_MS + 100);
        expect(settled).toHaveBeenCalled();
        expect(await valid).toBe(true);
    });

    it('answers within the five seconds of the checkout when the load does not end', async () => {
        const { element, events } = await mount({ context: createContext({ session: deferred().answer }) });
        const settled = vi.fn();
        const valid = element.validate().finally(settled);
        await vi.advanceTimersByTimeAsync(3999);
        expect(settled).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(settled).toHaveBeenCalled();
        expect(await valid).toBe(false);
        expect(detailsOf(events, 'invalid')).toEqual([{ message: NOT_READY }]);
    });

    it('starts no request once the element left the page', async () => {
        const { element, context } = await mount();
        element.remove();
        expect(await element.validate()).toBe(false);
        expect(sessions(context)).toBe(1);
    });
});

describe('getPaymentData()', () => {
    const approved = { approved: true, show_form: true, authorization_token: 'auth-token-1' };

    it('answers the token, the title and the logo of the category once Klarna approves', async () => {
        const { element } = await mount();
        expect(await element.getPaymentData(signal())).toEqual({
            additional_data: {
                method_title: 'Pay in 30 days',
                logo: 'https://x.klarnacdn.example/klarna_pay_later.svg',
                authorization_token: 'auth-token-1',
            },
        });
    });

    it('falls back to the title of the method and to an empty logo', async () => {
        const session = sessionAnswer({ categories: [{ code: 'klarna_pay_later', identifier: 'pay_later', title: '', logo: '' }] });
        const { element } = await mount({ context: createContext({ session }) });
        expect((await element.getPaymentData(signal())).additional_data).toMatchObject({ method_title: 'Klarna', logo: '' });
    });

    it('authorizes the category with both addresses of a consumer', async () => {
        const { element } = await mount();
        await element.getPaymentData(signal());
        const address = {
            given_name: 'Veronica',
            family_name: 'Costello',
            email: 'shopper@example.com',
            street_address: '6146 Honey Bluff Parkway',
            postal_code: '49628-7978',
            city: 'Calder',
            region: 'MI',
            phone: '(555) 229-3326',
            country: 'US',
        };
        expect(klarna.argsOf('authorize')).toEqual([[
            { payment_method_category: 'pay_later' },
            { billing_address: address, shipping_address: address, customer: { type: 'person' } },
        ]]);
    });

    it('sends no shipping address for a virtual cart', async () => {
        const { element } = await mount({ context: createContext({ snapshot: { isVirtual: true, shippingAddress: null } }) });
        await element.getPaymentData(signal());
        const [, data] = klarna.argsOf('authorize')[0];
        expect(Object.keys(data)).toEqual(['billing_address', 'customer']);
    });

    it('names the company of the billing address as the buyer in a business session', async () => {
        const { element } = await mount({
            context: createContext({
                session: sessionAnswer({ business: true }),
                snapshot: { billingAddress: { company: 'Acme Inc.' }, shippingAddress: { company: 'Warehouse' } },
            }),
        });
        await element.getPaymentData(signal());
        const [, data] = klarna.argsOf('authorize')[0];
        expect(data.customer).toEqual({ type: 'organization' });
        expect(data.billing_address.organization_name).toBe('Acme Inc.');
        expect(data.shipping_address.organization_name).toBe('Acme Inc.');
    });

    it.each([
        ['a business session without a company on the billing address', true, { shippingAddress: { company: 'Warehouse' } }],
        ['a consumer session with a company on the billing address', false, { billingAddress: { company: 'Acme Inc.' } }],
    ])('treats %s as a person', async (_name, business, snapshot) => {
        const { element } = await mount({ context: createContext({ session: sessionAnswer({ business }), snapshot }) });
        await element.getPaymentData(signal());
        const [, data] = klarna.argsOf('authorize')[0];
        expect(data.customer).toEqual({ type: 'person' });
        expect(data.billing_address).not.toHaveProperty('organization_name');
        expect(data.shipping_address).not.toHaveProperty('organization_name');
    });

    it('loads the form for the current state before it opens the purchase flow', async () => {
        const { element, context } = await mount();
        context.setSnapshot({ ...newCity('Lansing'), isPlacingOrder: true });
        const session = deferred();
        context.answerStorefront(SESSION_PATH, session.answer);
        const data = element.getPaymentData(signal());
        await flush();
        expect(sessions(context)).toBe(2);
        expect(klarna.argsOf('authorize')).toEqual([]);
        session.resolve(sessionAnswer());
        await data;
        expect(klarna.calls.map((call) => call.name)).toEqual(['init', 'load', 'load', 'authorize']);
        expect(klarna.argsOf('authorize')[0][1].billing_address.city).toBe('Lansing');
    });

    it('stops with an expected failure when that load fails', async () => {
        const { element, context } = await mount();
        context.setSnapshot({ ...newCity('Lansing'), isPlacingOrder: true });
        context.answerStorefront(SESSION_PATH, createCheckoutError('server', 'down', 500));
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error).toMatchObject({ message: LOAD_FAILED, expected: true, reason: 'incomplete' });
        expect(klarna.argsOf('authorize')).toEqual([]);
    });

    it('reports busy every two seconds while the purchase flow is open, then once that it is over', async () => {
        const { element, events } = await mount();
        const callbacks = klarna.hold('authorize');
        const data = element.getPaymentData(signal());
        await vi.advanceTimersByTimeAsync(9000);
        const busy = { busy: true, label: 'Waiting for Klarna' };
        expect(detailsOf(events, 'busy')).toEqual(Array(5).fill(busy));
        callbacks[0](approved);
        await data;
        await vi.advanceTimersByTimeAsync(9000);
        expect(detailsOf(events, 'busy')).toEqual([...Array(5).fill(busy), { busy: false }]);
    });

    describe('when Klarna declines the purchase', () => {
        async function declined() {
            klarna.answers.authorize = () => ({ approved: false, show_form: false });
            const mounted = await mount();
            mounted.error = await rejectionOf(mounted.element.getPaymentData(signal()));
            return mounted;
        }

        it('rejects with an expected failure, hides the form and reports it as invalid', async () => {
            const { element, events, error } = await declined();
            expect(error).toBeInstanceOf(Error);
            expect(error).toMatchObject({ message: NOT_APPROVED, expected: true, reason: 'declined' });
            expect(element.firstElementChild.hidden).toBe(true);
            expect(events.last('hyperion-payment:invalid').detail).toEqual({ message: NOT_APPROVED });
        });

        it('stays declined for the next attempts, which Klarna is not asked about', async () => {
            const { element, events } = await declined();
            events.clear();
            expect(await element.validate()).toBe(false);
            expect(detailsOf(events, 'invalid')).toEqual([{ message: NOT_APPROVED }]);
            const error = await rejectionOf(element.getPaymentData(signal()));
            expect(error).toMatchObject({ message: NOT_APPROVED, expected: true, reason: 'declined' });
            expect(klarna.argsOf('authorize')).toHaveLength(1);
        });

        it('is usable again after a later successful load', async () => {
            const { element, context } = await declined();
            klarna.answers.authorize = () => approved;
            context.setSnapshot(newCity('Lansing'));
            await debounce();
            expect(element.firstElementChild.hidden).toBe(false);
            expect(await element.validate()).toBe(true);
            expect((await element.getPaymentData(signal())).additional_data.authorization_token).toBe('auth-token-1');
        });
    });

    it.each([
        ['the shopper closes the window', { approved: false, show_form: true }],
        ['the approval carries no token', { approved: true, show_form: true }],
        ['the answer is empty', undefined],
        ['the answer names no refused detail', { approved: false, show_form: true, error: { invalid_fields: [] } }],
    ])('rejects with an expected failure and keeps the form when %s', async (_name, answer) => {
        const { element } = await mount();
        klarna.answers.authorize = () => answer;
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error).toMatchObject({ message: NOT_COMPLETED, expected: true, reason: 'canceled' });
        expect(element.firstElementChild.hidden).toBe(false);
        expect(await element.validate()).toBe(true);

        klarna.answers.authorize = () => approved;
        expect((await element.getPaymentData(signal())).additional_data.authorization_token).toBe('auth-token-1');
    });

    it('asks to check the details, without naming them, when Klarna refuses some of them', async () => {
        const { element } = await mount();
        klarna.answers.authorize = () => ({ approved: false, show_form: true, error: { invalid_fields: ['billing_address.phone'] } });
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error).toMatchObject({ message: DETAILS_REJECTED, expected: true, reason: 'incomplete' });
        expect(JSON.stringify([error.message, error])).not.toContain('phone');
        expect(element.firstElementChild.hidden).toBe(false);
        expect(await element.validate()).toBe(true);
    });

    it('stays declined when Klarna hides the form and names details too', async () => {
        const { element } = await mount();
        klarna.answers.authorize = () => ({ approved: false, show_form: false, error: { invalid_fields: ['billing_address.phone'] } });
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error).toMatchObject({ message: NOT_APPROVED, reason: 'declined' });
    });

    it('shows a phrase, never the text of the library, when the library throws', async () => {
        const { element, events } = await mount();
        klarna.answers.authorize = () => { throw new TypeError('internal detail'); };
        const error = await rejectionOf(element.getPaymentData(signal()));
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe(NOT_COMPLETED);
        // Not a routine outcome: the checkout logs it.
        expect(error.expected).toBeUndefined();
        expect(detailsOf(events, 'busy').at(-1)).toEqual({ busy: false });
    });

    it('rejects at once when the signal is already aborted', async () => {
        const { element } = await mount();
        const error = await rejectionOf(element.getPaymentData(AbortSignal.abort()));
        expect(error.name).toBe('AbortError');
        expect(klarna.argsOf('authorize')).toEqual([]);
    });

    it('rejects at once when the signal aborts while the form is loaded again, and opens no purchase flow', async () => {
        const { element, context } = await mount();
        const session = deferred();
        context.answerStorefront(SESSION_PATH, session.answer);
        context.setSnapshot({ ...newCity('Lansing'), isPlacingOrder: true });
        const controller = new AbortController();
        const data = rejectionOf(element.getPaymentData(controller.signal));
        await flush();
        controller.abort();
        const settled = vi.fn();
        data.then(settled);
        await flush();
        expect(settled).toHaveBeenCalled();
        expect((await data).name).toBe('AbortError');
        session.resolve(sessionAnswer());
        await flush();
        expect(klarna.argsOf('authorize')).toEqual([]);
        // The form itself went on loading: the next attempt finds it ready.
        expect(await element.validate()).toBe(true);
        expect(sessions(context)).toBe(2);
    });

    it('rejects when the signal aborts during the purchase flow, and ignores the late approval', async () => {
        const { element, events } = await mount();
        const callbacks = klarna.hold('authorize');
        const controller = new AbortController();
        const data = rejectionOf(element.getPaymentData(controller.signal));
        await flush();
        controller.abort();
        expect((await data).name).toBe('AbortError');
        expect(detailsOf(events, 'busy').at(-1)).toEqual({ busy: false });
        const before = events.all.length;
        callbacks[0](approved);
        await vi.advanceTimersByTimeAsync(5000);
        expect(events.all).toHaveLength(before);
    });
});

describe('the focus after the purchase flow', () => {
    let opener;
    let overlay;
    let focus;

    /** Press Place Order: the frame of Klarna's overlay takes the focus; `answer()` gives Klarna's answer. */
    async function openFlow() {
        opener = document.body.appendChild(document.createElement('button'));
        overlay = document.createElement('iframe');
        const { element } = await mount();
        const callbacks = klarna.hold('authorize');
        const controller = new AbortController();
        opener.focus();
        const data = element.getPaymentData(controller.signal).catch((error) => error);
        await flush();
        document.body.append(overlay);
        overlay.focus();
        expect(document.activeElement).toBe(overlay);
        focus = vi.spyOn(opener, 'focus');
        return { element, controller, data, answer: (result) => callbacks[0](result) };
    }

    afterEach(() => {
        opener?.remove();
        overlay?.remove();
    });

    it.each([
        ['declines', ({ answer }) => answer({ approved: false, show_form: false })],
        ['is closed by the shopper', ({ answer }) => answer({ approved: false, show_form: true })],
        ['is aborted', ({ controller }) => controller.abort()],
    ])('goes back to the element that had it when Klarna %s', async (_name, end) => {
        const flow = await openFlow();
        overlay.remove();
        expect(document.activeElement).toBe(document.body);
        end(flow);
        await flow.data;
        expect(document.activeElement).toBe(opener);
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
        await vi.advanceTimersByTimeAsync(1000);
        expect(focus).toHaveBeenCalledTimes(1);
    });

    it('goes back when the library throws', async () => {
        opener = document.body.appendChild(document.createElement('button'));
        const { element } = await mount();
        klarna.answers.authorize = () => {
            opener.blur();
            throw new Error('internal detail');
        };
        opener.focus();
        await rejectionOf(element.getPaymentData(signal()));
        expect(document.activeElement).toBe(opener);
    });

    /** The flow was closed; Klarna's frame is still in the page and holds the focus. */
    async function closedFlow() {
        const flow = await openFlow();
        flow.answer({ approved: false, show_form: true });
        await flow.data;
        expect(document.activeElement).toBe(overlay);
        return flow;
    }

    it('goes back when Klarna removes its overlay a moment after its answer', async () => {
        await closedFlow();
        await vi.advanceTimersByTimeAsync(450);
        expect(document.activeElement).toBe(overlay);
        overlay.remove();
        await vi.advanceTimersByTimeAsync(100);
        expect(document.activeElement).toBe(opener);
        expect(focus.mock.calls).toEqual([[{ preventScroll: true }]]);
    });

    it('goes back again when the overlay takes it once more before it leaves', async () => {
        const { answer, data } = await openFlow();
        overlay.remove();
        answer({ approved: false, show_form: true });
        await data;
        expect(document.activeElement).toBe(opener);
        await vi.advanceTimersByTimeAsync(50);
        document.body.append(overlay);
        overlay.focus();
        await vi.advanceTimersByTimeAsync(400);
        expect(document.activeElement).toBe(overlay);
        overlay.remove();
        expect(document.activeElement).toBe(document.body);
        await vi.advanceTimersByTimeAsync(100);
        expect(document.activeElement).toBe(opener);
        await vi.advanceTimersByTimeAsync(5000);
        expect(document.activeElement).toBe(opener);
        expect(focus).toHaveBeenCalledTimes(2);
    });

    it('is never pulled back from a field the shopper moved to, even once that field lets it go', async () => {
        await closedFlow();
        overlay.remove();
        await vi.advanceTimersByTimeAsync(100);
        expect(document.activeElement).toBe(opener);
        const field = document.body.appendChild(document.createElement('input'));
        field.focus();
        await vi.advanceTimersByTimeAsync(200);
        expect(document.activeElement).toBe(field);
        field.remove();
        await vi.advanceTimersByTimeAsync(5000);
        expect(document.activeElement).toBe(document.body);
        expect(focus).toHaveBeenCalledTimes(1);
    });

    it('goes back up to three seconds after the flow ended', async () => {
        await closedFlow();
        await vi.advanceTimersByTimeAsync(2950);
        overlay.remove();
        await vi.advanceTimersByTimeAsync(50);
        expect(document.activeElement).toBe(opener);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('is left alone later than that', async () => {
        await closedFlow();
        await vi.advanceTimersByTimeAsync(3000);
        overlay.remove();
        await vi.advanceTimersByTimeAsync(5000);
        expect(focus).not.toHaveBeenCalled();
    });

    it('is left alone once the element left the page', async () => {
        const { element } = await closedFlow();
        element.remove();
        overlay.remove();
        await vi.advanceTimersByTimeAsync(5000);
        expect(focus).not.toHaveBeenCalled();
    });

    it('is not moved while the flow is open', async () => {
        const { answer, data } = await openFlow();
        overlay.remove();
        await vi.advanceTimersByTimeAsync(5000);
        expect(focus).not.toHaveBeenCalled();
        answer({ approved: false, show_form: true });
        await data;
    });

    it('is not moved for the closed flow when the next one is already open', async () => {
        const { element } = await closedFlow();
        const controller = new AbortController();
        const next = element.getPaymentData(controller.signal).catch((error) => error);
        await flush();
        overlay.remove();
        await vi.advanceTimersByTimeAsync(1000);
        expect(focus).not.toHaveBeenCalled();
        controller.abort();
        await next;
    });

    it('is not moved when another element holds it', async () => {
        const { answer, data } = await openFlow();
        overlay.remove();
        const other = document.body.appendChild(document.createElement('input'));
        other.focus();
        answer({ approved: false, show_form: true });
        await data;
        await vi.advanceTimersByTimeAsync(1000);
        expect(document.activeElement).toBe(other);
        expect(focus).not.toHaveBeenCalled();
        other.remove();
    });

    it('stays where it is when the element that had it left the page', async () => {
        const { answer, data } = await openFlow();
        overlay.remove();
        opener.remove();
        answer({ approved: false, show_form: true });
        await data;
        await vi.advanceTimersByTimeAsync(1000);
        expect(document.activeElement).toBe(document.body);
        expect(focus).not.toHaveBeenCalled();
    });
});

describe('after the order request', () => {
    it('orderFailed() makes the next attempt ask for the session again before it asks Klarna for a new token', async () => {
        const { element, context } = await mount();
        await element.getPaymentData(signal());
        element.orderFailed(createCheckoutError('server', 'refused', 400));
        klarna.answers.authorize = () => ({ approved: true, show_form: true, authorization_token: 'auth-token-2' });
        expect((await element.getPaymentData(signal())).additional_data.authorization_token).toBe('auth-token-2');
        expect(sessions(context)).toBe(2);
        expect(klarna.calls.map((call) => call.name)).toEqual(['init', 'load', 'authorize', 'load', 'authorize']);
    });

    it('orderFailed() makes the next change of the checkout ask for the session again, once', async () => {
        const { element, context } = await mount();
        context.setSnapshot({ isPlacingOrder: true });
        await element.getPaymentData(signal());
        element.orderFailed(createCheckoutError('server', 'refused', 400));
        context.setSnapshot({ isPlacingOrder: false });
        await debounce();
        expect(sessions(context)).toBe(2);
        await element.getPaymentData(signal());
        expect(sessions(context)).toBe(2);
    });

    it.each([7, 0])('afterPlaceOrder() continues on the route of the options for the order id %d', async (orderId) => {
        const { element } = await mount();
        const order = { orderId, successUrl: 'https://shop.example/checkout/onepage/success/' };
        expect(await element.afterPlaceOrder(order)).toEqual({ action: 'redirect', url: AFTER_ORDER_URL });
    });
});

describe('messages and secrets', () => {
    it('writes no message and no live region into its own DOM', async () => {
        klarna.answers.authorize = () => ({ approved: false, show_form: false });
        const { element, context } = await mount();
        await rejectionOf(element.getPaymentData(signal()));
        await element.validate();
        context.answerStorefront(SESSION_PATH, createCheckoutError('server', 'down', 500));
        context.setSnapshot(newCity('Lansing'));
        await debounce();
        context.answerStorefront(SESSION_PATH, sessionAnswer({ client_token: null, reason: 'callback' }));
        context.setSnapshot(newCity('Detroit'));
        await debounce();
        expect(element.textContent).toBe('');
        expect(element.querySelectorAll('[role="alert"], [role="status"], [aria-live]')).toHaveLength(0);
        expect(element.children).toHaveLength(1);
    });

    it('dispatches only bubbling, composed events', async () => {
        const { element, events } = await mount();
        await element.getPaymentData(signal());
        expect(events.all.length).toBeGreaterThan(3);
        expect(events.all.every((event) => event.bubbles && event.composed && event.reachedHost)).toBe(true);
    });

    it('never writes the client token or the authorization token to the console', async () => {
        const clientToken = `eyJhbGciOiJSUzI1NiJ9.${'cGF5bWVudHM_'.repeat(30)}.c2lnbmF0dXJl-doNotLeak`;
        const authorizationToken = 'b4bd3423-24e3-doNotLeak';
        const context = createContext({ session: sessionAnswer({ client_token: clientToken }) });
        klarna.answers.init = () => { throw new Error(`Invalid client_token: ${clientToken}`); };
        const { element, host } = await mount({ context });
        const written = () => JSON.stringify(consoleSpies.flatMap((spy) => spy.mock.calls).map((args) => args.map(String)));
        // The failure itself is logged, as text.
        expect(written()).toContain('Invalid client_token');

        klarna.answers.init = () => undefined;
        klarna.answers.authorize = () => ({ approved: true, show_form: true, authorization_token: authorizationToken });
        element.remove();
        host.append(element);
        await flush();
        expect((await element.getPaymentData(signal())).additional_data.authorization_token).toBe(authorizationToken);
        element.orderFailed(createCheckoutError('server', 'refused', 400));
        klarna.answers.authorize = () => ({ approved: false, show_form: false, authorization_token: authorizationToken });
        await rejectionOf(element.getPaymentData(signal()));
        expect(written()).not.toContain('doNotLeak');
        expect(written()).not.toContain(clientToken.slice(0, 60));
    });
});

describe('klarnaAddress()', () => {
    const address = {
        prefix: 'Ms.',
        firstname: 'Ada',
        lastname: 'Rossi',
        company: 'Acme',
        street: ['Via Roma 1', 'Scala B'],
        city: 'Torino',
        postcode: '10121',
        country_id: 'IT',
        region: 'Torino',
        region_code: 'TO',
        telephone: '+39 011 0000000',
    };

    it('maps every field to its name at Klarna', () => {
        expect(klarnaAddress(address, 'ada@example.com', true)).toEqual({
            title: 'Ms.',
            given_name: 'Ada',
            family_name: 'Rossi',
            email: 'ada@example.com',
            organization_name: 'Acme',
            street_address: 'Via Roma 1',
            street_address2: 'Scala B',
            postal_code: '10121',
            city: 'Torino',
            region: 'TO',
            phone: '+39 011 0000000',
            country: 'IT',
        });
    });

    it.each([
        [['Via Roma 1'], undefined],
        [['Via Roma 1', ''], undefined],
        [['Via Roma 1', 'Scala B', 'Interno 4'], 'Scala B Interno 4'],
        [['Via Roma 1', '', 'Interno 4'], 'Interno 4'],
    ])('joins the street lines after the first: %j', (street, second) => {
        const mapped = klarnaAddress({ ...address, street }, 'ada@example.com', false);
        expect(mapped.street_address).toBe('Via Roma 1');
        expect(mapped.street_address2).toBe(second);
        expect('street_address2' in mapped).toBe(second !== undefined);
    });

    it('leaves missing and blank values out', () => {
        const mapped = klarnaAddress({ firstname: 'Ada', lastname: ' ', street: [], city: '', postcode: null, country_id: 'IT' }, '', true);
        expect(mapped).toEqual({ given_name: 'Ada', country: 'IT' });
    });

    it('uses the region name only without a region code', () => {
        expect(klarnaAddress({ ...address, region_code: undefined }, '', false).region).toBe('Torino');
        expect(klarnaAddress({ ...address, region_code: '' }, '', false).region).toBe('Torino');
    });

    it('names no company for a consumer session', () => {
        expect(klarnaAddress(address, '', false)).not.toHaveProperty('organization_name');
    });

    it('answers null without an address', () => {
        expect(klarnaAddress(null, 'ada@example.com', true)).toBeNull();
    });
});

describe('sessionKey()', () => {
    it('is the same for the same cart and copes with a checkout that has no address and no totals yet', () => {
        expect(sessionKey(createSnapshot())).toBe(sessionKey(createSnapshot({ agreementsAccepted: false, isSettling: true })));
        const empty = createSnapshot({ shippingAddress: null, billingAddress: null, shippingMethod: null, totals: null, items: [] });
        expect(sessionKey(empty)).not.toBe(sessionKey(createSnapshot()));
    });

    const [item] = createSnapshot().items;
    const addressParts = {
        'first name': { firstname: 'Ada' },
        'last name': { lastname: 'Rossi' },
        company: { company: 'Acme Inc.' },
        'street line': { street: ['1 Other Street'] },
        'second street line': { street: ['6146 Honey Bluff Parkway', 'Suite 2'] },
        city: { city: 'Lansing' },
        postcode: { postcode: '48201' },
        country: { country_id: 'CA' },
        'region code': { region_code: 'OH' },
        telephone: { telephone: '(555) 000-0000' },
    };

    it.each([
        ...['shippingAddress', 'billingAddress'].flatMap((address) => Object.entries(addressParts)
            .map(([part, change]) => [`the ${part} of the ${address}`, { [address]: change }])),
        ['the email address', { email: 'other@example.com' }],
        ['the display currency', { currency: { display: 'EUR' } }],
        ['the base currency', { currency: { base: 'EUR' } }],
        ['the carrier', { shippingMethod: { carrier_code: 'tablerate' } }],
        ['the shipping method', { shippingMethod: { method_code: 'bestway' } }],
        ['the sku of an item', { items: [{ ...item, sku: 'OTHER' }] }],
        ['the quantity of an item', { items: [{ ...item, qty: 2 }] }],
        ['the row total of an item', { items: [{ ...item, base_row_total: 40 }] }],
        ['the base grand total', { totals: { base: { grandTotal: 61.5 } } }],
        ['the display grand total', { totals: { display: { grandTotal: 61.5 } } }],
    ])('changes with %s alone', (_name, change) => {
        expect(sessionKey(createSnapshot(change))).not.toBe(sessionKey(createSnapshot()));
    });

    it('uses the region name where there is no region code', () => {
        const key = (region) => sessionKey(createSnapshot({ shippingAddress: { region, region_code: null } }));
        expect(key('Torino')).not.toBe(key('Milano'));
    });
});
