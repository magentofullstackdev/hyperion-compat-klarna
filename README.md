# Hyperion compatibility: Klarna

Makes Klarna's official Magento extension ([`klarna/m2-klarna`](https://docs.klarna.com/platform/adobe-commerce/)) work in the checkout of [Hyperion](https://github.com/magentofullstackdev/hyperion), the Magento 2 storefront built on Tailwind, Lit and htmx.

Klarna's extension ships its payment form for the Luma checkout. Hyperion's checkout is a different application and hides every payment method nobody wrote a renderer for. This module is that renderer: Klarna Payments in the payment step of Hyperion, for guests and for customers.

It works with Klarna's extension, it does not replace it: the Klarna session, the order, captures, refunds and the admin stay with Klarna's extension. This project is independent and is not affiliated with, endorsed by or sponsored by Klarna.

## What it does

- Shows the payment methods of Klarna Payments (`klarna_pay_later`, `klarna_pay_now`, ...: whatever Klarna offers for the cart) as rows of the Hyperion checkout, with Klarna's own form inside the selected row. Each row reads the name Klarna gives the option for the shopper's country and the language of the store view: "Pay with Klarna" for an Italian address, "Klarna: Pay later" and "Klarna: Pay in full" for a German one (the prefix is added to a name that does not say Klarna).
- Loads nothing from Klarna on the checkout before the shopper selects a Klarna method.
- Asks Klarna again whenever the address, the cart, the shipping method or the totals change, so Klarna always sees the cart the order is placed for, and the sentence in its form ("3 payments of ...") is the one for the shopper's country and the current total.
- On Place Order opens Klarna's purchase flow. An approved purchase places the order with Klarna's authorization; a purchase that is not approved or not completed leaves the shopper on the checkout with a message and the cart untouched.
- After the order sends the shopper through the route of Klarna's extension to the success page.
- Phrases in English and Italian.

## Requirements

| | |
|---|---|
| Hyperion | `0.9.0-beta.11` or later (`magentofullstackdev/module-hyperion-checkout`) |
| Klarna's extension | `klarna/m2-klarna` 4.16.0 (`klarna/module-payments` 11.12.8 or a later 11.12 release; verified with 11.12.8) |
| Platform | Magento Open Source 2.4.8 / 2.4.9, Mage-OS 3.6 / 4.x |
| PHP | 8.3, 8.4, 8.5 |

## Installation

Three Composer sources are involved, each for its own package:

| Package | Source |
|---|---|
| this module | Packagist |
| Hyperion | `https://repo.hyperionfront.dev` (see Hyperion's installation guide) |
| Klarna's extension | `https://repo.magento.com` (Adobe Commerce Marketplace, with your access keys), as Klarna's own documentation describes |

With Hyperion and Klarna's extension installed and working on their own:

```bash
composer require magentofullstackdev/module-hyperion-compat-klarna
bin/magento module:enable Magentofullstackdev_HyperionCompatKlarna
bin/magento setup:upgrade
bin/magento setup:di:compile
bin/magento setup:static-content:deploy
bin/magento cache:flush
```

While Hyperion publishes beta releases only, a project whose `minimum-stability` is `stable` has to allow them (`composer config minimum-stability beta` and `composer config prefer-stable true`), as for Hyperion itself.

## Configuration of Klarna's extension

Configure Klarna's extension as its documentation describes (Stores > Configuration > Sales > Payment Methods > Klarna): the region, the API credentials and the client identifier, the allowed countries, and Klarna Payments enabled. The adapter adds no field to the admin.

Three things differ from a Luma store:

- **The authorization callback is off for the Hyperion checkout.** Klarna's extension registers a callback with every payment session it creates for its own checkout: Klarna's servers may then place the order while the browser places it too, and the extension's Luma script arbitrates between the two. The Hyperion checkout sends one order request, so for every store view whose checkout is Hyperion's the adapter asks for sessions without the callback, the way the extension's GraphQL resolver does for headless checkouts. A shopper who approves at Klarna and loses the connection before the order request leaves no order and no charge. Klarna's extension has no setting for this; nothing has to be changed in the admin.
- **A store view on another theme.** The adapter decides by the setting `hyperion_checkout/general/enabled`, the only public answer outside a storefront request. On an installation where one store view runs another theme with its own checkout, switch that setting off for that store view to keep the callback there.
- **The session requests of a client are limited.** The browser asks the store for the Klarna session through a controller of this module, and a request may reach Klarna's API. Hyperion's rate limiter serves 20 of them per client and 10 seconds; a checkout with a coupon and a changed address needs a few. Above the limit the controller answers HTTP 429 and the shopper reads that Klarna could not be loaded; "Try again" in the row asks once more. The limit is the configuration path `hyperion_compat_klarna/security/session_limit` (`0` for no limit), to be set in `app/etc/env.php` or with the environment variable `CONFIG__DEFAULT__HYPERION_COMPAT_KLARNA__SECURITY__SESSION_LIMIT`. Behind a proxy or a load balancer set `hyperion/security/trusted_proxies`, as for the other limits of Hyperion.

`bin/magento hyperion:checkout:payments` lists `klarna_kp`, the configured method, as served by the adapter.

## What was verified

`e2e/pw-compat-klarna.mjs` runs these cases against Klarna's playground with Klarna's public sample customers, as a guest unless noted. Each paid case checks: one order, in `processing`, with Klarna's order id as its transaction; Klarna reports the order as authorized for the order's amount and currency; the success page is reached through the route of Klarna's extension; the Klarna session of the cart is closed and never registered a callback; nothing was requested from a Klarna host before a Klarna method was selected; no page or console error and no Content Security Policy violation of the store's own (see "Known limits" for the two reports of Klarna's library).

| Case | Result |
|---|---|
| Each payment option Klarna offers its sample customers: Italy (pay later), Germany (pay later, pay now) | paid |
| Signed-in customer | paid, the order belongs to the customer |
| The names of the rows: Italy, Germany, and the country changed from Germany to Italy in one page view | every row reads Klarna's name of its option, no two read the same, and the names follow the country; the order keeps Klarna's plain name |
| Klarna's sentence in the selected row, in a store whose default country is neither: Germany, then Italy in one page view, then a coupon | the sentence of each country, the installments of the new total, one open Klarna session for the cart; pays |
| The same sentence for a signed-in customer: the stored Italian address, then a new German one, then a reload | the sentence of the address each time, one open Klarna session for the cart |
| The sample customer Klarna refuses | Klarna says so in its own flow; back on the checkout with a message, announced once, focus on the Place Order button, no order, the cart intact; another method then pays in the same checkout |
| The purchase flow closed by the shopper | a message, announced once, focus on the Place Order button, no order, the cart intact; the second attempt pays |
| Klarna approves and the order request fails on its way | a message, no order, the cart intact; the next attempt asks Klarna again and pays |
| Klarna approves, the order is placed and its answer never reaches the browser | the success page all the same, through the route of Klarna's extension; one order |
| The store answers that Klarna Payments cannot be offered for the cart (answer simulated), guest and signed-in customer | the row is withdrawn with a message in the payment section, shown and announced once; another method pays |
| More session requests than the limit allows | HTTP 429 with the seconds to wait; the shopper reads that Klarna could not be loaded, no order; after the wait "Try again" in the row shows Klarna's form, the message goes, and the purchase pays |
| Coupon and another street after the method was selected | Klarna is asked again and authorizes the new total |
| Virtual cart | paid |
| Reload with the method selected | still selected, the form loads again, pays |
| Terms and conditions | Place Order waits for the box; the order request carries the agreement |
| A display currency other than the base currency (USD displayed, base EUR) | Klarna's extension offers no Klarna method; the other methods stay |
| A Klarna session of the cart that registers the authorization callback | retired and replaced by one without, with one line in the log; pays |
| Keyboard through the row to Place Order, 320 px viewport | pass |

Platforms of the run (2026-12-28): Mage-OS 4.2 (PHP 8.5) and Magento Open Source 2.4.9 (PHP 8.4), Klarna's extension 4.16.0 (`klarna/module-payments` 11.12.8), Chromium. The currency case ran on the store with more than one currency (2.4.9). The unit tests also run on PHPUnit 10.

Klarna's purchase flow was measured in Chromium (an overlay of the page) and in Firefox (a window of its own, also with the window blocked and opened from Klarna's "Continue" button). In addition, a guest purchase was completed by hand on Magento Open Source 2.4.9 in Safari 26.4, Chrome 159 and Firefox 162 on macOS, in Edge 159 on Windows and in Safari 27 on an iPhone.

## Not in this release

- On-site messaging (the promotional placements on product and cart pages): planned for 0.2.0. Until then the placements of Klarna's extension, written for Luma, are not adapted to the Hyperion theme.
- Klarna Express Checkout and Sign in with Klarna. A cart that carries an express checkout session is not offered Klarna Payments.
- The hosted payment page.
- Business customers beyond the basics: with "B2B" enabled in Klarna's extension the company of the billing address is passed to Klarna as the buyer, and nothing more.

## Known limits

- **Content security policy reports.** Klarna Payments' JavaScript library tries to add an inline script or an inline event attribute to the page when it loads (`script-src-elem`, `script-src-attr`) and a `blob:` frame when the purchase flow opens (`frame-src`). Magento enforces its policy on the checkout, blocks them and reports each attempt as a violation. The purchase flow works without them. The adapter does not loosen the store's policy for it.
- **Klarna's purchase flow is Klarna's.** Depending on the browser it opens as an overlay of the page or as a window of its own. When a browser blocks the window, Klarna shows its own "Continue" button, which opens it. The browsers it was tried in are listed under "What was verified".
- **A refused purchase.** Klarna tells the shopper inside its own flow and offers its other options there. Back on the checkout the shopper sees that the purchase was not completed and can choose another method.
- **A row that was withdrawn.** When the store cannot offer Klarna Payments for a cart (a cart that carries an express checkout session, or a cart Klarna has no form for), the shopper reads that Klarna is not available and the row is withdrawn for that page view. A reload asks again.
- **A cart rule that depends on the payment method.** The checkout does not save the Klarna method on the cart when it is selected (Klarna's extension accepts it only with its session), so a discount or surcharge tied to the payment method is not part of the total Klarna sees before the order. Not verified.
- **Klarna's web SDK on other pages.** Klarna's extension loads it on every storefront page when a client identifier is configured. The adapter removes that script on the checkout page only.

## How it works

One entry in Hyperion's payment renderer pool, one custom element, one storefront controller for the client token, three plugins (Klarna's session, without its callback and for the shopper's country, and two that give the rows their names) and two observers (the authorization of the order request, and Klarna's plain name for the order): [docs/upstream-protocol.md](docs/upstream-protocol.md) lists every point of Klarna's extension the adapter relies on, which is what to read again before raising the version constraint.

## Development

The tests need neither a store nor Klarna's extension:

```bash
cd frontend && npm ci && npm test        # the element against a fake Klarna library, and Hyperion's contract suite
node --test scripts/check-public-api.test.mjs
node scripts/check-public-api.mjs --hyperion <hyperion>/app/code/Magentofullstackdev
```

`scripts/check-public-api.mjs` is the gate that keeps the module on Hyperion's public API: no import of an internal path, no plugin or preference on a Hyperion class, every Hyperion class used is marked `@api` (for a class that `di.xml` gives arguments and nothing else names, its constructor is enough), the contract suite passes. PHPUnit, phpstan (level 5) and phpcs (Magento2) run in CI against Mage-OS and Hyperion. Klarna's extension comes from the Adobe Commerce Marketplace and cannot be installed in public CI, so the test that pins its interfaces (`Test/Unit/UpstreamContractTest.php`) is skipped there and runs on a store that has the extension.

The live check needs a store with both modules, a Klarna playground account and a checkout of the Hyperion repository for its e2e helpers:

```bash
HYPERION_E2E=<hyperion>/frontend/e2e node e2e/pw-compat-klarna.mjs https://<store> <install directory>
```

## License

[MIT](LICENSE). Klarna's extension has its own license (Apache-2.0) and is not part of this repository.
