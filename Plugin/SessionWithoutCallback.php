<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Plugin;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Framework\Exception\NoSuchEntityException;
use Magento\Quote\Api\Data\CartInterface;
use Magento\Store\Model\ScopeInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\OptionTitles;
use Magentofullstackdev\HyperionCompatKlarna\Model\SessionState;
use Psr\Log\LoggerInterface;

/**
 * Plugin on the class of Klarna's extension that creates and updates the
 * Klarna session of a cart (Klarna\Kp\Model\Initialization\Action).
 *
 * A session the extension creates for its own checkout registers an
 * authorization callback: Klarna's servers may then place the order while the
 * browser places it too, and the extension's own script asks the store which
 * of the two won before it sends its order request. The Hyperion checkout has
 * no such step, so for a store view whose checkout is Hyperion's the session
 * is created the way the extension's GraphQL resolver creates it for a
 * headless checkout: without the callback. The option is the extension's own.
 *
 * The extension reads the option only when it creates a session, and it
 * recreates an expired one the way it was. A cart whose session registers a
 * callback (created before this module was installed, or by a store view with
 * another checkout) would keep it, so that session is retired before the
 * extension is asked and the extension creates a new one, as it does when the
 * type of the customer changes. Before, not after: a session the extension
 * has just updated and one it creates next look like the same request to it,
 * and it does not send a request twice. A caller that chose a value of the
 * option itself gets exactly what it asked for, and an express checkout
 * session is left alone.
 *
 * A session made for another country is retired the same way. Klarna's client
 * token keeps the country its session was created for, and Klarna's form takes
 * its sentence (the installments, the notice on the cost of credit) from the
 * token. The extension only updates the session when the shopper gives an
 * address, so the form would go on with the offer for the country the checkout
 * opened with, the default one of the store, or with no offer at all.
 *
 * The plugin also notes what the session it hands back says: whether it carries
 * a callback, for the controller that serves the client token, and in a store
 * view whose checkout is Hyperion's the names of its payment options, for the
 * titles of their rows.
 */
class SessionWithoutCallback
{
    /** The option of the extension's session entry point. */
    public const OPTION = 'disableAuthorizationCallback';

    /** The setting that turns the Hyperion checkout on for a store view. */
    public const PATH_HYPERION_CHECKOUT = 'hyperion_checkout/general/enabled';

    /** The item of `$klarnaServices` that finds and retires the session of a cart. */
    public const SERVICE_SESSIONS = 'sessions';

    /** The item of `$klarnaServices` that knows the country the shopper gave. */
    public const SERVICE_COUNTRY = 'country';

    /** The most sessions of a cart one request retires. */
    private const RETIRE_LIMIT = 5;

    /**
     * @param ScopeConfigInterface $scopeConfig
     * @param SessionState $sessionState
     * @param OptionTitles $optionTitles
     * @param LoggerInterface $logger
     * @param array<string,object> $klarnaServices services of Klarna's extension, see etc/di.xml
     */
    public function __construct(
        private readonly ScopeConfigInterface $scopeConfig,
        private readonly SessionState $sessionState,
        private readonly OptionTitles $optionTitles,
        private readonly LoggerInterface $logger,
        private readonly array $klarnaServices
    ) {
    }

    /**
     * Asks for a session without a callback, unless the caller chose a value of the option itself.
     *
     * @param object $subject
     * @param callable $proceed
     * @param CartInterface $magentoQuote
     * @param array<string,mixed> $options
     * @return mixed the Klarna session record of the cart
     * @SuppressWarnings(PHPMD.UnusedFormalParameter)
     */
    public function aroundSendRequest(
        object $subject,
        callable $proceed,
        CartInterface $magentoQuote,
        array $options = []
    ): mixed {
        $withoutCallback = !array_key_exists(self::OPTION, $options) && $this->scopeConfig->isSetFlag(
            self::PATH_HYPERION_CHECKOUT,
            ScopeInterface::SCOPE_STORE,
            $magentoQuote->getStoreId()
        );
        if ($withoutCallback) {
            $this->retireUnfitSessions($magentoQuote);
            $options[self::OPTION] = true;
        }

        $result = $proceed($magentoQuote, $options);
        $cartId = (int) $magentoQuote->getId();
        $hasCallback = $this->hasCallback($result);
        if ($hasCallback !== null) {
            $this->sessionState->record($cartId, $hasCallback);
        }
        if ($withoutCallback) {
            $this->optionTitles->readSession($cartId, $result);
        }

        return $result;
    }

    /**
     * Retires the active session of the cart when it registers an authorization callback or was made for
     * another country than the one of the shopper.
     *
     * Two requests at the same time can leave a cart with two active sessions, and the extension goes on with
     * the older one when the newer one is gone: the search goes on until the session it would find fits.
     *
     * A failure is logged and stops nothing: the extension is asked all the same, and whether its answer
     * carries a callback is noted from that answer.
     *
     * @param CartInterface $magentoQuote
     * @return void
     */
    private function retireUnfitSessions(CartInterface $magentoQuote): void
    {
        $sessions = $this->klarnaServices[self::SERVICE_SESSIONS] ?? null;
        if (!is_object($sessions)
            || !method_exists($sessions, 'getActiveByQuote')
            || !method_exists($sessions, 'markInactive')
        ) {
            return;
        }
        $cartId = (int) $magentoQuote->getId();
        try {
            for ($retired = 0; $retired < self::RETIRE_LIMIT; $retired++) {
                $session = $this->activeSession($sessions, $magentoQuote);
                if ($session === null || $this->isExpressSession($session)) {
                    return;
                }
                if ($this->hasCallback($session) === true) {
                    $sessions->markInactive($session);
                    $this->logger->info(
                        'Hyperion Klarna adapter: the Klarna session of cart ' . $cartId . ' registered an '
                        . 'authorization callback. It was retired and a session without one is asked for.'
                    );
                } elseif ($this->isForAnotherCountry($session, $magentoQuote)) {
                    $sessions->markInactive($session);
                    // An everyday event: the first address of a shopper who does not live in the default country.
                    $this->logger->debug(
                        'Hyperion Klarna adapter: the Klarna session of cart ' . $cartId . ' was made for another '
                        . 'country than the one of the address. It was retired and a new one is asked for.'
                    );
                } else {
                    return;
                }
            }
        } catch (\Throwable $e) {
            $this->logger->error(
                'Hyperion Klarna adapter: the Klarna session of cart ' . $cartId . ' could not be checked or '
                . 'retired: ' . $e->getMessage(),
                ['exception' => $e]
            );
        }
    }

    /**
     * The active session record of the cart, null without one.
     *
     * @param object $sessions
     * @param CartInterface $magentoQuote
     * @return object|null
     */
    private function activeSession(object $sessions, CartInterface $magentoQuote): ?object
    {
        try {
            return $sessions->getActiveByQuote($magentoQuote);
        } catch (NoSuchEntityException) {
            // The normal case of a cart Klarna was not asked about yet: nothing to log.
            return null;
        }
    }

    /**
     * Whether the session registers an authorization callback, null when the record cannot tell.
     *
     * The record is a model with magic getters: is_callable() would accept a method that no longer exists, and
     * its empty answer would pass for "no callback".
     *
     * @param mixed $session
     * @return bool|null
     */
    private function hasCallback(mixed $session): ?bool
    {
        if (!is_object($session) || !method_exists($session, 'getAuthTokenCallbackToken')) {
            return null;
        }

        return (string) $session->getAuthTokenCallbackToken() !== '';
    }

    /**
     * Whether the shopper gave a country and the session was made for another one.
     *
     * The record does not keep the country of the creation, so the session is judged by its last request. The two
     * can differ after an update that was not judged here: one for a cart without an address, for which the
     * extension names a country of its own, or one sent before this check existed. Without an address, or when one
     * of the two countries cannot be read, the session is kept.
     *
     * @param object $session
     * @param CartInterface $magentoQuote
     * @return bool
     */
    private function isForAnotherCountry(object $session, CartInterface $magentoQuote): bool
    {
        $countries = $this->klarnaServices[self::SERVICE_COUNTRY] ?? null;
        if (!is_object($countries)
            || !method_exists($countries, 'getCustomerCountry')
            || !method_exists($session, 'getRequestData')
        ) {
            return false;
        }
        $ofSession = $session->getRequestData()['purchase_country'] ?? null;
        $ofShopper = $countries->getCustomerCountry($magentoQuote);

        return is_string($ofSession) && $ofSession !== ''
            && is_string($ofShopper) && $ofShopper !== ''
            && strcasecmp($ofSession, $ofShopper) !== 0;
    }

    /**
     * Whether the session belongs to Klarna Express Checkout.
     *
     * @param object $session
     * @return bool
     */
    private function isExpressSession(object $session): bool
    {
        return method_exists($session, 'isKecSession') && $session->isKecSession();
    }
}
