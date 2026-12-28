# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
