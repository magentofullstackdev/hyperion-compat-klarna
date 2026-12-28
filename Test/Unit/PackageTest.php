<?php
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev
declare(strict_types=1);

namespace Magentofullstackdev\HyperionCompatKlarna\Test\Unit;

use PHPUnit\Framework\TestCase;

/**
 * The package manifest, the module declaration and the phrase catalogs agree with the code.
 */
class PackageTest extends TestCase
{
    private const MODULE_DIR = __DIR__ . '/../..';
    private const MODULE_NAME = 'Magentofullstackdev_HyperionCompatKlarna';

    /** The phrases of the PHP code that the language packs of Magento do not have. */
    private const PHRASES_OF_THE_CODE = ['Klarna: %1'];

    public function testThePackageTakesItsVersionFromTheTag(): void
    {
        $manifest = $this->manifest();

        self::assertArrayNotHasKey('version', $manifest);
        self::assertSame('magentofullstackdev/module-hyperion-compat-klarna', $manifest['name']);
        self::assertSame('magento2-module', $manifest['type']);
        self::assertSame('MIT', $manifest['license']);
    }

    public function testThePackageRequiresThePatchReleasesOfTheLineTheUpstreamContractWasReadIn(): void
    {
        $require = $this->manifest()['require'];

        // Three numbers: with two, "~" would accept every later minor release too.
        self::assertMatchesRegularExpression('/^~\d+\.\d+\.\d+$/D', $require['klarna/module-payments']);
        self::assertArrayHasKey('magentofullstackdev/module-hyperion-checkout', $require);
    }

    public function testThePackageRequiresEveryModuleTheCodeNames(): void
    {
        $packages = [];
        foreach ($this->sources() as $source) {
            preg_match_all('/^use (Magento|Magentofullstackdev)\\\\(\w+)\\\\/m', $source, $imports, PREG_SET_ORDER);
            foreach ($imports as [, $vendor, $module]) {
                if ($module !== 'HyperionCompatKlarna') {
                    $packages[] = $this->package($vendor, $module);
                }
            }
        }

        // A di.xml names classes too: here the two of the rate limiter.
        foreach (['etc/di.xml', 'etc/frontend/di.xml', 'etc/webapi_rest/di.xml'] as $file) {
            $types = $this->xpath($file)->query('/config/type[starts-with(@name, "Magento")]/@name');
            self::assertInstanceOf(\DOMNodeList::class, $types);
            foreach ($types as $type) {
                [$vendor, $module] = explode('\\', (string)$type->nodeValue);
                if ($module !== 'HyperionCompatKlarna') {
                    $packages[] = $this->package($vendor, $module);
                }
            }
        }

        self::assertContains('magento/framework', $packages);
        self::assertContains('magentofullstackdev/module-hyperion-core', $packages);
        self::assertSame(
            [],
            array_values(array_diff(array_unique($packages), array_keys($this->manifest()['require'])))
        );
    }

    public function testThePackageRegistersAndAutoloadsTheModule(): void
    {
        $autoload = $this->manifest()['autoload'];

        self::assertSame(['registration.php'], $autoload['files']);
        self::assertSame(['Magentofullstackdev\\HyperionCompatKlarna\\' => ''], $autoload['psr-4']);
        self::assertStringContainsString(
            "'" . self::MODULE_NAME . "'",
            (string)file_get_contents(self::MODULE_DIR . '/registration.php')
        );
    }

    public function testTheModuleLoadsAfterTheOnesItConnects(): void
    {
        $nodes = $this->xpath('etc/module.xml')
            ->query('/config/module[@name="' . self::MODULE_NAME . '"]/sequence/module/@name');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        $sequence = [];
        foreach ($nodes as $node) {
            $sequence[] = $node->nodeValue;
        }

        self::assertSame(
            ['Magentofullstackdev_HyperionCore', 'Magentofullstackdev_HyperionCheckout', 'Klarna_Kp'],
            $sequence
        );
    }

    /**
     * @return array<string, array{string}>
     */
    public static function catalogs(): array
    {
        return [
            'English' => ['en_US'],
            'Italian' => ['it_IT'],
        ];
    }

    /**
     * @param string $locale
     */
    #[\PHPUnit\Framework\Attributes\DataProvider('catalogs')]
    public function testTheCatalogTranslatesThePhrasesOfTheModuleAndNoOther(string $locale): void
    {
        $nodes = $this->xpath('etc/frontend/di.xml')->query('//item[@translate="true"]');
        self::assertInstanceOf(\DOMNodeList::class, $nodes);
        $phrases = [];
        foreach ($nodes as $node) {
            $phrases[] = $node->textContent;
        }
        $catalog = $this->catalog($locale);

        self::assertNotEmpty($phrases);
        self::assertSame([...$phrases, ...self::PHRASES_OF_THE_CODE], array_keys($catalog));
        foreach ($catalog as $source => $translation) {
            self::assertNotSame('', trim($translation), 'No translation for: ' . $source);
        }
    }

    public function testTheEnglishCatalogKeepsTheSources(): void
    {
        $catalog = $this->catalog('en_US');

        self::assertSame(array_keys($catalog), array_values($catalog));
    }

    public function testTheCodeHasNoPhraseTheCatalogsMiss(): void
    {
        $phrases = [];
        foreach ($this->sources() as $file => $source) {
            preg_match_all("/\b__\(\s*'((?:[^'\\\\]|\\\\.)*)'/", $source, $calls);
            self::assertSame(
                preg_match_all('/\b__\(/', $source),
                count($calls[1]),
                $file . ' has a phrase that is not a single-quoted text.'
            );
            array_push($phrases, ...array_map('stripslashes', $calls[1]));
        }

        // The first one is a phrase of Magento itself, translated by the language packs.
        self::assertSame(['Invalid Form Key. Please refresh the page.', ...self::PHRASES_OF_THE_CODE], $phrases);
    }

    /**
     * The Composer package of a module of Magento or Hyperion.
     *
     * @param string $vendor
     * @param string $module
     * @return string
     */
    private function package(string $vendor, string $module): string
    {
        $name = strtolower((string)preg_replace('/(?<!^)[A-Z]/', '-$0', $module));

        return strtolower($vendor) . ($module === 'Framework' ? '/framework' : '/module-' . $name);
    }

    /**
     * The PHP files of the module, without the tests.
     *
     * @return array<string, string> path => content
     */
    private function sources(): array
    {
        $sources = [];
        foreach (['Controller', 'Model', 'Observer', 'Plugin'] as $directory) {
            $files = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator(
                self::MODULE_DIR . '/' . $directory,
                \FilesystemIterator::SKIP_DOTS
            ));
            foreach ($files as $file) {
                self::assertInstanceOf(\SplFileInfo::class, $file);
                $sources[$file->getPathname()] = (string)file_get_contents($file->getPathname());
            }
        }
        self::assertNotEmpty($sources);

        return $sources;
    }

    /**
     * @param string $locale
     * @return array<string, string> English source => translation
     */
    private function catalog(string $locale): array
    {
        $file = new \SplFileObject(self::MODULE_DIR . '/i18n/' . $locale . '.csv');
        $phrases = [];
        while (!$file->eof()) {
            $row = $file->fgetcsv(',', '"', '');
            if (!is_array($row) || $row === [null]) {
                continue;
            }
            self::assertCount(2, $row);
            self::assertArrayNotHasKey((string)$row[0], $phrases, 'Listed twice.');
            $phrases[(string)$row[0]] = (string)$row[1];
        }

        return $phrases;
    }

    /**
     * @param string $file
     * @return \DOMXPath
     */
    private function xpath(string $file): \DOMXPath
    {
        $document = new \DOMDocument();
        self::assertTrue($document->load(self::MODULE_DIR . '/' . $file));

        return new \DOMXPath($document);
    }

    /**
     * @return array<string, mixed>
     */
    private function manifest(): array
    {
        return json_decode(
            (string)file_get_contents(self::MODULE_DIR . '/composer.json'),
            true,
            512,
            JSON_THROW_ON_ERROR
        );
    }
}
