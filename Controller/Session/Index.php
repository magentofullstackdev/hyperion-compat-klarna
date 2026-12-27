<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Controller\Session;

use Magento\Checkout\Model\ConfigProviderInterface;
use Magento\Checkout\Model\Session as CheckoutSession;
use Magento\Framework\App\Action\HttpPostActionInterface;
use Magento\Framework\App\RequestInterface;
use Magento\Framework\Controller\Result\Json;
use Magento\Framework\Controller\Result\JsonFactory;
use Magento\Framework\Controller\ResultInterface;
use Magento\Framework\Data\Form\FormKey\Validator as FormKeyValidator;
use Magentofullstackdev\HyperionCompatKlarna\Model\SessionState;
use Psr\Log\LoggerInterface;

/**
 * POST hyperioncompatklarna/session/index: the Klarna session of the cart of
 * THIS browser session, for the Klarna Payments element of the checkout.
 *
 * The request names no cart: the cart is the one of the checkout session, so
 * a caller can only ever learn the client token of its own cart. Asking
 * Klarna's extension for its checkout configuration makes it validate the
 * store and the cart, create or update the Klarna session and hand back the
 * client token with the payment categories, as it does for its own checkout.
 *
 * Answers 200 with `{ client_token, categories: [{ code, identifier, title,
 * logo }], business, callback_enabled }` (`business`: the store sells to
 * companies through Klarna); without a usable session `client_token` is null
 * and `reason` says why: `no_cart`; `refused` (the extension's validation
 * turned the store or the cart down before any session was asked for: switched
 * off, country, currency); `not_available` (a session was asked for and gave
 * no token, which may pass); `express_session`; `callback`; `error`. 403 for
 * a missing or wrong form key. Never cacheable.
 */
class Index implements HttpPostActionInterface
{
    private const METHOD_PREFIX = 'klarna_';
    private const BASE_METHOD = 'klarna_kp';

    /**
     * @param CheckoutSession $checkoutSession
     * @param ConfigProviderInterface $klarnaConfig
     * @param SessionState $sessionState
     * @param FormKeyValidator $formKeyValidator
     * @param RequestInterface $request
     * @param JsonFactory $jsonFactory
     * @param LoggerInterface $logger
     */
    public function __construct(
        private readonly CheckoutSession $checkoutSession,
        private readonly ConfigProviderInterface $klarnaConfig,
        private readonly SessionState $sessionState,
        private readonly FormKeyValidator $formKeyValidator,
        private readonly RequestInterface $request,
        private readonly JsonFactory $jsonFactory,
        private readonly LoggerInterface $logger
    ) {
    }

    /**
     * @inheritDoc
     */
    public function execute(): ResultInterface
    {
        $result = $this->jsonFactory->create();
        $result->setHeader('Cache-Control', 'no-store, private', true);
        $result->setHeader('Pragma', 'no-cache', true);
        if (!$this->formKeyValidator->validate($this->request)) {
            $result->setHttpResponseCode(403);

            return $result->setData(['message' => (string) __('Invalid Form Key. Please refresh the page.')]);
        }

        try {
            $quote = $this->checkoutSession->getQuote();
            if (!$quote->getId() || !$quote->getIsActive() || !$quote->hasItems()) {
                return $this->unavailable($result, 'no_cart');
            }
            $cartId = (int) $quote->getId();
            $config = $this->klarnaConfig->getConfig()['payment'][self::BASE_METHOD] ?? [];
        } catch (\Throwable $e) {
            $this->logger->error(
                'Hyperion Klarna adapter: the Klarna session of the cart could not be read: ' . $e->getMessage(),
                ['exception' => $e]
            );

            return $this->unavailable($result, 'error');
        }

        // Before the token: an express session may have none, and is no session to ask for again.
        if (is_array($config) && !empty($config['is_kec_session'])) {
            $this->logger->warning(
                'Hyperion Klarna adapter: cart ' . $cartId . ' carries a Klarna Express Checkout session, '
                . 'which this module does not complete. Klarna is not offered for this cart.'
            );

            return $this->unavailable($result, 'express_session');
        }
        // Null when the extension was not asked for a session of this cart, or its record cannot tell.
        $hasCallback = $this->sessionState->hasCallback($cartId);
        $token = is_array($config) && is_string($config['client_token'] ?? null) ? $config['client_token'] : '';
        if ($token === '' || empty($config['success'])) {
            $this->logger->info(
                'Hyperion Klarna adapter: no Klarna session for cart ' . $cartId . '. '
                . (is_scalar($config['message'] ?? null) || ($config['message'] ?? null) instanceof \Stringable
                    ? (string) $config['message']
                    : 'The log of the Klarna extension has the reason.')
            );

            return $this->unavailable($result, $hasCallback === null ? 'refused' : 'not_available');
        }
        if ($hasCallback !== false) {
            // Only a session known to have no callback is handed out: with one, Klarna's servers could place
            // the order while the browser places it too.
            $this->logger->warning(
                'Hyperion Klarna adapter: ' . ($hasCallback === true
                    ? 'the Klarna session of cart ' . $cartId . ' still registers an authorization callback, although '
                        . 'one without was asked for: it could not be replaced. Klarna is not offered for this cart. '
                        . 'The log of the Klarna extension may have the reason.'
                    : 'the Klarna session of cart ' . $cartId . ' did not pass through the session entry point '
                        . 'this module watches, so it cannot tell whether an authorization callback is registered. '
                        . 'Klarna is not offered. Check that the installed Klarna extension is a supported version.')
            );

            return $this->unavailable($result, 'callback', true);
        }

        return $result->setData([
            'client_token' => $token,
            'categories' => $this->categories($config),
            'business' => !empty($config['b2b_enabled']),
            'callback_enabled' => false,
        ]);
    }

    /**
     * The payment categories of the session, as the extension lists them for its own renderer.
     *
     * @param array<string,mixed> $config
     * @return array<int, array{code: string, identifier: string, title: string, logo: string}>
     */
    private function categories(array $config): array
    {
        $categories = [];
        $methods = $config['available_methods'] ?? [];
        foreach (is_array($methods) ? $methods : [] as $method) {
            $code = is_array($method) && is_string($method['type'] ?? null) ? $method['type'] : '';
            if ($code === self::BASE_METHOD || !str_starts_with($code, self::METHOD_PREFIX)) {
                continue;
            }
            $block = is_array($config[$code] ?? null) ? $config[$code] : [];
            $categories[] = [
                'code' => $code,
                'identifier' => substr($code, strlen(self::METHOD_PREFIX)),
                'title' => is_scalar($block['title'] ?? null) ? (string) $block['title'] : '',
                'logo' => is_string($block['logo'] ?? null) ? $block['logo'] : '',
            ];
        }

        return $categories;
    }

    /**
     * The answer without a client token.
     *
     * @param Json $result
     * @param string $reason
     * @param bool $callbackEnabled
     * @return Json
     */
    private function unavailable(Json $result, string $reason, bool $callbackEnabled = false): Json
    {
        return $result->setData([
            'client_token' => null,
            'categories' => [],
            'business' => false,
            'callback_enabled' => $callbackEnabled,
            'reason' => $reason,
        ]);
    }
}
