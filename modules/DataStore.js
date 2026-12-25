class DataStore {
    constructor() {
        console.log('DataStore');
        
        this.store = new Map();
    }

    get(key, defaultValue = undefined) {
        return this.store.has(key) ? this.store.get(key) : defaultValue;
    }

    set(key, value) {
        this.store.set(key, value);
        return this;
    }

    has(key) {
        return this.store.has(key);
    }

    delete(key) {
        return this.store.delete(key);
    }

    clear() {
        this.store.clear();
    }

    keys() {
        return Array.from(this.store.keys());
    }

    values() {
        return Array.from(this.store.values());
    }

    entries() {
        return Array.from(this.store.entries());
    }

    getAll() {
        return Object.fromEntries(this.store);
    }

    get size() {
        return this.store.size;
    }

    getOrSet(key, defaultValue) {
        if (this.store.has(key)) {
            return this.store.get(key);
        }
        const value = typeof defaultValue === 'function' ? defaultValue() : defaultValue;
        this.store.set(key, value);
        return value;
    }

    update(key, updater, defaultValue = undefined) {
        const next = updater(this.get(key, defaultValue));
        this.store.set(key, next);
        return next;
    }

    deleteMany(keys) {
        let count = 0;
        for (const key of keys) {
            if (this.store.delete(key)) {
                count++;
            }
        }
        return count;
    }

    setMany(entries) {
        const pairs = entries instanceof Map || Array.isArray(entries) ? entries : Object.entries(entries);
        for (const [key, value] of pairs) {
            this.store.set(key, value);
        }
        return this;
    }

    getMany(keys) {
        return keys.map((key) => this.get(key));
    }

    hasMany(keys) {
        return keys.every((key) => this.store.has(key));
    }

    filter(predicate) {
        const result = [];
        for (const [key, value] of this.store) {
            if (predicate(value, key)) {
                result.push([key, value]);
            }
        }
        return result;
    }

    find(predicate) {
        for (const [key, value] of this.store) {
            if (predicate(value, key)) {
                return [key, value];
            }
        }
        return undefined;
    }

    forEach(callback) {
        this.store.forEach((value, key) => callback(value, key));
    }

    toJSON() {
        return this.getAll();
    }

    load(data) {
        const pairs = data instanceof Map ? data : Object.entries(data || {});
        for (const [key, value] of pairs) {
            this.store.set(key, value);
        }
        return this;
    }
}

module.exports = new DataStore();
