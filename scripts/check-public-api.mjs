#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Sergiu Ro -- magentofullstackdev

/**
 * Proves that this module uses nothing of Hyperion but its public extension
 * API. Four checks, all of them run by CI:
 *
 *   1. Scripts: no import of a Hyperion package path other than the public
 *      ones of the checkout package (`extension-api`, `testing`, `fixtures`),
 *      and none of the identifiers that reach into the checkout's internals.
 *   2. XML and PHP: no plugin and no preference on a Hyperion class, no pool
 *      entry key reserved for Hyperion's own modules, and every Hyperion
 *      class or interface the module names is marked `@api`. A class whose
 *      constructor alone carries the mark is a di.xml contract: a di.xml may
 *      give it arguments, the code of the module may not name it.
 *   3. PHP, XML, templates and scripts: no template, script or other file of a
 *      Hyperion module (`Magentofullstackdev_Hyperion...::path`), and no layout
 *      instruction on a Hyperion block.
 *   4. The payment renderer contract suite of the checkout's testing kit
 *      passes for the element.
 *
 * Usage:
 *   node scripts/check-public-api.mjs --hyperion <directory>
 *
 * `<directory>` holds the Hyperion modules: `app/code/Magentofullstackdev` of
 * a checkout of the Hyperion repository, or `vendor/magentofullstackdev` of a
 * store. `--root <directory>` checks another copy of this module;
 * `--skip-contract` leaves the last check to `npm test`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

/** Paths of the checkout package an extension may import. */
const PUBLIC_CHECKOUT_PATHS = ['extension-api', 'testing', 'fixtures'];
/** Names that only exist inside the checkout application. */
const FORBIDDEN_IDENTIFIERS = ['checkoutConfig', 'getStore', 'flowActions', 'firstParty'];
/** Keys of a pool entry that Hyperion reserves for its own modules. */
const RESERVED_ENTRY_KEYS = ['internal', 'builtin'];
const SCRIPT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.ts'];
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'vendor']);
/** The checker and its own test name the forbidden things on purpose. */
const SELF = new Set(['scripts/check-public-api.mjs', 'scripts/check-public-api.test.mjs']);

/** Every file under `root`, as paths relative to it with forward slashes. */
export function listFiles(root, directory = root) {
    const files = [];
    for (const name of readdirSync(directory)) {
        if (SKIPPED_DIRECTORIES.has(name)) continue;
        const path = join(directory, name);
        if (statSync(path).isDirectory()) files.push(...listFiles(root, path));
        else files.push(relative(root, path).split(sep).join('/'));
    }
    return files;
}

function lineOf(text, index) {
    return text.slice(0, index).split('\n').length;
}

/** Check 1: imports and identifiers of every script of the module. */
export function checkScripts(root) {
    const problems = [];
    for (const file of listFiles(root)) {
        if (SELF.has(file) || !SCRIPT_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
        const text = readFileSync(join(root, file), 'utf8');

        const packages = /@magentofullstackdev\/hyperion-([a-z-]+)(\/[^'"`\s)]*)?/g;
        for (const match of text.matchAll(packages)) {
            const name = match[1];
            const first = (match[2] ?? '').split('/')[1] ?? '';
            const allowed = name === 'checkout' && PUBLIC_CHECKOUT_PATHS.includes(first);
            if (!allowed) {
                problems.push(`${file}:${lineOf(text, match.index)}: "${match[0]}" is not a public path of Hyperion `
                    + `(only @magentofullstackdev/hyperion-checkout/${PUBLIC_CHECKOUT_PATHS.join(', /')})`);
            }
        }

        for (const identifier of FORBIDDEN_IDENTIFIERS) {
            const pattern = new RegExp(`\\b${identifier}\\b`, 'g');
            for (const match of text.matchAll(pattern)) {
                problems.push(`${file}:${lineOf(text, match.index)}: "${identifier}" reaches into the checkout's internals `
                    + '(an element gets `config`, `options` and `context`)');
            }
        }
    }
    return problems;
}

const HYPERION_CLASS = /Magentofullstackdev\\+Hyperion(?!Compat)[A-Za-z0-9]*(?:\\+[A-Za-z0-9_]+)+/g;

function normalizeClass(name) {
    return name.replace(/\\+/g, '\\');
}

/** Check 2a: no plugin and no preference on a Hyperion class. */
export function checkXml(root) {
    const problems = [];
    for (const file of listFiles(root)) {
        if (!file.endsWith('.xml')) continue;
        const text = readFileSync(join(root, file), 'utf8').replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));

        for (const match of text.matchAll(/<preference\b[^>]*>/g)) {
            if (match[0].match(HYPERION_CLASS)) {
                problems.push(`${file}:${lineOf(text, match.index)}: a preference names a Hyperion class`);
            }
        }
        for (const match of text.matchAll(/<type\b[^>]*\bname="([^"]+)"[^>]*>([\s\S]*?)<\/type>/g)) {
            if (match[1].match(HYPERION_CLASS) && /<plugin\b/.test(match[2])) {
                problems.push(`${file}:${lineOf(text, match.index)}: a plugin on the Hyperion class ${normalizeClass(match[1])}`);
            }
        }
        for (const match of text.matchAll(/<plugin\b[^>]*>/g)) {
            if (match[0].match(HYPERION_CLASS)) {
                problems.push(`${file}:${lineOf(text, match.index)}: a plugin implemented by a Hyperion class`);
            }
        }
        // Hyperion honors these keys for a module whose name starts like its own, which this one does.
        for (const match of text.matchAll(/<item\b[^>]*\bname="([^"]+)"/g)) {
            if (RESERVED_ENTRY_KEYS.includes(match[1])) {
                problems.push(`${file}:${lineOf(text, match.index)}: the entry key "${match[1]}" is reserved for Hyperion's own modules`);
            }
        }
    }
    return problems;
}

/** Text files that can name a file of another module. */
const NAMING_EXTENSIONS = [...SCRIPT_EXTENSIONS, '.php', '.phtml', '.xml', '.html', '.css'];
const HYPERION_FILE = /Magentofullstackdev_Hyperion(?!Compat)[A-Za-z0-9]*::[^\s'"<>]*/g;
/** Hyperion names its blocks and containers `hyperion.<area>...`. */
const HYPERION_BLOCK = /^hyperion[._-]/;

/** Check 3: no file of a Hyperion module and no layout instruction on a Hyperion block. */
export function checkFilesAndBlocks(root) {
    const problems = [];
    for (const file of listFiles(root)) {
        if (SELF.has(file) || !NAMING_EXTENSIONS.some((extension) => file.endsWith(extension))) continue;
        const text = readFileSync(join(root, file), 'utf8');
        for (const match of text.matchAll(HYPERION_FILE)) {
            problems.push(`${file}:${lineOf(text, match.index)}: "${match[0]}" is a file of a Hyperion module, not part of its public API`);
        }
        if (!/(^|\/)layout\/[^/]+\.xml$/.test(file)) continue;
        const layout = text.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, ' '));
        for (const match of layout.matchAll(/<(?:referenceBlock|referenceContainer|block|container|move)\b[^>]*>/g)) {
            for (const [, attribute, name] of match[0].matchAll(/\b(name|element|destination|before|after)="([^"]*)"/g)) {
                if (HYPERION_BLOCK.test(name)) {
                    problems.push(`${file}:${lineOf(layout, match.index)}: the layout names the Hyperion block "${name}" (${attribute})`);
                }
            }
        }
    }
    return problems;
}

/** Every Hyperion class the module names in PHP or XML, with every place (`file:line`). */
export function referencedHyperionClasses(root) {
    const references = new Map();
    for (const file of listFiles(root)) {
        if (!file.endsWith('.php') && !file.endsWith('.xml')) continue;
        const text = readFileSync(join(root, file), 'utf8');
        for (const match of text.matchAll(HYPERION_CLASS)) {
            const name = normalizeClass(match[0]);
            if (!references.has(name)) references.set(name, []);
            references.get(name).push(`${file}:${lineOf(text, match.index)}`);
        }
    }
    return references;
}

/**
 * What the module names of Klarna's extension: classes, modules and layout
 * blocks, the module's own tests left out. Not a check (the module exists to
 * use that extension), a list to compare with a new release of it.
 */
export function referencedKlarnaNames(root) {
    const names = new Set();
    for (const file of listFiles(root)) {
        if (file.startsWith('Test/') || (!file.endsWith('.php') && !file.endsWith('.xml'))) continue;
        const text = readFileSync(join(root, file), 'utf8');
        for (const match of text.matchAll(/(?<![A-Za-z0-9_\\])\\?(Klarna\\+[A-Za-z0-9_\\]+)/g)) names.add(normalizeClass(match[1]));
        for (const match of text.matchAll(/\bKlarna_[A-Za-z0-9]+(?:::[^\s'"<>]*)?/g)) names.add(match[0]);
        for (const match of text.matchAll(/\b(?:name|element)="(klarna\.[^"]+)"/g)) names.add(match[1]);
    }
    return [...names].sort();
}

/** Module name (`HyperionCheckout`) to its directory under `hyperionDirectory`. */
function hyperionModules(hyperionDirectory) {
    const modules = new Map();
    for (const name of readdirSync(hyperionDirectory)) {
        const registration = join(hyperionDirectory, name, 'registration.php');
        if (!existsSync(registration)) continue;
        const match = readFileSync(registration, 'utf8').match(/Magentofullstackdev_([A-Za-z0-9]+)/);
        if (match) modules.set(match[1], join(hyperionDirectory, name));
    }
    return modules;
}

const API_MARK = /^\s*\*\s*@api\b/m;

/** The docblock right above the constructor, or an empty string. */
function constructorDocblock(source) {
    return source.match(/\/\*\*(?:(?!\*\/)[\s\S])*\*\/(?=\s*public function __construct\b)/)?.[0] ?? '';
}

/**
 * Whether `file` is a di.xml whose `places` mentions of the class are all a
 * `<type>` that holds its arguments and nothing else: no injection of the
 * class, no virtual type of it, no other lifetime, no plugin.
 */
function givesArgumentsOnly(root, file, name, places) {
    if (!/(?:^|\/)di\.xml$/.test(file)) return false;
    const between = '(?:\\s|<!--[\\s\\S]*?-->)*';
    const type = new RegExp(`<type\\s+name="${name.replaceAll('\\', '\\\\')}"\\s*>${between}<arguments>(?:(?!</arguments>)[\\s\\S])*</arguments>${between}</type>`, 'g');
    return (readFileSync(join(root, file), 'utf8').match(type) ?? []).length === places;
}

/**
 * Check 2b: every referenced Hyperion class or interface carries `@api`.
 *
 * On the constructor alone the mark covers the arguments a di.xml gives the
 * class. That place is a configuration file, or a unit test that reads it.
 */
export function checkApiMarkers(root, hyperionDirectory) {
    const problems = [];
    if (!hyperionDirectory || !existsSync(hyperionDirectory)) {
        return [`the Hyperion modules were not found at "${hyperionDirectory ?? ''}" (pass --hyperion <directory>)`];
    }
    const modules = hyperionModules(hyperionDirectory);
    if (modules.size === 0) return [`no Hyperion module found under "${hyperionDirectory}"`];

    for (const [name, places] of referencedHyperionClasses(root)) {
        const [, module, ...rest] = name.split('\\');
        const directory = modules.get(module);
        const file = directory ? `${join(directory, ...rest)}.php` : null;
        if (file === null || !existsSync(file)) {
            problems.push(`${places[0]}: ${name} was not found in the Hyperion modules`);
            continue;
        }
        const source = readFileSync(file, 'utf8');
        const declaration = source.search(/^(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s/m);
        const docblocks = [...source.slice(0, declaration < 0 ? source.length : declaration).matchAll(/\/\*\*[\s\S]*?\*\//g)];
        const last = docblocks.at(-1)?.[0] ?? '';
        if (API_MARK.test(last)) continue;
        if (API_MARK.test(constructorDocblock(source))) {
            const fileOf = (place) => place.slice(0, place.lastIndexOf(':'));
            const other = places.find((place) => !place.startsWith('Test/')
                && !givesArgumentsOnly(root, fileOf(place), name, places.filter((one) => fileOf(one) === fileOf(place)).length));
            if (other === undefined) continue;
            problems.push(`${other}: ${name} is public for the arguments a di.xml gives it only, nothing else may name it`);
            continue;
        }
        problems.push(`${places[0]}: ${name} is not marked @api: it is not part of Hyperion's public API`);
    }
    return problems;
}

/** Check 4: the contract suite of the testing kit, through the module's own test. */
export function checkContract(root, env = {}) {
    const frontend = join(root, 'frontend');
    if (!existsSync(join(frontend, 'node_modules'))) {
        return ['frontend/node_modules is missing: run `npm ci` in frontend/ first'];
    }
    const run = spawnSync('npx', ['vitest', 'run', 'test/contract.test.js'], {
        cwd: frontend,
        encoding: 'utf8',
        env: { ...process.env, ...env },
    });
    if (run.status === 0) return [];
    const tail = `${run.stdout ?? ''}\n${run.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n');
    return [`the payment renderer contract suite failed (exit code ${run.status}):\n${tail}`];
}

function main(argv) {
    const args = { root: resolve(HERE, '..'), hyperion: null, skipContract: false };
    for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] === '--root') args.root = resolve(argv[++i] ?? '');
        else if (argv[i] === '--hyperion') args.hyperion = resolve(argv[++i] ?? '');
        else if (argv[i] === '--skip-contract') args.skipContract = true;
        else {
            console.error(`unknown argument: ${argv[i]}`);
            return 2;
        }
    }
    const checks = [
        ['scripts: imports and identifiers', () => checkScripts(args.root)],
        ['XML: no plugin, preference or reserved entry key', () => checkXml(args.root)],
        ['PHP and XML: every Hyperion class used is @api', () => checkApiMarkers(args.root, args.hyperion)],
        ['no file and no layout block of a Hyperion module', () => checkFilesAndBlocks(args.root)],
    ];
    if (!args.skipContract) checks.push(['contract suite of the testing kit', () => checkContract(args.root)]);

    let failed = 0;
    for (const [title, run] of checks) {
        const problems = run();
        console.log(`${problems.length === 0 ? 'ok  ' : 'FAIL'}  ${title}`);
        for (const problem of problems) console.log(`      ${problem}`);
        failed += problems.length;
    }
    const used = [...referencedHyperionClasses(args.root).keys()].sort();
    console.log(`Hyperion classes used: ${used.length === 0 ? 'none' : used.join(', ')}`);
    console.log(`Names of Klarna's extension used: ${referencedKlarnaNames(args.root).join(', ') || 'none'}`);
    return failed === 0 ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exit(main(process.argv.slice(2)));
}
