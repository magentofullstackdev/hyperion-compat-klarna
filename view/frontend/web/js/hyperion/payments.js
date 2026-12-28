// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

// <compat-klarna-payments>: Klarna Payments as a payment method of the
// Hyperion checkout, for the method codes "klarna_<category>" of Klarna's own
// Magento extension. Written against the public element contract of the
// checkout only: no framework, no dependency, no build step.
//
// - Nothing of Klarna is requested before the element is connected, which the
//   checkout does when the shopper selects a Klarna method.
// - The client token comes from a controller of this module, for the cart of
//   the browser session, and is asked for again whenever the checkout changes
//   something the Klarna session is built from.
// - Before the order, getPaymentData() opens Klarna's purchase flow. An
//   approved purchase gives a single use authorization token, which travels
//   with the order request; the store creates the Klarna order with it.
// - After the order, afterPlaceOrder() sends the shopper to the route of
//   Klarna's extension that passes through Klarna and ends on the success page.
// - The element has no message line of its own. The checkout shows and announces
//   the message of a rejection, of an `invalid` event and of an `error` event, a
//   fatal one that withdraws the row included.

const METHOD_PREFIX = 'klarna_';
const DEFAULT_SDK_URL = 'https://x.klarnacdn.net/kp/lib/v1/api.js';
const DEFAULT_SESSION_PATH = 'hyperioncompatklarna/session/index';

const HEARTBEAT_MS = 2000;
// A burst of edits (typing an address) asks for one session, after it ends.
const REFRESH_DELAY_MS = 400;
// validate() may wait this long for a refresh in flight; the checkout gives it 5 s.
const VALIDATE_WAIT_MS = 4000;
// The library defines its global when it runs; this covers a build that does it a moment later.
const SDK_GLOBAL_WAIT_MS = 5000;
// Klarna's form counts as failed after this long; the checkout waits 15 s for the first `ready`.
const LOAD_LIMIT_MS = 12000;
// Klarna's overlay may take the focus again after the answer and is removed a moment later: the focus is watched meanwhile.
const FOCUS_CHECK_MS = 100;
const FOCUS_WATCH_MS = 3000;
// Answers of the session controller that stay true for this cart: any other missing token may pass.
const FINAL_REASONS = ['refused', 'callback', 'express_session'];

const PHRASE = Object.freeze({
    groupName: 'Klarna payment details',
    loadFailed: 'Klarna could not be loaded. Please try again or choose another payment method.',
    notAvailable: 'Klarna is not available for this order. Please choose another payment method.',
    notReady: 'Klarna is still loading. Please try again in a moment.',
    notApproved: 'Klarna did not approve this purchase. Please choose another payment method.',
    notCompleted: 'The Klarna purchase was not completed. Please try again.',
    detailsRejected: 'Klarna could not use the address or contact details of this order. Please check them and try again.',
    authorizing: 'Waiting for Klarna',
});

/**
 * For the page, shared by every Klarna row: one library, one initialized client
 * token, and whether the checkout shows a message of a row in its banner. The
 * checkout starts a failed row over with a new element, and the shopper may
 * choose the other row: whichever loads next takes that message away.
 */
const shared = { sdk: null, token: null, banner: false };
let mounts = 0;

function textOrNull(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    return text === '' ? null : text;
}

function abortError() {
    return new DOMException('The payment step was aborted.', 'AbortError');
}

/** A routine outcome: the checkout shows the message and logs nothing. */
function expectedFailure(message, reason) {
    return Object.assign(new Error(message), { expected: true, reason });
}

function wait(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/** `promise`, or a rejection with an AbortError as soon as `signal` fires. */
function abortable(promise, signal) {
    if (!signal) return promise;
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(abortError());
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
}

/** An address of the checkout in the field names of Klarna Payments; absent values are left out. */
export function klarnaAddress(address, email, business) {
    if (!address) return null;
    const fields = {
        given_name: textOrNull(address.firstname),
        family_name: textOrNull(address.lastname),
        email: textOrNull(email),
        title: textOrNull(address.prefix),
        street_address: textOrNull(address.street?.[0]),
        street_address2: textOrNull(address.street?.slice(1).filter((line) => textOrNull(line) !== null).join(' ')),
        postal_code: textOrNull(address.postcode),
        city: textOrNull(address.city),
        region: textOrNull(address.region_code) ?? textOrNull(address.region),
        phone: textOrNull(address.telephone),
        country: textOrNull(address.country_id),
        // A company name on a consumer session would make Klarna offer business methods.
        organization_name: business ? textOrNull(address.company) : null,
    };
    return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
}

/** Everything of the checkout the Klarna session of the cart is built from. */
export function sessionKey(snapshot) {
    const address = (a) => (a
        ? [a.firstname, a.lastname, a.company ?? '', (a.street ?? []).join('|'), a.city, a.postcode, a.country_id, a.region_code ?? a.region ?? '', a.telephone ?? '']
        : null);
    return JSON.stringify([
        snapshot.email,
        snapshot.currency?.display,
        snapshot.currency?.base,
        address(snapshot.shippingAddress),
        address(snapshot.billingAddress),
        snapshot.shippingMethod ? [snapshot.shippingMethod.carrier_code, snapshot.shippingMethod.method_code] : null,
        (snapshot.items ?? []).map((item) => [item.sku, item.qty, item.base_row_total]),
        snapshot.totals ? [snapshot.totals.base.grandTotal, snapshot.totals.display.grandTotal] : null,
    ]);
}

/**
 * The total the shopper sees, in minor units; null while the checkout has none. Klarna's form asks for a new sentence
 * (its installments) only when this amount changes: a new session for the new total is not enough.
 */
function purchaseAmount(snapshot) {
    const total = snapshot.totals?.display?.grandTotal;
    return Number.isFinite(total) ? Math.round(total * 100) : null;
}

class CompatKlarnaPayments extends HTMLElement {
    /** The major of the element contract this element was written for. */
    static hyperionApi = '1';

    #mount = null;
    #unsubscribe = null;
    #timer = null;
    /** The refresh in flight, or null. */
    #refreshing = null;
    #controller = null;
    /** The key of the checkout state the last session was asked for; null when it has to be asked for again. */
    #requestedKey = null;
    #ready = false;
    #announcedReady = false;
    /** Klarna asked to hide the form for this purchase; lifted by the next successful load. */
    #declined = false;
    #business = false;
    #title = null;
    #logo = null;
    #authorizing = false;
    #focusWatch = null;
    /** The method was given up: the checkout has its message. */
    #retired = false;

    connectedCallback() {
        if (!this.#mount) {
            mounts += 1;
            this.#mount = document.createElement('div');
            this.#mount.id = `compat-klarna-payments-${mounts}`;
            this.#mount.setAttribute('role', 'group');
            this.#mount.setAttribute('aria-label', this.#t(PHRASE.groupName));
            this.#mount.style.minHeight = '3rem';
            this.append(this.#mount);
        }
        this.#unsubscribe ??= this.context.subscribe((snapshot) => this.#changed(snapshot));
        // Always: Klarna's frame does not survive leaving the document with the row.
        this.#refresh();
    }

    disconnectedCallback() {
        this.#unsubscribe?.();
        this.#unsubscribe = null;
        clearTimeout(this.#timer);
        this.#timer = null;
        clearInterval(this.#focusWatch);
        this.#controller?.abort();
        this.#ready = false;
    }

    async validate() {
        // A form that could not be loaded is asked for again by the next order attempt.
        if (!this.#ready && !this.#refreshing && !this.#timer && this.isConnected) this.#refresh({ forOrder: true });
        if (this.#refreshing || this.#timer) {
            await Promise.race([this.#settled(), wait(VALIDATE_WAIT_MS)]);
        }
        if (this.#ready && !this.#declined) return true;
        // The message of a method that is gone stands already, and the row it could be shown for does not.
        if (this.#retired) return false;
        this.#clearBanner();
        this.#emit('hyperion-payment:invalid', { message: this.#t(this.#declined ? PHRASE.notApproved : this.#missing) });
        return false;
    }

    async getPaymentData(signal) {
        this.#clearBanner();
        try {
            return await this.#purchase(signal);
        } catch (error) {
            // The checkout shows the message of a rejection in its banner; an aborted step gets a text of its own.
            shared.banner = !signal?.aborted;
            throw error;
        }
    }

    async #purchase(signal) {
        if (signal?.aborted) throw abortError();
        if (this.#declined) throw expectedFailure(this.#t(PHRASE.notApproved), 'declined');
        const snapshot = this.context.snapshot();
        if (!this.#ready || this.#requestedKey !== sessionKey(snapshot)) {
            // Something changed after the form was loaded: Klarna must see the same cart as the order.
            await abortable(this.#refresh({ forOrder: true }), signal);
            if (signal?.aborted) throw abortError();
            if (!this.#ready) throw expectedFailure(this.#t(this.#missing), 'incomplete');
        }
        const result = await this.#authorize(snapshot, signal);
        if (result.approved && typeof result.authorization_token === 'string' && result.authorization_token !== '') {
            // The same three keys Klarna's extension receives from its own checkout.
            return {
                additional_data: {
                    method_title: this.#title ?? this.method?.title ?? '',
                    logo: this.#logo ?? '',
                    authorization_token: result.authorization_token,
                },
            };
        }
        if (result.show_form === false) {
            // Klarna's answer for this purchase is final: the form goes, the shopper picks another method.
            this.#declined = true;
            this.#mount.hidden = true;
            this.#emit('hyperion-payment:invalid', { message: this.#t(PHRASE.notApproved) });
            throw expectedFailure(this.#t(PHRASE.notApproved), 'declined');
        }
        if (Array.isArray(result.error?.invalid_fields) && result.error.invalid_fields.length > 0) {
            // Klarna names the fields in its own terms: the shopper gets a phrase.
            throw expectedFailure(this.#t(PHRASE.detailsRejected), 'incomplete');
        }
        throw expectedFailure(this.#t(PHRASE.notCompleted), 'canceled');
    }

    /**
     * The token went with the refused order and is kept nowhere here. The cart
     * may have changed on the server meanwhile, which the checkout state does
     * not always show: the session is asked for again before the next
     * authorization, with the next change of the checkout or by that attempt.
     */
    orderFailed() {
        this.#requestedKey = null;
    }

    afterPlaceOrder() {
        const url = textOrNull(this.options?.after_order_url);
        return url ? { action: 'redirect', url } : { action: 'success' };
    }

    /** Klarna's purchase flow; resolves with Klarna's answer, rejects when the step is aborted. */
    #authorize(snapshot, signal) {
        const billing = klarnaAddress(snapshot.billingAddress, snapshot.email, this.#business);
        const shipping = snapshot.isVirtual ? null : klarnaAddress(snapshot.shippingAddress, snapshot.email, this.#business);
        const data = {};
        if (billing) data.billing_address = billing;
        if (shipping) {
            // One buyer: the company of the billing address, when there is one, is the buyer of the delivery too.
            if (billing?.organization_name) shipping.organization_name = billing.organization_name;
            else delete shipping.organization_name;
            data.shipping_address = shipping;
        }
        data.customer = { type: billing?.organization_name ? 'organization' : 'person' };
        const opener = document.activeElement;
        this.#authorizing = true;
        const beat = () => this.#emit('hyperion-payment:busy', { busy: true, label: this.#t(PHRASE.authorizing) });
        beat();
        const heartbeat = setInterval(beat, HEARTBEAT_MS);
        const answered = new Promise((resolve, reject) => {
            try {
                window.Klarna.Payments.authorize({ payment_method_category: this.#category }, data, (answer) => resolve(answer ?? {}));
            } catch (error) {
                // The checkout shows the message of a rejection: a phrase, not the text of the library.
                reject(new Error(this.#t(PHRASE.notCompleted), { cause: error }));
            }
        });
        return abortable(answered, signal).finally(() => {
            clearInterval(heartbeat);
            this.#authorizing = false;
            this.#emit('hyperion-payment:busy', { busy: false });
            this.#giveFocusBack(opener);
        });
    }

    /**
     * Klarna's overlay takes the focus and is removed with it. For a short
     * while after the flow, a focus nothing holds goes back to where it was; a
     * frame may hold it for now. Ends for good once the shopper is elsewhere.
     */
    #giveFocusBack(opener) {
        clearInterval(this.#focusWatch);
        if (!(opener instanceof HTMLElement) || opener === document.body || !this.isConnected) return;
        const deadline = Date.now() + FOCUS_WATCH_MS;
        const check = () => {
            const holder = document.activeElement;
            const lost = holder === null || holder === document.body;
            const elsewhere = !lost && holder !== opener && !(holder instanceof HTMLIFrameElement);
            if (this.#authorizing || !opener.isConnected || elsewhere) {
                clearInterval(this.#focusWatch);
                return;
            }
            if (lost) opener.focus({ preventScroll: true });
            if (Date.now() >= deadline) clearInterval(this.#focusWatch);
        };
        this.#focusWatch = setInterval(check, FOCUS_CHECK_MS);
        check();
    }

    get #code() {
        return String(this.method?.code ?? '');
    }

    get #category() {
        return this.#code.slice(METHOD_PREFIX.length);
    }

    /** Why there is no usable form: the method is gone, a load is still on its way, or the last one failed. */
    get #missing() {
        if (this.#retired) return PHRASE.notAvailable;
        return this.#refreshing || this.#timer ? PHRASE.notReady : PHRASE.loadFailed;
    }

    #changed(snapshot) {
        clearTimeout(this.#timer);
        this.#timer = null;
        if (!this.isConnected || this.#authorizing || snapshot.isPlacingOrder || snapshot.isSettling) return;
        if (sessionKey(snapshot) === this.#requestedKey) return;
        this.#timer = setTimeout(() => {
            this.#timer = null;
            this.#refresh();
        }, REFRESH_DELAY_MS);
    }

    /** Resolves once no refresh is pending or in flight. */
    async #settled() {
        while (this.#refreshing || this.#timer) {
            await (this.#refreshing ?? wait(50));
        }
    }

    /**
     * Asks for the session of the cart as it is now and loads Klarna's form for
     * it. Never rejects. `forOrder`: an order attempt started it and reports a
     * failure itself, so that one sentence is not announced twice.
     */
    #refresh({ forOrder = false } = {}) {
        clearTimeout(this.#timer);
        this.#timer = null;
        this.#controller?.abort();
        const controller = new AbortController();
        this.#controller = controller;
        const snapshot = this.context.snapshot();
        // While a write is on its way the server may still answer for the cart before it: ask again once it settled.
        this.#requestedKey = snapshot.isSettling ? null : sessionKey(snapshot);
        const run = this.#load(controller.signal, snapshot)
            .catch((error) => {
                if (controller.signal.aborted) return;
                this.#ready = false;
                // A message of the library may quote the client token: a run that long is left out.
                const reason = String(error?.message ?? '').replace(/[\w.~+/=-]{60,}/g, '...');
                console.error(`compat-klarna-payments: ${error?.name ?? 'Error'}: ${reason}`);
                if (forOrder) return;
                shared.banner = true;
                this.#emit('hyperion-payment:error', { message: this.#t(PHRASE.loadFailed), fatal: false });
            })
            .finally(() => {
                if (this.#refreshing === run) this.#refreshing = null;
            });
        this.#refreshing = run;
        return run;
    }

    async #load(signal, snapshot) {
        this.#ready = false;
        this.#retired = false;
        const session = await this.context.storefront(textOrNull(this.options?.session_path) ?? DEFAULT_SESSION_PATH, { method: 'POST', signal });
        if (signal.aborted) return;
        const token = textOrNull(session?.client_token);
        if (token === null && !FINAL_REASONS.includes(session?.reason)) {
            throw new Error(`no Klarna session (${textOrNull(session?.reason) ?? 'no reason given'})`);
        }
        const category = Array.isArray(session.categories) ? session.categories.find((entry) => entry?.code === this.#code) : null;
        if (token === null || !category) {
            this.#retire();
            return;
        }
        this.#business = session.business === true;
        this.#title = textOrNull(category.title);
        this.#logo = textOrNull(category.logo);
        shared.sdk ??= this.#loadSdk().catch((error) => {
            shared.sdk = null;
            throw error;
        });
        const payments = await shared.sdk;
        if (signal.aborted) return;
        if (shared.token !== token) {
            payments.init({ client_token: token });
            shared.token = token;
        }
        const answer = await this.#loadForm(payments, signal, purchaseAmount(snapshot));
        if (signal.aborted) return;
        if (answer.show_form === false) {
            this.#retire();
            return;
        }
        this.#mount.hidden = false;
        this.#declined = false;
        this.#ready = true;
        // What an earlier failure said is no longer true.
        this.#clearBanner();
        if (!this.#announcedReady) {
            this.#announcedReady = true;
            this.#emit('hyperion-payment:ready');
        }
        this.#emit('hyperion-payment:valid');
    }

    /** Klarna's answer to load(); rejects past the time limit, ends at once when a newer refresh takes over. */
    #loadForm(payments, signal, amount) {
        const options = { container: `#${this.#mount.id}`, payment_method_category: this.#category };
        if (amount !== null) options.purchase_amount = amount;
        let limit;
        return new Promise((resolve, reject) => {
            limit = setTimeout(() => reject(new Error('Klarna.Payments.load() did not answer in time.')), LOAD_LIMIT_MS);
            signal.addEventListener('abort', () => resolve({}), { once: true });
            payments.load(options, {}, (result) => resolve(result ?? {}));
        }).finally(() => clearTimeout(limit));
    }

    async #loadSdk() {
        await this.context.loadScript(textOrNull(this.options?.sdk_url) ?? DEFAULT_SDK_URL);
        const deadline = Date.now() + SDK_GLOBAL_WAIT_MS;
        while (!window.Klarna?.Payments) {
            if (Date.now() > deadline) throw new Error('Klarna Payments did not start.');
            await wait(50);
        }
        return window.Klarna.Payments;
    }

    /** Klarna has nothing to offer this cart with this method: the row goes, and the checkout says why in its place. */
    #retire() {
        this.#ready = false;
        this.#retired = true;
        // What an earlier failure said about this method would stand next to it.
        this.#clearBanner();
        this.#emit('hyperion-payment:error', { message: this.#t(PHRASE.notAvailable), fatal: true });
    }

    /** Takes away the message a Klarna row left in the banner of the checkout, if any. */
    #clearBanner() {
        if (!shared.banner) return;
        shared.banner = false;
        this.context.setError?.(null);
    }

    #t(source) {
        return this.context?.t ? this.context.t(source) : source;
    }

    #emit(name, detail) {
        this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
    }
}

if (!customElements.get('compat-klarna-payments')) customElements.define('compat-klarna-payments', CompatKlarnaPayments);
