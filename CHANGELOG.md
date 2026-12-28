# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.1] - 2026-12-28

### Fixed

- The sentence in Klarna's form (the installments, the notice on the cost of credit) is the one for the shopper's country. Klarna's client token keeps the country its session was created for, and Klarna's extension only updates the session when the address arrives: a shopper from another country than the default one of the store read the offer for that country, or a general sentence without installments. Such a session is now retired and replaced, as one with an authorization callback already was.
- The installments follow a total that changes after a Klarna method was selected (a coupon, another shipping method). The total is passed to Klarna's form with every load; before, the form kept the sentence of the first total.

The amount and the currency Klarna authorized were those of the order before this release too: only the sentence was wrong.

### Added

- `e2e/pw-compat-klarna.mjs --only offer,offer-customer`: Klarna's sentence for two countries and after a coupon in one page view, then the purchase; for a signed-in customer the stored address, then a new one in another country.

## [0.1.0] - 2026-12-28

First release. Works with Klarna's Magento extension 4.16.0 (`klarna/module-payments` 11.12.8 and later 11.12 releases, verified with 11.12.8) and Hyperion 0.9.0-beta.11 or later.

### Added

- Klarna Payments in the Hyperion checkout, as one entry of Hyperion's public extension API: the payment methods Klarna offers for the cart are rows of the payment step, with Klarna's form inside the selected row and Klarna's purchase flow on Place Order. Verified for guests and signed-in customers, physical and virtual carts, with Klarna's sample customers for Italy and Germany.
- Each row reads Klarna's own name of its payment option, in the language of the store view: two options of one cart read differently, and the names follow the country of the address.
- A storefront controller that hands the element the client token of the Klarna session of the shopper's own cart, and nothing before a Klarna method is selected. Its requests are limited per client by Hyperion's rate limiter (20 per 10 seconds, `hyperion_compat_klarna/security/session_limit`).
- Payment sessions without the authorization callback for store views whose checkout is Hyperion's, so one purchase cannot be ordered twice. A session that still carries a callback is retired and replaced.
- A purchase that Klarna refuses, or that the shopper does not complete, leaves the shopper on the checkout with a message, the cart untouched and focus back on the Place Order button.
- Klarna's web SDK, which Klarna's extension prints on every storefront page, is not loaded by the Hyperion checkout page.
- Phrases in English and Italian.
- `scripts/check-public-api.mjs`, the gate that keeps the module on Hyperion's public API, and `e2e/pw-compat-klarna.mjs`, the live check against Klarna's playground.

### Not included

- On-site messaging (planned for 0.2.0), Klarna Express Checkout, Sign in with Klarna and the hosted payment page. See the README.
