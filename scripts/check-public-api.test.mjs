// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * The checker is only worth its place in CI if each of its checks fails on a
 * violation. Every test plants one in a throwaway copy and expects it found;
 * the first one expects a clean copy to pass.
 *
 * Run: node --test scripts/check-public-api.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    checkApiMarkers,
    checkContract,
    checkFilesAndBlocks,
    checkScripts,
    checkXml,
    referencedKlarnaNames,
} from './check-public-api.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'compat-check-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

let counter = 0;

/** A small module tree, and a small Hyperion tree with one public and one internal class. */
function plant(files) {
    const root = join(scratch, `case-${counter += 1}`);
    const all = {
        'module/view/frontend/web/js/hyperion/element.js': "class Element extends HTMLElement { static hyperionApi = '1'; }\n",
        'module/frontend/test/element.test.js': "import { mountPaymentElement } from '@magentofullstackdev/hyperion-checkout/testing';\n",
        'module/etc/frontend/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool">'
            + '<arguments><argument name="renderers" xsi:type="array"/></arguments></type></config>\n',
        'module/Model/Options.php': "<?php\nuse Magentofullstackdev\\HyperionCheckout\\Api\\PublicInterface;\n"
            + 'class Options implements PublicInterface {}' + '\n',
        'hyperion/HyperionCheckout/registration.php': "<?php\n// Magentofullstackdev_HyperionCheckout\n",
        'hyperion/HyperionCheckout/Api/PublicInterface.php': "<?php\n/**\n * Public.\n *\n * @api\n */\ninterface PublicInterface {}\n",
        'hyperion/HyperionCheckout/Model/Payment/RendererPool.php': "<?php\n/**\n * The pool.\n *\n * @api\n */\nclass RendererPool {}\n",
        'hyperion/HyperionCheckout/Model/Internal.php': "<?php\n/**\n * Internal.\n */\nclass Internal {}\n",
        'hyperion/HyperionCheckout/Model/Configured.php': "<?php\n/**\n * Not public, its constructor is.\n *\n * @internal\n */\nclass Configured\n{\n"
            + '    /**\n     * @api\n     * @param array $routes\n     */\n    public function __construct(private readonly array $routes = []) {}\n\n'
            + '    /**\n     * @return array\n     */\n    public function routes(): array { return $this->routes; }\n}\n',
        ...files,
    };
    for (const [path, content] of Object.entries(all)) {
        mkdirSync(dirname(join(root, path)), { recursive: true });
        writeFileSync(join(root, path), content);
    }
    return { module: join(root, 'module'), hyperion: join(root, 'hyperion') };
}

test('a module that uses only the public API passes every static check', () => {
    const { module, hyperion } = plant({});
    assert.deepEqual(checkScripts(module), []);
    assert.deepEqual(checkXml(module), []);
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
    assert.deepEqual(checkFilesAndBlocks(module), []);
});

test('an import of an internal path of the checkout package is found', () => {
    const { module } = plant({
        'module/view/frontend/web/js/hyperion/element.js': "import { x } from '@magentofullstackdev/hyperion-checkout/src/store/index.js';\n",
    });
    const problems = checkScripts(module);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /element\.js:1: .*not a public path/);
});

test('an import of the theme or the shared package is found', () => {
    const { module } = plant({
        'module/frontend/test/other.test.js': "import '@magentofullstackdev/hyperion-theme';\nimport '@magentofullstackdev/hyperion-shared/payments/failure';\n",
    });
    assert.equal(checkScripts(module).length, 2);
});

test('the bare checkout package (its application entry) is not a public path', () => {
    const { module } = plant({
        'module/frontend/test/other.test.js': "import '@magentofullstackdev/hyperion-checkout';\n",
    });
    assert.equal(checkScripts(module).length, 1);
});

for (const identifier of ['checkoutConfig', 'getStore', 'flowActions', 'firstParty']) {
    test(`the identifier ${identifier} is found`, () => {
        const { module } = plant({
            'module/view/frontend/web/js/hyperion/element.js': `const value = window.${identifier};\n`,
        });
        const problems = checkScripts(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(identifier));
    });
}

test('a plugin on a Hyperion class is found', () => {
    const { module } = plant({
        'module/etc/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool">'
            + '<plugin name="mine" type="Vendor\\Module\\Plugin\\Pool"/></type></config>\n',
    });
    const problems = checkXml(module);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /a plugin on the Hyperion class/);
});

test('a preference for a Hyperion class is found', () => {
    const { module } = plant({
        'module/etc/di.xml': '<config><preference for="Magentofullstackdev\\HyperionCheckout\\Model\\Internal" type="Vendor\\Module\\Mine"/></config>\n',
    });
    const problems = checkXml(module);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /preference/);
});

for (const key of ['internal', 'builtin']) {
    test(`a pool entry with the reserved key ${key} is found`, () => {
        const { module } = plant({
            'module/etc/frontend/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Payment\\RendererPool"><arguments>'
                + `<argument name="renderers" xsi:type="array"><item name="mine" xsi:type="array"><item name="${key}" xsi:type="boolean">true</item></item></argument>`
                + '</arguments></type></config>\n',
        });
        const problems = checkXml(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(`"${key}" is reserved`));
    });
}

test('a plugin or a preference inside an XML comment is not a violation', () => {
    const { module } = plant({
        'module/etc/di.xml': '<config><!-- <preference for="Magentofullstackdev\\HyperionCheckout\\Model\\Internal" type="X"/> --></config>\n',
    });
    assert.deepEqual(checkXml(module), []);
});

test('a Hyperion class that is not marked @api is found, in PHP and in XML', () => {
    const { module, hyperion } = plant({
        'module/Model/Options.php': "<?php\nuse Magentofullstackdev\\HyperionCheckout\\Model\\Internal;\n",
        'module/etc/frontend/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Internal"/></config>\n',
    });
    const problems = checkApiMarkers(module, hyperion);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Internal is not marked @api/);
});

const CONFIGURED = 'Magentofullstackdev\\HyperionCheckout\\Model\\Configured';

test('a class whose constructor is public may get arguments in a di.xml, and a test may name it', () => {
    const { module, hyperion } = plant({
        'module/etc/frontend/di.xml': `<config><type name="${CONFIGURED}"><arguments><argument name="routes" xsi:type="array"/></arguments></type></config>\n`,
        'module/Test/Unit/Etc/DiConfigTest.php': `<?php\n$type = '${CONFIGURED}';\n`,
    });
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
});

for (const [where, path, content] of [
    ['the code of the module', 'Model/Options.php', `<?php\nuse ${CONFIGURED};\n`],
    ['another XML file', 'etc/events.xml', `<config><event name="x"><observer name="y" instance="${CONFIGURED}"/></event></config>\n`],
]) {
    test(`a class whose constructor alone is public is found in ${where}`, () => {
        const { module, hyperion } = plant({ [`module/${path}`]: content });
        const problems = checkApiMarkers(module, hyperion);
        assert.equal(problems.length, 1);
        assert.match(problems[0], new RegExp(`^${path.replaceAll('.', '\\.')}:\\d+: .*Configured is public for the arguments a di\\.xml gives it only`));
    });
}

for (const [what, xml] of [
    ['injected into another class', `<type name="X"><arguments><argument name="y" xsi:type="object">${CONFIGURED}</argument></arguments></type>`],
    ['the base of a virtual type', `<virtualType name="X" type="${CONFIGURED}"><arguments><argument name="routes" xsi:type="array"/></arguments></virtualType>`],
    ['given another lifetime', `<type name="${CONFIGURED}" shared="false"/>`],
    ['given a plugin next to its arguments', `<type name="${CONFIGURED}"><arguments><argument name="routes" xsi:type="array"/></arguments><plugin name="p" type="X"/></type>`],
    ['given arguments in one place and injected in another', `<type name="${CONFIGURED}"><arguments><argument name="routes" xsi:type="array"/></arguments></type><type name="X"><arguments><argument name="y" xsi:type="object">${CONFIGURED}</argument></arguments></type>`],
]) {
    test(`a class whose constructor alone is public is found in a di.xml when it is ${what}`, () => {
        const { module, hyperion } = plant({ 'module/etc/frontend/di.xml': `<config>${xml}</config>\n` });
        const problems = checkApiMarkers(module, hyperion);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /^etc\/frontend\/di\.xml:1: .*Configured is public for the arguments a di\.xml gives it only/);
    });
}

test('a mark on another method than the constructor does not count', () => {
    const { module, hyperion } = plant({
        'module/etc/frontend/di.xml': '<config><type name="Magentofullstackdev\\HyperionCheckout\\Model\\Internal"/></config>\n',
        'hyperion/HyperionCheckout/Model/Internal.php': '<?php\n/**\n * Internal.\n */\nclass Internal\n{\n'
            + '    /**\n     * @api\n     */\n    public function hit(): bool { return true; }\n\n'
            + '    /**\n     * Starts empty.\n     */\n    public function __construct() {}\n}\n',
    });
    const problems = checkApiMarkers(module, hyperion);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Internal is not marked @api/);
});

test('a Hyperion class that does not exist is found', () => {
    const { module, hyperion } = plant({
        'module/Model/Options.php': "<?php\nuse Magentofullstackdev\\HyperionCheckout\\Api\\Gone;\n",
    });
    assert.match(checkApiMarkers(module, hyperion)[0], /Gone was not found/);
});

test('the @api check refuses to pass without the Hyperion modules', () => {
    const { module } = plant({});
    assert.equal(checkApiMarkers(module, join(scratch, 'nowhere')).length, 1);
    assert.equal(checkApiMarkers(module, null).length, 1);
});

test('the classes of this module itself are not taken for Hyperion classes', () => {
    const { module, hyperion } = plant({
        'module/Model/Options.php': "<?php\nnamespace Magentofullstackdev\\HyperionCompatKlarna\\Model;\nclass Options {}\n",
    });
    assert.deepEqual(checkApiMarkers(module, hyperion), []);
});

for (const [kind, path, content] of [
    ['a template in the layout', 'view/frontend/layout/page.xml', '<page><block name="mine" template="Magentofullstackdev_HyperionCheckout::checkout.phtml"/></page>\n'],
    ['a template in PHP', 'Block/Mine.php', "<?php\n$this->setTemplate('Magentofullstackdev_HyperionCore::head/scripts.phtml');\n"],
    ['a script in the renderer entry', 'etc/frontend/di.xml', '<config><item name="module">Magentofullstackdev_HyperionCheckout::assets/main.js</item></config>\n'],
]) {
    test(`${kind} that belongs to a Hyperion module is found`, () => {
        const { module } = plant({ [`module/${path}`]: content });
        const problems = checkFilesAndBlocks(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /is a file of a Hyperion module/);
    });
}

for (const [kind, instruction] of [
    ['a reference to', '<referenceBlock name="hyperion.checkout" remove="true"/>'],
    ['a move into', '<move element="mine" destination="hyperion.checkout"/>'],
]) {
    test(`${kind} a Hyperion block is found`, () => {
        const { module } = plant({ 'module/view/frontend/layout/hyperion_checkout_index.xml': `<page><body>${instruction}</body></page>\n` });
        const problems = checkFilesAndBlocks(module);
        assert.equal(problems.length, 1);
        assert.match(problems[0], /the Hyperion block "hyperion\.checkout"/);
    });
}

test('a file of this module, a block of another vendor and a comment are not violations', () => {
    const { module } = plant({
        'module/etc/frontend/di.xml': '<config><item name="module">Magentofullstackdev_HyperionCompatKlarna::js/hyperion/payments.js</item></config>\n',
        'module/view/frontend/layout/hyperion_checkout_index.xml': '<page><body><!-- <referenceBlock name="hyperion.checkout"/> -->'
            + '<referenceBlock name="klarna.interoperability.header" remove="true"/></body></page>\n',
    });
    assert.deepEqual(checkFilesAndBlocks(module), []);
});

test("the names of Klarna's extension are listed, the ones of this module are not", () => {
    const { module } = plant({
        'module/etc/frontend/di.xml': '<config><type name="Klarna\\Kp\\Model\\Initialization\\Action">'
            + '<plugin name="mine" type="Magentofullstackdev\\HyperionCompatKlarna\\Plugin\\Mine"/></type></config>\n',
        'module/etc/module.xml': '<config><module name="Klarna_Kp"/></config>\n',
        'module/view/frontend/layout/page.xml': '<page><referenceBlock name="klarna.interoperability.header" remove="true"/></page>\n',
    });
    assert.deepEqual(referencedKlarnaNames(module), ['Klarna\\Kp\\Model\\Initialization\\Action', 'Klarna_Kp', 'klarna.interoperability.header']);
});

// The copies live inside the repository: the test runner only serves files below its root.
const planted = join(ROOT, 'frontend', '.planted');
const ELEMENT = join(ROOT, 'view/frontend/web/js/hyperion/payments.js');
after(() => rmSync(planted, { recursive: true, force: true }));

test('the contract suite passes for an unchanged copy of the element at the planted path', { timeout: 120000 }, () => {
    mkdirSync(planted, { recursive: true });
    const copy = join(planted, 'unchanged-element.js');
    writeFileSync(copy, readFileSync(ELEMENT, 'utf8'));
    assert.deepEqual(checkContract(ROOT, { KLARNA_ELEMENT_MODULE: copy }), []);
});

test('the contract suite fails for an element that breaks the contract', { timeout: 120000 }, () => {
    const source = readFileSync(ELEMENT, 'utf8');
    assert.match(source, /static hyperionApi = '1';/);
    mkdirSync(planted, { recursive: true });
    const broken = join(planted, 'broken-element.js');
    // An element that does not declare the API version it was written for is not used by the checkout.
    writeFileSync(broken, source.replace(/static hyperionApi = '1';/, ''));
    const problems = checkContract(ROOT, { KLARNA_ELEMENT_MODULE: broken });
    assert.equal(problems.length, 1);
    // The suite's own verdict, not a file the runner could not load.
    assert.match(problems[0], /hyperionApi/);
    assert.doesNotMatch(problems[0], /Cannot find module/);
});

test('the contract suite passes for the element as shipped', { timeout: 120000 }, () => {
    assert.deepEqual(checkContract(ROOT), []);
});
