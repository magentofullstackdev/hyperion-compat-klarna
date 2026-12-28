<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit;

use Magento\Checkout\Model\ConfigProviderInterface;
use Magento\Framework\App\Action\HttpGetActionInterface;
use Magento\Framework\Component\ComponentRegistrar;
use Magento\Framework\DataObject;
use Magento\Quote\Api\Data\CartInterface;
use Magentofullstackdev\HyperionCompatKlarna\Model\Hyperion\PaymentsOptions;
use Magentofullstackdev\HyperionCompatKlarna\Observer\AssignAuthorizationToken;
use Magentofullstackdev\HyperionCompatKlarna\Plugin\SessionWithoutCallback;
use PHPUnit\Framework\TestCase;

/**
 * What the adapter relies on in Klarna's extension, read from the installed copy.
 *
 * The classes the adapter names are marked internal in that extension, so any of its
 * releases may change them. Nothing of it is run here.
 */
class UpstreamContractTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../..';
    private const SESSION_ENTRY_POINT = 'Klarna\Kp\Model\Initialization\Action';
    private const SESSION_RECORD = 'Klarna\Kp\Model\Quote';
    private const SESSION_REPOSITORY = 'Klarna\Kp\Model\QuoteRepository';
    private const SHOPPER_COUNTRY = 'Klarna\Base\Model\Quote\Address\Country';
    private const REQUEST_COUNTRY = 'Klarna\Kp\Model\Api\Builder\Nodes\PurchaseCountry';
    private const REQUEST_RECORD = 'Klarna\Kp\Model\Api\Request';
    private const CONFIG_PROVIDER = 'Klarna\Kp\Model\ConfigProvider\KpConfigProvider';
    private const PAYMENT_CONFIG = 'Klarna\Kp\Model\ConfigProvider\PaymentConfig';
    private const CATEGORY_LIST = 'Klarna\Kp\Model\PaymentMethods\PaymentMethodProvider';
    private const AFTER_ORDER_CONTROLLER = 'Klarna\Kp\Controller\Klarna\Cookie';
    private const SESSION_CREATION = 'Klarna\Kp\Model\Initialization\KlarnaQuoteHandler';
    private const MERCHANT_URLS = 'Klarna\Kp\Model\Api\Builder\Nodes\MerchantUrls';
    private const PAGE_CONTEXT = 'Klarna\Kp\Model\Frontend\CheckoutPageContext';
    private const PAYMENT_METHOD = 'Klarna\Kp\Model\Payment\Kp';
    private const ORDER_PLACEMENT = 'Klarna\Kp\Model\Placement\Authorize';
    private const METHOD_LIST = 'Klarna\Kp\Model\PaymentMethods\PaymentMethodsRetriever';
    private const METHOD_LIST_ENTRIES = 'Klarna\Kp\Model\PaymentMethods\KlarnaPaymentMethodsMerger';
    private const METHOD_CONSTANTS = 'Klarna\Kp\Model\PaymentMethods\PaymentMethodConstants';

    protected function setUp(): void
    {
        if (!class_exists(self::SESSION_ENTRY_POINT)) {
            self::markTestSkipped('Klarna\'s extension (klarna/module-payments) is not installed.');
        }
    }

    public function testTheSessionEntryPointTakesTheCartAndOptions(): void
    {
        $method = $this->upstream(self::SESSION_ENTRY_POINT)->getMethod('sendRequest');
        $parameters = $method->getParameters();

        self::assertTrue($method->isPublic());
        self::assertFalse($method->isFinal() || $method->isStatic(), 'No plugin can watch it.');
        self::assertFalse($this->upstream(self::SESSION_ENTRY_POINT)->isFinal(), 'No plugin can watch it.');
        self::assertCount(2, $parameters);
        self::assertSame(CartInterface::class, (string)$parameters[0]->getType());
        self::assertSame('array', (string)$parameters[1]->getType());
        self::assertTrue($parameters[1]->isDefaultValueAvailable());
        self::assertSame([], $parameters[1]->getDefaultValue());
        self::assertSame(self::SESSION_RECORD, (string)$method->getReturnType());
    }

    public function testTheSessionEntryPointStillReadsTheOption(): void
    {
        self::assertStringContainsString(
            "\$options['" . SessionWithoutCallback::OPTION . "']",
            $this->source(self::SESSION_ENTRY_POINT)
        );
    }

    public function testTheOptionReachesTheCreationOfASession(): void
    {
        $parameters = $this->upstream(self::SESSION_CREATION)->getMethod('createKlarnaQuote')->getParameters();

        self::assertCount(2, $parameters, 'The option may no longer decide about the callback of a new session.');
        self::assertSame(CartInterface::class, (string)$parameters[0]->getType());
        self::assertSame(
            'bool',
            (string)$parameters[1]->getType(),
            'The option may no longer decide about the callback of a new session.'
        );
        self::assertStringContainsString(
            '->createKlarnaQuote($magentoQuote, $' . SessionWithoutCallback::OPTION . ')',
            $this->source(self::SESSION_ENTRY_POINT),
            'The option is read and no longer handed on: every session would register a callback.'
        );
    }

    public function testKlarnaGetsACallbackUrlOnlyWithACallbackToken(): void
    {
        self::assertTrue($this->upstream(self::MERCHANT_URLS)->hasMethod('addToRequest'));
        self::assertMatchesRegularExpression(
            '/if \(!empty\(\$authCallbackToken\)\) \{\s*\$urls\[\'authorization\'\] =/',
            $this->source(self::MERCHANT_URLS),
            'An empty token on the session record may no longer mean that Klarna calls nobody back: the element '
            . 'would be handed a session whose order Klarna\'s servers place as well.'
        );
    }

    /**
     * @return array<string, array{string}>
     */
    public static function methodsOfTheSessionRecord(): array
    {
        return [
            'the callback token' => ['getAuthTokenCallbackToken'],
            'the express checkout mark' => ['isKecSession'],
            'the payment options and their names' => ['getPaymentMethodInfo'],
            'the last request, with the country of the session' => ['getRequestData'],
        ];
    }

    /**
     * @param string $name
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('methodsOfTheSessionRecord')]
    public function testTheSessionRecordHasARealMethodFor(string $name): void
    {
        // The record is a model with magic getters: a renamed method would answer null instead of failing.
        self::assertTrue($this->upstream(self::SESSION_RECORD)->hasMethod($name));
        self::assertTrue($this->upstream(self::SESSION_RECORD)->getMethod($name)->isPublic());
        self::assertSame(0, $this->upstream(self::SESSION_RECORD)->getMethod($name)->getNumberOfParameters());
    }

    public function testTheActiveSessionOfACartCanBeRead(): void
    {
        $method = $this->upstream(self::SESSION_REPOSITORY)->getMethod('getActiveByQuote');

        self::assertTrue($method->isPublic());
        self::assertCount(1, $method->getParameters());
        self::assertSame(CartInterface::class, (string)$method->getParameters()[0]->getType());
        self::assertSame(self::SESSION_RECORD, (string)$method->getReturnType());
        // How it says that the cart has none.
        self::assertStringContainsString(
            'throw NoSuchEntityException::singleField(\'quote_id\'',
            $this->source(self::SESSION_REPOSITORY)
        );
    }

    public function testASessionCanBeRetired(): void
    {
        $method = $this->upstream(self::SESSION_REPOSITORY)->getMethod('markInactive');

        self::assertTrue($method->isPublic());
        self::assertCount(1, $method->getParameters());
        self::assertSame(self::SESSION_RECORD, (string)$method->getParameters()[0]->getType());
    }

    public function testTheCountryOfTheShopperIsTheOneOfTheRequest(): void
    {
        $method = $this->upstream(self::SHOPPER_COUNTRY)->getMethod('getCustomerCountry');

        self::assertTrue($method->isPublic());
        self::assertSame(1, $method->getNumberOfRequiredParameters());
        self::assertSame('string', (string)$method->getReturnType());
        self::assertStringContainsString(
            '$customerCountry = $this->country->getCustomerCountry($magentoQuote);',
            $this->source(self::REQUEST_COUNTRY),
            'The country of a session may follow another rule: a session of the right country would be replaced '
            . 'with every request.'
        );
        self::assertStringContainsString("'purchase_country'", $this->source(self::REQUEST_RECORD));
    }

    public function testTheConfigurationProviderHasThePublicInterface(): void
    {
        self::assertTrue($this->upstream(self::CONFIG_PROVIDER)->implementsInterface(ConfigProviderInterface::class));
    }

    public function testTheConfigurationComesFromTheSessionEntryPoint(): void
    {
        $types = [];
        foreach ([self::CONFIG_PROVIDER, self::PAYMENT_CONFIG] as $class) {
            foreach ($this->upstream($class)->getConstructor()?->getParameters() ?? [] as $parameter) {
                $types[$class][] = (string)$parameter->getType();
            }
        }

        self::assertContains(self::PAYMENT_CONFIG, $types[self::CONFIG_PROVIDER] ?? []);
        self::assertContains(self::SESSION_ENTRY_POINT, $types[self::PAYMENT_CONFIG] ?? []);
        self::assertStringContainsString('->sendRequest(', $this->source(self::PAYMENT_CONFIG));
    }

    public function testTheConfigurationDoesNotDependOnThePage(): void
    {
        self::assertTrue(class_exists(self::PAGE_CONTEXT), 'The class this test looks for has another name now.');
        foreach ([self::CONFIG_PROVIDER, self::PAYMENT_CONFIG] as $class) {
            self::assertStringNotContainsString(
                'CheckoutPageContext',
                $this->source($class),
                $class . ' asks which page is open: the session route of the adapter is none of the checkout pages '
                . 'of the extension and would answer "refused" for every cart.'
            );
        }
    }

    public function testTheConfigurationHasTheKeysTheControllerReads(): void
    {
        $provider = $this->source(self::CONFIG_PROVIDER);
        $session = $this->source(self::PAYMENT_CONFIG);
        $categories = $this->source(self::CATEGORY_LIST);

        self::assertStringContainsString("['payment']['klarna_kp']['message']", $provider);
        foreach (['client_token', 'success', 'is_kec_session'] as $key) {
            self::assertStringContainsString("['payment']['klarna_kp']['" . $key . "'] =", $session);
        }
        self::assertStringContainsString("'b2b_enabled'", $session);
        self::assertStringContainsString("['payment']['klarna_kp']['available_methods'] =", $categories);
        self::assertStringContainsString("['payment']['klarna_kp']['klarna_' . \$identifier] =", $categories);
        self::assertMatchesRegularExpression("/'type'\s*=> 'klarna_' \. \\\$identifier/", $categories);
        foreach (['title', 'logo'] as $key) {
            self::assertStringContainsString("['klarna_' . \$identifier]['" . $key . "'] =", $categories);
        }
    }

    /**
     * @return array<string, array{string, string, string}>
     */
    public static function methodCodes(): array
    {
        return [
            'the configured method' => [
                'METHOD_CODE',
                'klarna_kp',
                'The controller reads the configuration under this code and the settings are stored under it.',
            ],
            'the combined category' => [
                'ONE_KLARNA_PAYMENT_METHOD_CODE_WITH_PREFIX',
                'klarna_klarna',
                'The renderer entry and the observer may no longer serve the combined category.',
            ],
        ];
    }

    /**
     * @param string $constant
     * @param string $code
     * @param string $breaks
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('methodCodes')]
    public function testTheMethodCodesAreTheOnesTheAdapterServes(string $constant, string $code, string $breaks): void
    {
        self::assertSame($code, $this->upstream(self::PAYMENT_METHOD)->getConstant($constant), $breaks);
        self::assertSame(1, preg_match(AssignAuthorizationToken::METHOD_PATTERN, $code), $breaks);
    }

    public function testTheTitleOfAnOptionCanBeReplaced(): void
    {
        $class = $this->upstream(self::PAYMENT_METHOD);

        self::assertFalse($class->isFinal(), 'No plugin can watch it.');
        foreach (['getCode', 'getTitle'] as $name) {
            self::assertTrue($class->hasMethod($name) && $class->getMethod($name)->isPublic(), $name);
            self::assertFalse($class->getMethod($name)->isFinal() || $class->getMethod($name)->isStatic(), $name);
        }
    }

    public function testTheListOfTheMethodsAsksForTheSessionWithoutAnOption(): void
    {
        // The names of the options are read from this call. With a value of the option of its own it would count as
        // the call of a caller that chose, whose session is left alone.
        self::assertStringContainsString('->sendRequest($quote)', $this->source(self::METHOD_LIST));
    }

    public function testTheListNamesAMethodByThePrefixAndTheIdentifierOfTheOption(): void
    {
        self::assertStringContainsString(
            'PaymentMethodConstants::KLARNA_PREFIX . $method["identifier"]',
            $this->source(self::METHOD_LIST_ENTRIES)
        );
        self::assertSame('klarna_', $this->upstream(self::METHOD_CONSTANTS)->getConstant('KLARNA_PREFIX'));
    }

    public function testTheMethodTakesTheDataOfTheOrderRequest(): void
    {
        $class = $this->upstream(self::PAYMENT_METHOD);

        self::assertTrue(
            $class->hasMethod('assignData'),
            'The event the observer listens to starts there: no authorization token would reach the payment.'
        );
        self::assertTrue($class->getMethod('assignData')->isPublic());
        self::assertSame(DataObject::class, (string)$class->getMethod('assignData')->getParameters()[0]->getType());
    }

    public function testTheOrderIsCreatedWithTheTokenOfTheAdditionalInformation(): void
    {
        self::assertStringContainsString(
            "->getAdditionalInformation('" . AssignAuthorizationToken::TOKEN_KEY . "')",
            $this->source(self::ORDER_PLACEMENT)
        );
    }

    public function testTheRouteAfterTheOrderExists(): void
    {
        self::assertSame('checkout/klarna/cookie', PaymentsOptions::AFTER_ORDER_ROUTE);
        self::assertTrue($this->upstream(self::AFTER_ORDER_CONTROLLER)->implementsInterface(
            HttpGetActionInterface::class
        ));
        // The module adds its controllers to the route of the core checkout.
        self::assertSame(
            1.0,
            $this->xpath($this->modulePath('Klarna_Kp') . '/etc/frontend/routes.xml')
                ->evaluate('count(/config/router[@id="standard"]/route[@id="checkout"]/module[@name="Klarna_Kp"])')
        );
    }

    public function testTheSwitchOfKlarnaPaymentsExists(): void
    {
        // The defaults of the extension are in its settings module.
        self::assertSame(
            1.0,
            $this->xpath($this->modulePath('Klarna_AdminSettings') . '/etc/config.xml')
                ->evaluate('count(/config/default/' . PaymentsOptions::PATH_ACTIVE . ')')
        );
    }

    public function testTheElementLoadsTheLibraryOfTheExtension(): void
    {
        $file = $this->modulePath('Klarna_Kp') . '/view/frontend/requirejs-config.js';
        self::assertFileExists($file);

        self::assertSame(
            1,
            preg_match('/\bklarnapi:\s*\'([^\']+)\'/', (string)file_get_contents($file), $path),
            'The extension loads its library in another way.'
        );
        // RequireJS adds the extension of the file itself.
        self::assertSame(
            preg_replace('/\.js$/D', '', $path[1]),
            preg_replace('/\.js$/D', '', PaymentsOptions::SDK_URL),
            'The element loads another library than the extension, which its sessions may not be made for.'
        );
    }

    /**
     * @return array<string, array{string, string}>
     */
    public static function hostsOfTheLibrary(): array
    {
        return [
            'the library' => ['script-src', '*.klarnacdn.net'],
            'the scripts it adds' => ['script-src', '*.klarna.com'],
            'its requests' => ['connect-src', '*.klarnacdn.net'],
            'its frames' => ['frame-src', '*.klarna.com'],
        ];
    }

    /**
     * @param string $policy
     * @param string $host
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('hostsOfTheLibrary')]
    public function testTheExtensionAllowsTheHostsOfTheLibrary(string $policy, string $host): void
    {
        self::assertSame(
            1.0,
            $this->xpath($this->modulePath('Klarna_Base') . '/etc/csp_whitelist.xml')->evaluate(sprintf(
                'count(/csp_whitelist/policies/policy[@id="%s"]/values/value[@type="host" and normalize-space()="%s"])',
                $policy,
                $host
            )),
            'The adapter adds no host of its own: a checkout that enforces its content security policy would block '
            . $host . ' (' . $policy . ').'
        );
    }

    public function testTheBlockTheLayoutRemovesIsStillAdded(): void
    {
        if ((new ComponentRegistrar())->getPath(ComponentRegistrar::MODULE, 'Klarna_Interoperability') === null) {
            // Not required by Klarna Payments: without the module there is no block, and nothing to remove.
            self::markTestSkipped('Klarna\'s interoperability module is not installed.');
        }
        $removed = $this->xpath(self::MODULE_DIR . '/view/frontend/layout/hyperion_checkout_index.xml')
            ->evaluate('string(//referenceBlock[@remove="true"]/@name)');

        self::assertSame('klarna.interoperability.header', $removed);
        self::assertSame(
            1.0,
            $this->xpath($this->modulePath('Klarna_Interoperability') . '/view/frontend/layout/default.xml')
                ->evaluate('count(//block[@name="' . $removed . '"])')
        );
    }

    /**
     * @param string $class
     * @return \ReflectionClass<object>
     */
    private function upstream(string $class): \ReflectionClass
    {
        self::assertTrue(class_exists($class), $class . ' does not exist.');

        return new \ReflectionClass($class);
    }

    /**
     * @param string $class
     * @return string
     */
    private function source(string $class): string
    {
        return (string)file_get_contents((string)$this->upstream($class)->getFileName());
    }

    /**
     * @param string $module
     * @return string
     */
    private function modulePath(string $module): string
    {
        $path = (new ComponentRegistrar())->getPath(ComponentRegistrar::MODULE, $module);
        self::assertNotNull($path, $module . ' is not installed.');

        return $path;
    }

    /**
     * @param string $file
     * @return \DOMXPath
     */
    private function xpath(string $file): \DOMXPath
    {
        self::assertFileExists($file);
        $document = new \DOMDocument();
        self::assertTrue($document->load($file));

        return new \DOMXPath($document);
    }
}
