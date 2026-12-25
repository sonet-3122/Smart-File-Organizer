const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DataStore = require('../modules/DataStore');
const FileValidator = require('../modules/FileValidator');

const invalid = { name: 'ValidationError' };

async function setup(t) {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fo-val-')));
    t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
    DataStore.clear();
    const source = path.join(root, 'source');
    await fs.promises.mkdir(source);
    return { root, source, target: path.join(root, 'target'), validator: new FileValidator(DataStore) };
}

test('isInside distinguishes inside and outside paths', () => {
    const root = path.resolve('some', 'root');
    assert.equal(FileValidator.isInside(root, path.join(root, 'a', 'b')), true);
    assert.equal(FileValidator.isInside(root, root), true);
    assert.equal(FileValidator.isInside(root, path.join(root, '..', 'other')), false);
    assert.equal(FileValidator.isInside(root, path.join(root, '..', 'root-sibling')), false);
});

test('assertWithin rejects path traversal and accepts inner paths', async (t) => {
    const { root, validator } = await setup(t);
    await assert.rejects(validator.assertWithin(root, path.join(root, '..', 'escape.txt')), invalid);
    await assert.rejects(validator.assertWithin(root, path.join(root, 'a', '..', '..', 'escape.txt')), invalid);
    const inner = path.join(root, 'new', 'file.txt');
    assert.equal(await validator.assertWithin(root, inner), inner);
});

test('assertWithin rejects symlinks that resolve outside the root', async (t) => {
    const { root, source, validator } = await setup(t);
    const outside = path.join(root, 'outside');
    await fs.promises.mkdir(outside);
    try {
        await fs.promises.symlink(outside, path.join(source, 'link'), 'dir');
    } catch {
        t.skip('symlinks unavailable');
        return;
    }
    await assert.rejects(validator.assertWithin(source, path.join(source, 'link', 'file.txt')), invalid);
});

test('assertRegularFile rejects symlinks and directories', async (t) => {
    const { root, source, validator } = await setup(t);
    const file = path.join(source, 'a.txt');
    await fs.promises.writeFile(file, 'x');
    const stat = await validator.assertRegularFile(file, source);
    assert.equal(stat.size, 1);
    await assert.rejects(validator.assertRegularFile(root, root), invalid);
    try {
        await fs.promises.symlink(file, path.join(source, 'ln.txt'));
    } catch {
        return;
    }
    await assert.rejects(validator.assertRegularFile(path.join(source, 'ln.txt'), source), invalid);
});

test('sanitizeCategory accepts safe names only', async (t) => {
    const { validator } = await setup(t);
    assert.equal(validator.sanitizeCategory('My Files'), 'My Files');
    for (const bad of ['../x', 'a/b', '', '.hidden', 'Duplicates', 42, 'a..b']) {
        assert.throws(() => validator.sanitizeCategory(bad), invalid);
    }
});

test('normalizeRules lowercases extensions and rejects bad rules', async (t) => {
    const { validator } = await setup(t);
    assert.deepEqual(validator.normalizeRules({ Pics: ['JPG', '.Png'] }), { Pics: ['.jpg', '.png'] });
    assert.throws(() => validator.normalizeRules({ A: ['.x'], B: ['.x'] }), invalid);
    assert.throws(() => validator.normalizeRules({}), invalid);
    assert.throws(() => validator.normalizeRules([]), invalid);
    assert.throws(() => validator.normalizeRules({ A: 'jpg' }), invalid);
    assert.throws(() => validator.normalizeRules({ A: ['a/b'] }), invalid);
});

test('validateConfig applies defaults and stores the config', async (t) => {
    const { source, target, validator } = await setup(t);
    const config = await validator.validateConfig({ source, target });
    assert.equal(config.duplicates, 'skip');
    assert.equal(config.dryRun, false);
    assert.equal(config.source, source);
    assert.equal(config.target, target);
    assert.deepEqual(config.rules.Images.slice(0, 2), ['.jpg', '.jpeg']);
    assert.equal(DataStore.get('config'), config);
    assert.ok(Object.isFrozen(config));
});

test('validateConfig rejects invalid input', async (t) => {
    const { root, source, target, validator } = await setup(t);
    const file = path.join(root, 'plain.txt');
    await fs.promises.writeFile(file, 'x');
    await assert.rejects(validator.validateConfig(null), invalid);
    await assert.rejects(validator.validateConfig({ target }), invalid);
    await assert.rejects(validator.validateConfig({ source: '  ', target }), invalid);
    await assert.rejects(validator.validateConfig({ source, target: 'a\0b' }), invalid);
    await assert.rejects(validator.validateConfig({ source: path.join(root, 'missing'), target }), invalid);
    await assert.rejects(validator.validateConfig({ source: file, target }), invalid);
    await assert.rejects(validator.validateConfig({ source, target: file }), invalid);
    await assert.rejects(validator.validateConfig({ source, target: source }), invalid);
    await assert.rejects(validator.validateConfig({ source, target, duplicates: 'delete' }), invalid);
    await assert.rejects(validator.validateConfig({ source, target, dryRun: 'yes' }), invalid);
    await assert.rejects(validator.validateConfig({ source, target, rules: { Bad: 'x' } }), invalid);
});

test('validateConfig loads rules from a JSON file', async (t) => {
    const { root, source, target, validator } = await setup(t);
    const good = path.join(root, 'rules.json');
    const bad = path.join(root, 'bad.json');
    await fs.promises.writeFile(good, JSON.stringify({ Notes: ['TXT'] }));
    await fs.promises.writeFile(bad, '{nope');
    const config = await validator.validateConfig({ source, target, rulesFile: good, duplicates: 'Quarantine', dryRun: true });
    assert.deepEqual(config.rules, { Notes: ['.txt'] });
    assert.equal(config.duplicates, 'quarantine');
    assert.equal(config.dryRun, true);
    await assert.rejects(validator.validateConfig({ source, target, rulesFile: bad }), invalid);
    await assert.rejects(validator.validateConfig({ source, target, rulesFile: path.join(root, 'none.json') }), invalid);
});
