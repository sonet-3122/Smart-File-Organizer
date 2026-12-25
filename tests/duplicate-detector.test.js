const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DataStore = require('../modules/DataStore');
const DuplicateDetector = require('../modules/DuplicateDetector');

async function setup(t) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'fo-dup-'));
    t.after(() => fs.promises.rm(dir, { recursive: true, force: true }));
    DataStore.clear();
    const make = async (name, content) => {
        const file = path.join(dir, name);
        await fs.promises.writeFile(file, content);
        return { path: file, size: Buffer.byteLength(content) };
    };
    return { dir, make };
}

test('hashFile matches crypto SHA-256 for multi-chunk files', async (t) => {
    const { make } = await setup(t);
    const content = Buffer.alloc(3 * 1024 * 1024 + 17, 'abc');
    const file = await make('big.bin', content);
    const detector = new DuplicateDetector(DataStore);
    const expected = crypto.createHash('sha256').update(content).digest('hex');
    assert.equal(await detector.hashFile(file.path), expected);
    assert.equal(detector.streams.size, 0);
});

test('findDuplicates groups identical content and records it in the store', async (t) => {
    const { make } = await setup(t);
    const files = [await make('a.txt', 'same'), await make('b.txt', 'same'), await make('c.txt', 'same'), await make('d.txt', 'other!')];
    const detector = new DuplicateDetector(DataStore);
    const { groups, errors } = await detector.findDuplicates(files);
    assert.deepEqual(errors, []);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].original, files[0].path);
    assert.deepEqual(groups[0].duplicates, [files[1].path, files[2].path]);
    assert.equal(groups[0].hash, crypto.createHash('sha256').update('same').digest('hex'));
    assert.deepEqual(DataStore.get('duplicates'), groups);
});

test('same size but different content is not a duplicate', async (t) => {
    const { make } = await setup(t);
    const files = [await make('a.txt', 'abcd'), await make('b.txt', 'abce')];
    const { groups } = await new DuplicateDetector(DataStore).findDuplicates(files);
    assert.deepEqual(groups, []);
    assert.deepEqual(DataStore.get('duplicates'), []);
});

test('unreadable candidate files are reported as errors', async (t) => {
    const { dir, make } = await setup(t);
    const real = await make('a.txt', 'abcd');
    const ghost = { path: path.join(dir, 'ghost.txt'), size: 4 };
    const { groups, errors } = await new DuplicateDetector(DataStore).findDuplicates([real, ghost]);
    assert.deepEqual(groups, []);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].path, ghost.path);
    assert.equal(errors[0].error, 'ENOENT');
});

test('stopped detector rejects hashing and finds nothing', async (t) => {
    const { make } = await setup(t);
    const files = [await make('a.txt', 'same'), await make('b.txt', 'same')];
    const detector = new DuplicateDetector(DataStore);
    detector.stop();
    await assert.rejects(detector.hashFile(files[0].path), { message: 'Stopped' });
    const { groups } = await detector.findDuplicates(files);
    assert.deepEqual(groups, []);
});
