// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * A stand-in for Klarna's library: `install()` defines
 * `window.Klarna.Payments` like the real script does and every call is
 * recorded. The callbacks run asynchronously with what the test programmed
 * in `answers`; `hold(name)` keeps the callbacks of `name` until the test
 * runs them itself.
 */
export function createFakeKlarna() {
    /** Every call in order: `{ name, args }`, the callback left out. */
    const calls = [];
    /** Callbacks kept back, by call name. */
    const held = new Map();

    const answers = {
        init: () => undefined,
        load: () => ({ show_form: true }),
        authorize: () => ({ approved: true, show_form: true, authorization_token: 'auth-token-1' }),
    };

    function answer(name, args, callback) {
        calls.push({ name, args });
        const result = answers[name](...args);
        const waiting = held.get(name);
        if (waiting) waiting.push(callback);
        else queueMicrotask(() => callback(result));
    }

    const payments = {
        init(options) {
            calls.push({ name: 'init', args: [options] });
            answers.init(options);
        },
        load: (options, data, callback) => answer('load', [options, data], callback),
        authorize: (options, data, callback) => answer('authorize', [options, data], callback),
    };

    return {
        calls,
        answers,
        install() {
            window.Klarna = { Payments: payments };
        },
        /** The argument lists of the calls of `name`. */
        argsOf: (name) => calls.filter((call) => call.name === name).map((call) => call.args),
        /** Keep the callbacks of the next `name` calls; the returned list holds them, the oldest first. */
        hold(name) {
            const callbacks = [];
            held.set(name, callbacks);
            return callbacks;
        },
        /** Answer the next `name` calls again. */
        release(name) {
            held.delete(name);
        },
    };
}

const TITLES = {
    klarna_pay_later: 'Pay in 30 days',
    klarna_pay_now: 'Pay now',
};

/** What the session controller of this module answers for a cart Klarna accepts. */
export function sessionAnswer(overrides = {}) {
    return {
        client_token: 'client-token-1',
        categories: Object.entries(TITLES).map(([code, title]) => ({
            code,
            identifier: code.slice('klarna_'.length),
            title,
            logo: `https://x.klarnacdn.example/${code}.svg`,
        })),
        business: false,
        callback_enabled: false,
        ...overrides,
    };
}
