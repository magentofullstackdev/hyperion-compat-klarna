# Upstream protocol

What this adapter relies on in Klarna's extension, read from the installed
code of `klarna/m2-klarna` 4.16.0 (module `Klarna_Kp`, package
`klarna/module-payments` 11.12.8) and checked against running stores with a
Klarna playground account in December 2026. These are the points an update of
Klarna's extension can break: read them again before raising the version
constraint. `Test/Unit/UpstreamContractTest.php` asserts the ones a file can
show.

The adapter contains no code of Klarna's extension. It uses one of the
extension's storefront routes, its checkout configuration provider, one
option of its session entry point, the option names of its session record,
the title of its payment method, one block name of its layout, one
configuration path, and Klarna Payments' JavaScript library as the extension
itself loads it.

## Methods and flow

- Klarna Payments is one configured method, `klarna_kp`
  (`payment/klarna_kp/active`). It is never offered under that code: for a
  cart on a checkout request the extension asks Klarna for a payment session
  and lists one method per payment category of that session,
  `klarna_<category>` (`klarna_pay_later`, `klarna_pay_now`, `klarna_klarna`,
  ...: the prefix and Klarna's identifier as it is). The categories depend on
  the country, the currency and the amount. A cart Klarna has no offer for
  gets no Klarna code.
- The extension does this in a plugin on Magento's payment method list, on its
  own checkout pages and on the web API routes `payment-information` and
  `shipping-information` of `guest-carts/<id>` and `carts/mine`. The Hyperion
  checkout reads its methods from those routes, so the rows appear without
  help from the adapter, for guests and for customers.
- The pool entry serves the whole family by pattern. `klarna_kp` matches too,
  on purpose: it is the only Klarna code active on the store view when the
  page is built, and the checkout sends an entry to the browser only when it
  serves an active method.
- A session belongs to one cart (table `klarna_payments_quote`) and carries a
  client token for the browser. The extension updates the session, and Klarna
  the amounts in it, each time it is asked for the session of that cart. The
  client token stays the one of the creation (see
  [The country of a session](#the-country-of-a-session)).
- The browser side is Klarna Payments' library
  (`https://x.klarnacdn.net/kp/lib/v1/api.js`, global `Klarna.Payments`):
  `init({ client_token })`,
  `load({ container, payment_method_category, purchase_amount })`,
  `authorize({ payment_method_category }, data, callback)`. An approved
  purchase gives a single use authorization token.
- The order request carries that token in
  `additional_data.authorization_token`. While the order is placed the
  extension creates the Klarna order with it (payment action authorization)
  and stores Klarna's order id as the payment's transaction id. The order is
  `processing`; its payment method is stored as `klarna_kp`, and Magento
  stores the method's title for that cart as the payment's `method_title`.
  The amount of the Klarna order is the
  order's own total, sent by the extension with the token.
- After the order the shopper is sent to `checkout/klarna/cookie`, the
  extension's own route: it restores the order in the checkout session and
  redirects to the URL Klarna gave for the session, or to the success page.

## What the adapter touches

| Upstream item | Kind | Use |
|---|---|---|
| `Klarna\Kp\Model\Initialization\Action::sendRequest(CartInterface, array $options)` | class marked internal | a plugin adds the option `disableAuthorizationCallback` and reads `getAuthTokenCallbackToken()` of the result |
| `Klarna\Kp\Model\QuoteRepository::getActiveByQuote(CartInterface)`, `markInactive(Quote)` | class marked internal | before the extension is asked, the plugin reads the cart's active session (`getAuthTokenCallbackToken()`, `isKecSession()`, `getRequestData()`) and retires one that registers a callback or was made for another country, as the extension does when the customer type changes |
| `Klarna\Base\Model\Quote\Address\Country::getCustomerCountry()` | class marked internal | the country the shopper gave, empty before the first address; the extension's `Klarna\Kp\Model\Api\Builder\Nodes\PurchaseCountry` takes the country of the request from it |
| `Klarna\Kp\Model\Quote::getPaymentMethodInfo()`: `identifier` and `name` of each option | class marked internal | the names of the rows, read from the session record `Action::sendRequest()` returns |
| `Klarna\Kp\Model\Payment\Kp::getTitle()`, `getCode()` | class marked internal | a plugin answers with the name of the option for a method that stands in the list of a cart |
| `Klarna\Kp\Model\ConfigProvider\KpConfigProvider` | class marked internal, used through `Magento\Checkout\Model\ConfigProviderInterface` | the session controller reads `payment.klarna_kp`: `client_token`, `success`, `message`, `available_methods`, `is_kec_session`, `b2b_enabled`, and `title` and `logo` of each `klarna_<category>` block |
| `Klarna\Kp\Model\Initialization\KlarnaQuoteHandler::createKlarnaQuote(CartInterface, bool)`, `Klarna\Kp\Model\Api\Builder\Nodes\MerchantUrls` | classes marked internal, not called | the rule the controller relies on: a session whose record has an empty callback token was created without an authorization URL |
| `Klarna\Kp\Model\Frontend\CheckoutPageContext` | class marked internal, not called | limits the extension's method list to its checkout pages and the web API routes named above; the configuration provider does not consult it, which is why the adapter's own route gets an answer |
| `Klarna\Kp\Model\Payment\Kp::isAvailable()`, `assignData()` | class marked internal, not called | a category is available only while the cart's session lists it, so the pool entry does not save the method on selection (`saves_on_selection` false); the event of `assignData()` carries the `klarna_kp` method for every category |
| `checkout/klarna/cookie` | route, controller marked `@api` | the redirect after the order |
| `additional_data`: `authorization_token`, `method_title`, `logo` | request keys of the extension's own checkout | sent with the order request |
| `payment/klarna_kp/active` | configuration path | the pool entry is left out while it is off |
| block `klarna.interoperability.header` | layout block | removed on the Hyperion checkout page |
| `klarnapi` in `view/frontend/requirejs-config.js` of `klarna/module-payments` | URL of Klarna Payments' library | the element loads the same URL |
| `etc/csp_whitelist.xml` of `klarna/module-base` | content security policy entries | the adapter relies on them and adds none |

Nothing of the extension's session classes is marked `@api` in 4.16.0 (its
`@api` surface is its storefront controllers, its authorization callback
handler and its GraphQL resolver), so the rows marked internal are the ones to
read again on every update. The adapter asks the configuration provider instead of
the session entry point so that the extension's own validation (enabled,
country, currency) runs before any session is created.

## The names of the rows

The extension lists one method object per option and answers the same title to
`getTitle()` for every one of them ("Klarna Payments", or the name of the
option saved on the cart); its own checkout takes the names from the
configuration provider instead. The Hyperion checkout prints the titles of
Magento's list. The adapter therefore

- reads `identifier` and `name` of each option from the session record the
  extension's entry point returns while the list is built, for the sessions
  the adapter asked for without a callback,
- notes, after Magento's `PaymentMethodManagementInterface::getList()` built
  the list of that cart, which method objects stand in it,
- and answers `getTitle()` of those objects with the name of their option.

No request to Klarna is added: the names arrive with the session. They depend
on the country of the address and on the locale of the store view ("Pay with
Klarna" for Italy, "Pay in full" and "Pay later" for Germany, in English). A
name without "Klarna" in it gets the prefix "Klarna: ", because "Pay later"
alone does not say who offers it.

The title of a method outside such a list stays the extension's. That matters
for the order: Magento asks the method for its title once more while it places
the order and stores the answer, and the extension prints that value after
the word "Klarna" in the admin and in emails. The order request builds no list
of its own; for an extension that builds one there, the adapter drops its
titles on `checkout_submit_before`, before Magento copies the payment.

## The authorization callback

A session the extension creates for its own checkout registers an
authorization callback: when the shopper approves, Klarna's servers call the
store, which may place the order on its own. The extension's checkout script
therefore stores the token through a route of its own and asks the store who
won before it sends its order request. There is no setting for this in
4.16.0; the caller of the session entry point decides, and the extension's
GraphQL resolver switches the callback off for headless checkouts.

The Hyperion checkout sends one order request and has no such arbitration
step, so for a store view whose checkout is Hyperion's
(`hyperion_checkout/general/enabled`) the adapter's plugin asks for sessions
without the callback, in the storefront and the web API areas. A caller that
sets the option itself is left alone. A session of the cart that registers a
callback all the same (created before the adapter was installed, or by a
store view with another checkout) is retired first, so that the extension
creates a new one, the way it replaces a session when the customer type
changes; an express checkout session is never retired. The session controller
hands out a client token only for a session it saw without a callback;
anything else is refused and the reason is logged.

Without the callback an order exists only when the browser sends the order
request: a shopper who approves at Klarna and loses the connection before
that request leaves no order and no charge (an authorization without an order
expires at Klarna).

## The country of a session

The client token of a session names the country the session was created for
(`purchase_country`), and an update of the session does not change it, nor
does the extension store another token. Klarna's library asks its text
service for the sentence of the form with that country and the language of
the token: a session created before the shopper gave an address carries the
default country of the store. Seen in December 2026: with the United States
as that country and a European account the service has no answer and the form
shows a general sentence; with another country it shows the offer of that
country, for Germany without the notice on the cost of credit.

The extension replaces a session when the type of the customer changes, not
when the country does. The adapter's plugin therefore retires a session
whose last request names another country than the shopper's, before the
extension is asked, and the extension creates a new one with a new token. A
cart without an address keeps its session. Two requests at the same time can
leave a cart with two active sessions, and the extension goes on with the
older one when the newer one is retired: the plugin looks again until the
session the extension would find fits, five times at most.

The page of the checkout is built with the default address of a signed-in
customer, the requests after it with the address of the cart. When the two
are in different countries, a reload creates a session for each; the browser
gets the token of the second.

A known limit: the record keeps the last request, not the country of the
creation. A session updated for a cart without an address carries the country
the extension chose then, and stays when the address names that country.

The library asks for the sentence again only when the `purchase_amount` of
`load()` changes; without it the installments stay those of the first load.
The element passes the total the shopper sees in minor units, as the
extension's own checkout does.

## The token observer

The extension's observer on `payment_method_assign_data` copies the token of
the order request to the payment only for `klarna_kp` and `klarna_klarna`.
For the other categories its own checkout relies on the token it stored
before through `checkout/klarna/authorizationTokenUpdate`. The adapter sends
the token with the order request only, so its observer copies it for every
Klarna category. `method_title` and `logo` travel with it as in the
extension's own checkout; the extension reads them for `klarna_kp` and
`klarna_klarna` only, and the adapter does not store them.

## Scripts and content security policy

- The extension prints a script into the head of every storefront page that
  imports Klarna's web SDK (`https://js.klarna.com/web-sdk/v2/klarna.mjs`) as
  soon as the page opens, when a client identifier is configured. The adapter
  removes that block on the Hyperion checkout page only, where the element
  loads Klarna Payments' library itself and only after the shopper selects a
  Klarna method.
- The extension's `csp_whitelist.xml` allows `*.klarna.com`,
  `*.klarnacdn.net` and `*.klarnaevt.com`; the adapter adds no entry.
- Klarna Payments' library tries to add an inline script to the page when it
  loads and a `blob:` frame when the purchase flow opens. A store whose
  checkout enforces its content security policy blocks both and reports two
  violations; the purchase flow works without them, in an overlay of the page
  or in a window of its own, depending on the browser.
- A `Cross-Origin-Opener-Policy: same-origin` header on the checkout would cut
  the link between the page and Klarna's window. Magento sends none.

## Not used

Klarna Express Checkout, Sign in with Klarna, on-site messaging, the hosted
payment page, and the extension's routes `authorizationTokenUpdate`,
`quoteStatus`, `updateQuoteEmail`, `currentSessionData`, `checkoutConfig` and
`getPayLoad`. A cart that carries a Klarna Express Checkout session is not
offered Klarna Payments by the adapter.
