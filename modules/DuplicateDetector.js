const crypto = require('node:crypto');
const fs = require('node:fs');

class DuplicateDetector {
    constructor(store) {
        this.store = store;
        this.streams = new Set();
        this.stopped = false;
    }

    stop() {
        this.stopped = true;
        for (const stream of this.streams) {
            stream.destroy();
        }
        this.streams.clear();
    }

    async hashFile(file) {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });
        this.streams.add(stream);
        try {
            for await (const chunk of stream) {
                hash.update(chunk);
            }
        } finally {
            stream.destroy();
            this.streams.delete(stream);
        }
        if (this.stopped) {
            throw new Error('Stopped');
        }
        return hash.digest('hex');
    }

    async findDuplicates(files) {
        const bySize = new Map();
        for (const file of files) {
            const group = bySize.get(file.size);
            if (group) {
                group.push(file);
            } else {
                bySize.set(file.size, [file]);
            }
        }
        const byHash = new Map();
        const errors = [];
        for (const group of bySize.values()) {
            if (group.length < 2) {
                continue;
            }
            for (const file of group) {
                if (this.stopped) {
                    break;
                }
                try {
                    const digest = await this.hashFile(file.path);
                    const key = `${file.size}:${digest}`;
                    const entry = byHash.get(key);
                    if (entry) {
                        entry.members.push(file.path);
                    } else {
                        byHash.set(key, { hash: digest, size: file.size, members: [file.path] });
                    }
                } catch (err) {
                    if (!this.stopped) {
                        errors.push({ path: file.path, error: err.code || err.message });
                    }
                }
            }
        }
        const groups = [];
        for (const entry of byHash.values()) {
            if (entry.members.length > 1) {
                const members = entry.members.sort();
                groups.push({ hash: entry.hash, size: entry.size, original: members[0], duplicates: members.slice(1) });
            }
        }
        groups.sort((a, b) => (a.original < b.original ? -1 : a.original > b.original ? 1 : 0));
        this.store.set('duplicates', groups);
        return { groups, errors };
    }
}

module.exports = DuplicateDetector;
