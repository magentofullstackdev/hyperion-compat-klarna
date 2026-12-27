// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
import { describe, expect, it } from 'vitest';
import { runPaymentRendererContract } from '@magentofullstackdev/hyperion-checkout/testing';

import { createFakeKlarna, sessionAnswer } from './fake-klarna.js';

// The public API gate (scripts/check-public-api.test.mjs) names a broken copy of
// the element here, to prove that this suite fails for it.
if (process.env.KLARNA_ELEMENT_MODULE) await import(/* @vite-ignore */ process.env.KLARNA_ELEMENT_MODULE);
else await import('../../view/frontend/web/js/hyperion/payments.js');

describe('the payment element contract of the checkout', () => {
    const klarna = createFakeKlarna();

    runPaymentRendererContract({
        tag: 'compat-klarna-payments',
        it,
        expect,
        options: {
            awaitsReady: true,
            method: { code: 'klarna_pay_later', title: 'Klarna' },
            options: {
                session_path: 'hyperioncompatklarna/session/index',
                after_order_url: 'https://shop.example/checkout/klarna/cookie/',
                sdk_url: 'https://x.klarnacdn.net/kp/lib/v1/api.js',
            },
            context: {
                storefront: async (path) => {
                    if (path === 'hyperioncompatklarna/session/index') return sessionAnswer();
                    throw new Error(`unexpected request ${path}`);
                },
                loadScript: async () => klarna.install(),
            },
        },
    });
});
