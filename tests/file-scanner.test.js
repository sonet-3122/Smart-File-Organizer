const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DataStore = require('../modules/DataStore');
const FileValidator = require('../modules/FileValidator');
const FileScanner = require('../modules/FileScanner');

async function setup(t, files) {
    const root = await fs.promises.realpath(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fo-scan-')));
    t.after(() => fs.promises.rm(root, { recursive: true, force: true }));
    DataStore.clear();
    const source = path.join(root, 'source');
    await fs.promises.mkdir(source, { recursive: true });
    for (const [name, content] of Object.entries(files)) {
        const file = path.join(source, name);
        await fs.promises.mkdir(path.dirname(file), { recursive: true });
        await fs.promises.writeFile(file, content);
    }
    const target = path.join(source, 'organized');
    const config = await new FileValidator(DataStore).validateConfig({ source, target });
    return { root, source, target, config };
}

test('scan finds nested files and categorizes by extension', async (t) => {
    const { config } = await setup(t, { 'a.jpg': 'x', 'b.TXT': 'hello', 'c.xyz': '?', 'sub/d.mp3': 'abc' });
    const scanner = new FileScanner(DataStore, new FileValidator(DataStore));
    const result = await scanner.scan(config);
    assert.deepEqual(result.files.map((f) => [f.name, f.category]), [['a.jpg', 'Images'], ['b.TXT', 'Documents'], ['c.xyz', 'Other'], ['d.mp3', 'Audio']]);
    assert.equal(result.files[1].ext, '.txt');
    assert.equal(result.files[1].size, 5);
    assert.deepEqual(result.categories, { Images: 1, Documents: 1, Other: 1, Audio: 1 });
    assert.deepEqual(DataStore.get('categories'), result.categories);
    assert.equal(DataStore.get('scanned').length, 4);
    assert.deepEqual(result.errors, []);
});

test('scan excludes the target directory', async (t) => {
    const { config, target } = await setup(t, { 'a.jpg': 'x' });
    await fs.promises.mkdir(path.join(target, 'Images'), { recursive: true });
    await fs.promises.writeFile(path.join(target, 'Images', 'old.jpg'), 'old');
    const result = await new FileScanner(DataStore, new FileValidator(DataStore)).scan(config);
    assert.deepEqual(result.files.map((f) => f.name), ['a.jpg']);
});

test('scan skips symbolic links', async (t) => {
    const { config, source } = await setup(t, { 'a.jpg': 'x' });
    try {
        await fs.promises.symlink(path.join(source, 'a.jpg'), path.join(source, 'link.jpg'));
    } catch {
        t.skip('symlinks unavailable');
        return;
    }
    const result = await new FileScanner(DataStore, new FileValidator(DataStore)).scan(config);
    assert.deepEqual(result.files.map((f) => f.name), ['a.jpg']);
    assert.equal(result.skipped.length, 1);
    assert.equal(result.skipped[0].reason, 'symlink');
});

test('scan reports unreadable or missing directories as errors', async (t) => {
    const { root, target } = await setup(t, {});
    const scanner = new FileScanner(DataStore, new FileValidator(DataStore));
    const result = await scanner.scan({ source: path.join(root, 'missing'), target, rules: FileValidator.DEFAULT_RULES });
    assert.deepEqual(result.files, []);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].error, 'ENOENT');
});

test('stopped scanner returns no files', async (t) => {
    const { config } = await setup(t, { 'a.jpg': 'x' });
    const scanner = new FileScanner(DataStore, new FileValidator(DataStore));
    scanner.stop();
    const result = await scanner.scan(config);
    assert.deepEqual(result.files, []);
});

test('categorize falls back to Other and is case-insensitive', () => {
    const scanner = new FileScanner(DataStore, new FileValidator(DataStore));
    const map = scanner.buildExtensionMap({ Pics: ['.png'] });
    assert.equal(scanner.categorize('X.PNG', map), 'Pics');
    assert.equal(scanner.categorize('noext', map), 'Other');
    assert.equal(scanner.categorize('.hidden', map), 'Other');
});
