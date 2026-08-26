'use strict';

Object.defineProperty(exports, '__esModule', { value: true });

/**
 * AppDB — lightweight embedded database on top of IndexedDB with a
 * NeDB/MongoDB-style API. See {@link module:appdb} for the client factory.
 *
 * @module appdb
 */

const isNode = typeof process !== 'undefined' && process.versions?.node;

/**
 * AppDB client factory. Creates an instance of the database client.
 *
 * The client exposes a low-level API (`setItem`, `setItems`, `getItem`,
 * `getItems`, `deleteItem`) and an ORM-like API per store (`insert`, `find`,
 * `update`, `remove`) returned by `init`. Every method supports both
 * callbacks and Promises: when no callback is passed, a Promise is returned
 * that resolves with `{ error, result }` (Promises never reject).
 *
 * In browser environments the client can offload all IndexedDB work into a
 * Web Worker: the worker code is generated on the fly from the functions of
 * this module and executed from a Blob URL.
 *
 * @constructor
 * @name appdb
 * @param {boolean} [inWorker=false] - Run database operations inside a Web Worker (ignored in Node.js).
 * @param {string[]} [buffer=[]] - Names of stores whose writes are duplicated into the special `buffer` store.
 * @param {string[]} [cachelock=[]] - Names of stores for which the in-memory cache is permanently disabled.
 * @returns {object} Client instance with `init`, `setItem`, `setItems`, `getItem`, `getItems` and `deleteItem` methods.
 */
function appdb (inWorker = false, buffer = [], cachelock = []) {
    if (isNode) inWorker = false;
    buffer = buffer.filter((storeName) => storeName !== 'buffer');
    let worker = null;

    if (inWorker) {
        const workerCode = `
        const thread = 'worker';
        const worker = null;
        const buffer = '${buffer}'.split(',');

        ${createUUID}
        ${objectId}
        ${difference}
        ${objectConverter}
        ${emptyObject}
        ${hasOperators}
        ${hasNestedOperators}
        ${openIndexedDB}
        ${getCollector}
        ${setItem}
        ${setItems}
        ${getItem}
        ${getItems}
        ${deleteItem}
        ${clearStore}

        const collector = getCollector();

        const methods = {
            setItem: setItem,
            setItems: setItems,
            getItem: getItem,
            getItems: getItems,
            deleteItem: deleteItem,
            clearStore: clearStore
        }

        self.onmessage = function(e) {
            const method = e.data[0].split(':')[0];
            methods[method](e.data[1], e.data[2], e.data[3], (error, result) => {
                if (!Array.isArray(result) || !result.length) {
                    self.postMessage([e.data[0], error, result]);
                } else {
                    const length = result.length;
                    while (result.length > 0) {
                        const part = result.splice(0, 1000);
                        self.postMessage([e.data[0], error, part, length]);
                    }
                }
                return result = null, delete e.data;
            }, e.data[4]);
        };`;

        const blob = new Blob([workerCode], {
            type: "application/json",
        });

        worker = new Worker(URL.createObjectURL(blob));

        worker.onmessage = function (e) {
            this.dispatchEvent(new CustomEvent(e.data[0], { bubbles: false, detail: { error: e.data[1], result: e.data[2], length: e.data[3] } }));
            return delete e.data;
        };
    }

    /**
     * Forwards a database call to the Web Worker and routes the response back.
     *
     * Each call gets a unique target name (`method:randomId`) that is used as
     * the event type for the worker response. Array results are transferred
     * in chunks of 1000 items and reassembled on the main thread.
     *
     * @param {string} method - Name of the worker method to call (`setItem`, `getItems`, ...).
     * @param {IArguments|Array} transfer - Original arguments of the intercepted call (functions are stripped).
     * @param {Function} callback - Receives `(error, result)` once the worker responds.
     * @returns {Worker} The worker the listener was attached to.
     */
    async function workerBridge(method, transfer, callback) {
        const target = `${method}:${(Math.random().toString(36).substring(2))}`;
        transfer = Array.from(transfer).filter((item) => typeof item !== 'function');
        transfer.unshift(target);
        worker.postMessage(transfer);
        let result = [];
        const workerResult = (e) => {
            if (e.detail.length) {
                result = result.concat(e.detail.result);
                if (result.length === e.detail.length || e.detail.error) {
                    callback(e.detail.error, result);
                    return worker.removeEventListener(target, workerResult), result = [];
                }
            } else {
                callback(e.detail.error, e.detail.result);
                return worker.removeEventListener(target, workerResult);
            }
        };
        return worker.addEventListener(target, workerResult), transfer = null;
    }

    /**
     * Generates a random alphanumeric identifier (not used for `_id`, kept for worker compatibility).
     *
     * @returns {string} Random ID starting with a letter.
     */
    function createUUID() {
        const chars = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z'];
        return chars[Math.floor(Math.random() * chars.length)] + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
    }

    /**
     * Generates a MongoDB-style ObjectId: hex timestamp + random hex suffix, 24 chars total.
     *
     * @returns {string} 24-character hexadecimal identifier.
     */
    function objectId() {
        const isObjectID = (id) => (/^[0-9A-F]{24}$/i.test(String(id)));
        const oid = Math.floor(new Date() / 1000).toString(16) + Math.random().toString(16).substring(2, 12) + Math.random().toString(16).substring(2, 8);
        return isObjectID(oid) ? oid : objectId();
    }

    /**
     * Computes the symmetric difference between two arrays.
     *
     * @param {Array} a1 - First array.
     * @param {Array} a2 - Second array.
     * @returns {Array[]} Tuple: items only in `a1`, items only in `a2`.
     */
    function difference(a1, a2) {
        return [a1.filter(i => !a2.includes(i)), a2.filter(i => !a1.includes(i))];
    }

    /**
     * Converts object values between the storage representation and the runtime representation.
     *
     * Before writing (`result = false`): booleans are stringified (IndexedDB
     * indexes cannot contain booleans) and range operators become
     * `IDBKeyRange` instances: `$bound` ([min, max], inclusive) maps to
     * `IDBKeyRange.bound(...)`, `$gt`/`$gte` to `IDBKeyRange.lowerBound(...)`,
     * `$lt`/`$lte` to `IDBKeyRange.upperBound(...)`; a lower and an upper
     * operator combined in one object produce a single `IDBKeyRange.bound(...)`.
     * After reading (`result = true`): the strings `'true'`/`'false'` are
     * converted back to booleans.
     *
     * @param {object} [object={}] - Object to convert.
     * @param {boolean} [result=false] - `false` for the write direction, `true` for the read direction.
     * @returns {object} New object with converted values.
     */
    function objectConverter(object = {}, result = false) {
        return Object.fromEntries(Object.entries(object).map((element, index, array) => {
            if (element[1] !== null && element[1] !== undefined) {
                if (!result) {
                    if (typeof element[1] === 'boolean') {
                        element[1] = String(element[1]);
                    } else if (element[1].$bound) {
                        element[1] = IDBKeyRange.bound(...element[1].$bound);
                    } else if (element[1].$gt !== undefined || element[1].$gte !== undefined || element[1].$lt !== undefined || element[1].$lte !== undefined) {
                        const lower = element[1].$gt !== undefined ? element[1].$gt : element[1].$gte;
                        const upper = element[1].$lt !== undefined ? element[1].$lt : element[1].$lte;
                        const lowerOpen = element[1].$gt !== undefined;
                        const upperOpen = element[1].$lt !== undefined;
                        if (lower !== undefined && upper !== undefined) {
                            element[1] = IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen);
                        } else if (lower !== undefined) {
                            element[1] = IDBKeyRange.lowerBound(lower, lowerOpen);
                        } else {
                            element[1] = IDBKeyRange.upperBound(upper, upperOpen);
                        }
                    }
                } else {
                    if (element[1] === 'false') {
                        element[1] = false;
                    } else if (element[1] === 'true') {
                        element[1] = true;
                    }
                }
            }
            return element;
        }));
    }

    /**
     * Checks whether an object has no own enumerable keys.
     *
     * @param {object} object - Object to check.
     * @returns {boolean} `true` when the object is empty.
     */
    function emptyObject(object) {
        for (let i in object) return false;
        return true;
    }

    /**
     * Checks whether an object contains top-level query operators (keys starting with `$`, e.g. `$or`).
     *
     * @param {object} object - Query object to inspect.
     * @returns {boolean} `true` when at least one top-level key is an operator.
     */
    function hasOperators(object) {
        for (let i in object) {
            if (i[0] === '$') return true;
        }
        return false;
    }

    /**
     * Checks whether an object contains nested operators (e.g. `{ field: { $in: [...] } }`).
     *
     * Range operators (`$bound`, `$gt`, `$lt`, `$gte`, `$lte`) are ignored
     * because they are handled by `getItems` directly through `IDBKeyRange`.
     *
     * @param {object} object - Query object to inspect.
     * @returns {boolean} `true` when a nested non-range operator is present.
     */
    function hasNestedOperators(object) {
        const boundOperators = ['$bound', '$gt', '$lt', '$gte', '$lte'];
        for (let i in object) {
            for (let x in object[i]) {
                if (x[0] === '$' && !boundOperators.includes(x)) return true;
            }
        }
        return false;
    }

    /**
     * Opens (and, if necessary, upgrades) a database during `init`, creating
     * every store and index declared in the `stores` schema.
     *
     * If the existing database differs from the schema (missing/extra stores
     * or indexes), the database version is incremented and the upgrade
     * callback recreates stores and indexes via `onupgradeneeded`.
     *
     * @param {string} dbName - Database name.
     * @param {Object<string, string[]>} stores - Schema: store name -> list of indexed keys.
     * @param {Function} callback - Receives `(error, database, upgrade)`.
     */
    function initIndexedDB(dbName, stores, callback) {
        function openDatabase(upgrade) {
            const dbRequest = upgrade ? indexedDB.open(dbName, upgrade) : indexedDB.open(dbName);

            dbRequest.onerror = function (event) {
                callback(event);
            };

            dbRequest.onupgradeneeded = function (event) {
                const database = event.target.result;

                database.onerror = function (event) {
                    callback(event);
                    database.close();
                };

                database.onversionchange = function (event) {
                    database.close();
                };

                function getStore(storeName) {
                    if (database.objectStoreNames.contains(storeName)) {
                        return event.currentTarget.transaction.objectStore(storeName);
                    } else {
                        return database.createObjectStore(storeName, { keyPath: "_id", autoIncrement: true });
                    }
                }

                for (let storeName of Object.keys(stores)) {
                    const objectStore = getStore(storeName);
                    const differentKeys = difference(stores[storeName], [...objectStore.indexNames]);

                    differentKeys[0].forEach(element => {
                        objectStore.createIndex(element, element, { unique: false, multiEntry: true });
                    });

                    differentKeys[1].forEach(element => {
                        objectStore.deleteIndex(element);
                    });
                }
            };

            dbRequest.onsuccess = function (event) {
                const database = event.target.result;
                const databaseStores = [...database.objectStoreNames];

                function upgradeDatabase() {
                    database.close();
                    openDatabase(database.version + 1);
                }

                const differentStores = difference(Object.keys(stores), databaseStores);
                if (differentStores[0].length > 0 || differentStores[1].length > 0) return upgradeDatabase();

                for (let storeName of databaseStores) {
                    const transaction = database.transaction([storeName]);
                    const objectStore = transaction.objectStore(storeName);
                    const differentKeys = difference(stores[storeName], [...objectStore.indexNames]);
                    if (differentKeys[0].length > 0 || differentKeys[1].length > 0) return upgradeDatabase();
                }

                callback(null, database, upgrade);
                database.close();
            };
        }

        openDatabase();
    }

    /**
     * Opens a database and ensures a single store (with indexes for the given
     * keys) exists. Used by all data methods before each operation.
     *
     * When `keys` is provided and the store is missing, the database version
     * is incremented and the store is created during `onupgradeneeded`.
     * Without `keys`, a missing store is reported as an error.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {string[]|null} keys - Keys to index, or `null` for read-only access without schema changes.
     * @param {Function} callback - Receives `(error, database)`.
     */
    function openIndexedDB(dbName, storeName, keys, callback) {
        function openDatabase(upgrade) {
            const dbRequest = upgrade ? indexedDB.open(dbName, upgrade) : indexedDB.open(dbName);

            dbRequest.onerror = function (event) {
                callback(event);
            };

            dbRequest.onupgradeneeded = function (event) {
                const database = event.target.result;

                database.onerror = function (event) {
                    callback(event);
                    database.close();
                };

                database.onversionchange = function (event) {
                    database.close();
                };

                if (!keys) return;

                function getStore() {
                    if (database.objectStoreNames.contains(storeName)) {
                        return event.currentTarget.transaction.objectStore(storeName);
                    } else {
                        return database.createObjectStore(storeName, { keyPath: "_id", autoIncrement: true });
                    }
                }

                const objectStore = getStore();
                const differentKeys = difference(keys, [...objectStore.indexNames]);

                differentKeys[0].forEach(element => {
                    objectStore.createIndex(element, element, { unique: false, multiEntry: true });
                });

                differentKeys[1].forEach(element => {
                    objectStore.deleteIndex(element);
                });
            };

            dbRequest.onsuccess = function (event) {
                const database = event.target.result;

                if (!database.objectStoreNames.contains(storeName)) {
                    if (keys) {
                        database.close();
                        return openDatabase(database.version + 1);
                    } else {
                        database.close();
                        return callback(Error('Store ' + storeName + ' not exist'));
                    }
                }

                callback(null, database);
            };
        }

        openDatabase();
    }

    /**
     * Creates the write collector: a per-method queue that serializes
     * concurrent `setItem`/`setItems` calls so only one write transaction
     * per method is active at a time. While a write is in flight, further
     * calls are pushed into `buffer` and replayed by `next()`.
     *
     * @returns {object} Collector with `setItem`, `setItems` and `getItems` slots (`buffer`, `writing`/`reading`, `next()`).
     */
    function getCollector() {
        return {
            setItem: {
                buffer: [],
                writing: false,
                next: () => {
                    collector.setItem.writing = false;
                    if (collector.setItem.buffer.length > 0) setItem(...collector.setItem.buffer.shift());
                }
            },
            setItems: {
                buffer: [],
                writing: false,
                next: () => {
                    collector.setItems.writing = false;
                    if (collector.setItems.buffer.length > 0) setItems(...collector.setItems.buffer.shift());
                }
            },
            getItems: {
                buffer: [],
                reading: false,
                next: () => {
                    collector.getItems.reading = false;
                    if (collector.getItems.buffer.length > 0) getItems(...collector.getItems.buffer.shift());
                }
            }
        }
    }

    const collector = getCollector();

    /**
     * Per-store counters of in-flight Promise calls. While at least one
     * Promise-based call is active for a store, the cache is bypassed for
     * that store so Promise callers always get fresh data from IndexedDB.
     * A counter (not a boolean flag) is used to stay correct under
     * parallel Promise requests.
     *
     * @type {Object<string, number>}
     */
    const promiselock = {};

    /**
     * Checks whether the cache is currently disabled for a store: either
     * permanently via the constructor's `cachelock` list, or temporarily
     * because Promise-based calls are in flight (`promiselock`).
     *
     * @param {string} storeName - Store name.
     * @returns {boolean} `true` when the cache must be bypassed.
     */
    function cachelocked(storeName) {
        return cachelock.includes(storeName) || promiselock[storeName] > 0;
    }

    /**
     * Marks the start of a Promise-based call for a store: increments the
     * `promiselock` counter, which forces fresh reads from IndexedDB.
     *
     * @param {string} storeName - Store name.
     */
    function cachefresh(storeName) {
        promiselock[storeName] = (promiselock[storeName] || 0) + 1;
    }

    /**
     * Marks the end of a Promise-based call for a store: decrements the
     * `promiselock` counter and removes it when it reaches zero, re-enabling
     * the cache if no other Promise calls are in flight.
     *
     * @param {string} storeName - Store name.
     */
    function cacheunlock(storeName) {
        if (promiselock[storeName] > 1) {
            promiselock[storeName]--;
        } else {
            delete promiselock[storeName];
        }
    }

    /**
     * In-memory cache of query results (main thread only).
     *
     * `data` stores document copies by `_id`; `hashes` maps a query hash to
     * the list of `_id`s that matched it. Reads return shallow copies so
     * callers cannot mutate cached documents. Writes through `setById` reset
     * all query hashes because any query result may have changed.
     */
    const cache = {
        /** Documents by `_id`.
         * @type {Object<string, object>} */
        data: {},
        /** Query hash -> matching `_id` list.
         * @type {Object<string, string[]>} */
        hashes: {},
        /**
         * Computes a fast non-cryptographic 8-char hex hash for a query descriptor.
         *
         * @param {*} data - Value to hash (serialized via `JSON.stringify`).
         * @returns {string} 8-character hex hash.
         */
        hash: (data) => ("0000000" + (JSON.stringify(data).split('').map(v => v.charCodeAt(0)).reduce((a, v) => a + ((a << 7) + (a << 3)) ^ v) >>> 0).toString(16)).substr(-8),
        /**
         * Returns cached documents for a query hash, or `null` on a cache miss.
         *
         * @param {string} hash - Query hash produced by `cache.hash`.
         * @returns {object[]|null} Copies of cached documents or `null`.
         */
        get: (hash) => {
            return cache.hashes[hash] ? cache.hashes[hash].map((id) => Object.assign({}, cache.data[id])) : null;
        },
        /**
         * Returns the cached document for a single `_id`, or `null` on a cache miss.
         *
         * @param {string} id - Document `_id`.
         * @returns {object[]|null} Single-element array with a copy of the document or `null`.
         */
        getById: (id) => {
            return cache.data[id] ? [Object.assign({}, cache.data[id])] : null;
        },
        /**
         * Stores the result of a query under its hash.
         *
         * @param {string} hash - Query hash produced by `cache.hash`.
         * @param {object[]} result - Documents that matched the query.
         */
        set: (hash, result) => {
            cache.hashes[hash] = [];
            for (let i = 0; i < result.length; i++) {
                cache.data[result[i]._id] = Object.assign({}, result[i]);
                cache.hashes[hash][i] = result[i]._id;
            }
        },
        /**
         * Upserts documents into the cache by `_id` and invalidates all query
         * hashes (any stored query result may be affected by the change).
         *
         * @param {object[]} objects - Documents to upsert.
         */
        setById: (objects) => {
            cache.hashes = {};
            for (let object of objects) {
                if (object._id) cache.data[object._id] = Object.assign({}, object);
            }
        },
        /**
         * Removes a document from the cache and from every query hash that referenced it.
         *
         * @param {string} id - Document `_id`.
         */
        delete: (id) => {
            delete cache.data[id];
            for (const hash of Object.keys(cache.hashes)) cache.hashes[hash] = cache.hashes[hash].filter((cachedId) => cachedId !== id);
        }
    };

    /**
     * Inserts or updates a single document in a store.
     *
     * The document gets `_id` (ObjectId-style), `timestamp` and, optionally,
     * `origin` fields automatically. Writes are serialized through the
     * collector: concurrent calls are queued and executed one by one.
     * If the store is listed in the constructor's `buffer`, the write is
     * duplicated into the `buffer` store. On success the in-memory cache is
     * updated (unless the store is cache-locked).
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is the saved document.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {object} object - Document to save.
     * @param {Function} [callback] - Receives `(error, result)`; omit to get a Promise.
     * @param {object} [options={ bufferlock: false, updatelock: false, origin: false }] - Options:
     *   `bufferlock` skips the duplicate write into the `buffer` store,
     *   `updatelock` uses `add` instead of `put` (fails if `_id` exists),
     *   `origin` fills the `origin` field with the generated `_id`.
     * @returns {Promise<{error: *, result: object}>|undefined}
     */
    function setItem(dbName, storeName, object, callback, options = { bufferlock: false, updatelock: false, origin: false }) {
        if (!callback) return new Promise((resolve) => setItem(dbName, storeName, object, (error, result) => resolve({ error, result }), options));

        if (worker) return workerBridge('setItem', arguments, (error, result) => {
            if (result && result._id && !cachelocked(storeName)) cache.setById([result]);
            callback(error, result);
        });

        if (collector.setItem.writing) {
            return collector.setItem.buffer.push(arguments);
        } else {
            collector.setItem.writing = true;
        }

        openIndexedDB(dbName, storeName, Object.keys(object), (error, database) => {
            if (error) return callback(error), collector.setItem.next();
            const transaction = database.transaction([storeName], 'readwrite');
            const objectStore = transaction.objectStore(storeName);
            object = objectConverter(object);
            if (!object._id) object._id = objectId();
            if (!object.origin && options.origin === true) object.origin = object._id;
            if (!object.timestamp) object.timestamp = Date.now();
            const objectRequest = !options.updatelock ? objectStore.put(object) : objectStore.add(object);

            objectRequest.onerror = function (event) {
                const message = event.target.error.message;
                callback(message);
                database.close();
                collector.setItem.next();
            };

            objectRequest.onsuccess = function (event) {
                if (objectRequest.result === object._id) {
                    let result = objectConverter(object, true);
                    if (!cachelocked(storeName)) cache.setById([result]);
                    callback(null, result);
                } else {
                    callback(Error('Data saved without result'));
                }

                database.close();
                collector.setItem.next();
            };

            if (buffer.includes(storeName) && !options.bufferlock) setItem(dbName, 'buffer', object, function (error, result) {
            });
        });
    }

    /**
     * Inserts or updates multiple documents in a store within a single transaction.
     *
     * Each document gets `_id` and `timestamp` automatically. Writes are
     * serialized through the collector (see {@link setItem}). Individual
     * constraint errors are suppressed; only real transaction errors are
     * reported. On success the in-memory cache is updated (unless the store
     * is cache-locked).
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is the array of saved documents.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {object[]} objects - Documents to save.
     * @param {Function} [callback] - Receives `(error, results)`; omit to get a Promise.
     * @param {object} [options={ bufferlock: false, updatelock: false }] - See {@link setItem} options.
     * @returns {Promise<{error: *, result: object[]}>|undefined}
     */
    function setItems(dbName, storeName, objects, callback, options = { bufferlock: false, updatelock: false }) {
        if (!callback) return new Promise((resolve) => setItems(dbName, storeName, objects, (error, result) => resolve({ error, result }), options));

        if (worker) return workerBridge('setItems', arguments, (error, results) => {
            if (results && results.length && !cachelocked(storeName)) cache.setById(results);
            callback(error, results);
        });

        if (collector.setItems.writing) {
            return collector.setItems.buffer.push(arguments);
        } else {
            collector.setItems.writing = true;
        }

        openIndexedDB(dbName, storeName, Object.keys(objects[0]), (error, database) => {
            if (error) return callback(error), collector.setItems.next();
            const transaction = database.transaction([storeName], 'readwrite');
            const objectStore = transaction.objectStore(storeName);

            for (let object of objects) {
                object = objectConverter(object);
                if (!object._id) object._id = objectId();
                if (!object.timestamp) object.timestamp = Date.now();
                const objectStoreRequest = !options.updatelock ? objectStore.put(object) : objectStore.add(object);
                objectStoreRequest.onerror = (event) => {
                    event.preventDefault();
                };
            }

            transaction.onerror = function (event) {
                const message = event.target.error.message;
                if (message.includes('already exists')) return;
                callback(message);
                database.close();
                collector.setItems.next();
            };

            transaction.oncomplete = function (event) {
                let results = objects.map((object) => objectConverter(object, true));
                if (!cachelocked(storeName)) cache.setById(results);
                callback(null, results);
                database.close();
                collector.setItems.next();
            };

            if (buffer.includes(storeName) && !options.bufferlock) setItems(dbName, 'buffer', objects, function (error, result) {
            });
        });
    }

    /**
     * Reads a single document from a store.
     *
     * With a string `id`, reads by primary key. With any other `id` value
     * (e.g. `null`), returns the latest document by `timestamp` (or by
     * primary key when no `timestamp` index exists).
     *
     * On the main thread the callback may be served from the cache first;
     * the IndexedDB read still runs in the background to refresh the cache,
     * and the callback is invoked only once. Promise-based calls lock the
     * store's cache (`cachefresh`) so they always return fresh data.
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is the document (or `undefined` when not found).
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {string|null} id - Document `_id`, or a falsy value to get the latest document.
     * @param {Function} [callback] - Receives `(error, result)`; omit to get a Promise.
     * @returns {Promise<{error: *, result: object}>|undefined}
     */
    function getItem(dbName, storeName, id, callback) {
        if (!callback) return new Promise((resolve) => {
            cachefresh(storeName);
            getItem(dbName, storeName, id, (error, result) => {
                cacheunlock(storeName);
                resolve({ error, result });
            });
        });

        const cached = {};
        {
            if (!cachelocked(storeName)) {
                cached.hash = cache.hash([dbName, storeName, id]);
                cached.results = cache.get(cached.hash) || ((typeof id === 'string') ? cache.getById(id) : null);
                if (cached.results && cached.results[0]) callback(null, cached.results[0]);
            }

            if (worker) {
                return workerBridge('getItem', arguments, (error, result) => {
                    if (!cached.results || !cached.results[0]) callback(error, result);
                    if (!cachelocked(storeName)) cache.set(cached.hash, [result]);
                });
            }
        }

        openIndexedDB(dbName, storeName, null, (error, database) => {
            if (error) return callback(error);
            const transaction = database.transaction([storeName]);
            const objectStore = transaction.objectStore(storeName);

            if (typeof id === 'string') {
                const objectRequest = objectStore.get(id);

                objectRequest.onerror = function (event) {
                    callback(event);
                    database.close();
                };

                objectRequest.onsuccess = function (event) {
                    let result = objectConverter(objectRequest.result, true);
                    if (!cached.results || !cached.results[0]) callback(null, result);
                    if (!cachelocked(storeName)) cache.set(cached.hash, [result]);
                    database.close();
                };
            } else {
                const names = objectStore.indexNames;
                const index = names.contains('timestamp') ? objectStore.index('timestamp') : null;
                const openCursorRequest = index ? index.openKeyCursor(null, 'prev') : objectStore.openKeyCursor(null, 'prev');

                openCursorRequest.onerror = () => {
                    callback(event);
                    database.close();
                };

                openCursorRequest.onsuccess = () => {
                    const objectRequest = objectStore.get(openCursorRequest.result.primaryKey);

                    objectRequest.onerror = function (event) {
                        callback(event);
                        database.close();
                    };

                    objectRequest.onsuccess = function (event) {
                        let result = objectConverter(objectRequest.result, true);
                        if (!cached.results || !cached.results[0]) callback(null, result);
                        if (!cachelocked(storeName)) cache.set(cached.hash, [result]);
                        database.close();
                    };
                };
            }
        });
    }

    /**
     * Reads all documents of a store matching a query object.
     *
     * An empty query returns all documents. When the query contains keys
     * covered by an index, the first matching index is used for the initial
     * fetch and the remaining conditions are applied in memory, including
     * range conditions produced by `$bound`, `$gt`, `$gte`, `$lt` and `$lte`
     * (converted to `IDBKeyRange` by {@link objectConverter}).
     * Results are sorted by `timestamp` descending and can be deduplicated
     * via the `unique` option.
     *
     * Caching behaves like in {@link getItem}: callbacks may be served from
     * the cache first; Promise-based calls always hit IndexedDB.
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is the array of matching documents.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {object} object - Query object (`{ field: value }`, `{ field: { $bound: [min, max] } }`, `{ field: { $gt: min } }`, or `{}` for all).
     * @param {Function} [callback] - Receives `(error, results)`; omit to get a Promise.
     * @param {object} [options={ unique: false }] - Options: `unique` — field name or list of field names to deduplicate results by.
     * @returns {Promise<{error: *, result: object[]}>|undefined}
     */
    function getItems(dbName, storeName, object, callback, options = { unique: false }) {
        if (!callback) return new Promise((resolve) => {
            cachefresh(storeName);
            getItems(dbName, storeName, object, (error, result) => {
                cacheunlock(storeName);
                resolve({ error, result });
            }, options);
        });

        const cached = {};
        {
            if (!cachelocked(storeName)) {
                cached.hash = cache.hash([dbName, storeName, object, options]);
                cached.results = cache.get(cached.hash);
                if (cached.results) callback(null, cached.results);
            }

            if (worker) {
                return workerBridge('getItems', arguments, (error, results) => {
                    if (!cached.results) callback(error, results);
                    if (!cachelocked(storeName)) cache.set(cached.hash, results);
                });
            }
        }

        openIndexedDB(dbName, storeName, null, (error, database) => {
            if (error) return callback(error);
            const transaction = database.transaction([storeName]);
            const objectStore = transaction.objectStore(storeName);
            object = objectConverter(object);
            const items = Object.entries(object);

            const success = (results) => {
                if (options.unique && options.unique.length) {
                    if (typeof options.unique === 'string') options.unique = [options.unique];
                    for (let key of options.unique) {
                        let unique = {};
                        for (let result of results) {
                            unique[result[key]] = result;
                        }
                        results = Object.values(unique);
                    }
                }

                results.sort((a, b) => b.timestamp - a.timestamp);
                results = results.map((element) => objectConverter(element, true));
                if (!cached.results) callback(null, results);
                if (!cachelocked(storeName)) cache.set(cached.hash, results);
                database.close();
            };

            if (items.length === 0) {
                const objectRequest = objectStore.getAll();
                objectRequest.onerror = function (event) {
                    callback(event);
                    database.close();
                };

                objectRequest.onsuccess = function (event) {
                    success(event.target.result);
                };

                return;
            }

            const checkValue = (value) => {
                for (const item of items) {
                    if (value[item[0]] == item[1]) continue;
                    if (Array.isArray(value[item[0]]) && (value[item[0]].includes(item[1]))) continue;
                    if (typeof item[1] !== 'object') return false;
                    if (!('lower' in item[1]) || !('upper' in item[1])) return false;
                    if (item[1].lower !== null) {
                        if (item[1].lowerOpen && value[item[0]] <= item[1].lower) return false;
                        if (!item[1].lowerOpen && value[item[0]] < item[1].lower) return false;
                    }
                    if (item[1].upper !== null) {
                        if (item[1].upperOpen && value[item[0]] >= item[1].upper) return false;
                        if (!item[1].upperOpen && value[item[0]] > item[1].upper) return false;
                    }
                }
                return true;
            };

            const allowedTypes = ['number', 'date', 'string', 'binary', 'array', 'object'];

            const target = (() => {
                for (let i = 0; i < items.length; i++) {
                    if (objectStore.indexNames.contains(items[i][0])) return i;
                }
            })();

            const index = objectStore.index(items[target][0]);
            const objectRequest = allowedTypes.some((element) => element === typeof items[target][1]) ? index.getAll(items[target][1]) : index.getAll();

            objectRequest.onerror = function (event) {
                callback(event);
                database.close();
            };

            objectRequest.onsuccess = function (event) {
                success(objectRequest.result.filter((value) => checkValue(value)));
            };
        });
    }

    /**
     * Deletes a single document by `_id` and removes it from the cache
     * (unless the store is cache-locked).
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is the deleted `_id`.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {string} id - `_id` of the document to delete.
     * @param {Function} [callback] - Receives `(error, id)`; omit to get a Promise.
     * @returns {Promise<{error: *, result: string}>|undefined}
     */
    function deleteItem(dbName, storeName, id, callback) {
        if (!callback) return new Promise((resolve) => deleteItem(dbName, storeName, id, (error, result) => resolve({ error, result })));

        if (worker) return workerBridge('deleteItem', arguments, (error, result) => {
            if (result && !cachelocked(storeName)) cache.delete(result);
            callback(error, result);
        });

        openIndexedDB(dbName, storeName, null, (error, database) => {
            if (error) return callback(error);
            const transaction = database.transaction([storeName], 'readwrite');
            const objectStore = transaction.objectStore(storeName);
            const objectRequest = objectStore.delete(id);

            objectRequest.onerror = function (event) {
                callback(event);
                database.close();
            };

            objectRequest.onsuccess = function (event) {
                if (!cachelocked(storeName)) cache.delete(id);
                callback(null, id);
                database.close();
            };
        });
    }

    /**
     * Removes all documents from a store.
     *
     * Note: the in-memory cache is not invalidated by this method.
     *
     * Without a callback, returns a Promise resolving to `{ error, result }`
     * where `result` is `true` on success.
     *
     * @param {string} dbName - Database name.
     * @param {string} storeName - Store name.
     * @param {object} options - Reserved options object (currently unused).
     * @param {Function} [callback] - Receives `(error, true)`; omit to get a Promise.
     * @returns {Promise<{error: *, result: boolean}>|undefined}
     */
    function clearStore(dbName, storeName, options, callback) {
        if (!callback) return new Promise((resolve) => clearStore(dbName, storeName, options, (error, result) => resolve({ error, result })));

        if (worker) return workerBridge('clearStore', arguments, (error, result) => callback(error, result));
        openIndexedDB(dbName, storeName, null, (error, database) => {
            if (error) return callback(error);
            const transaction = database.transaction([storeName], 'readwrite');
            const objectStore = transaction.objectStore(storeName);
            const objectRequest = objectStore.clear();

            objectRequest.onerror = function (event) {
                callback(event);
                database.close();
            };

            objectRequest.onsuccess = function (event) {
                callback(null, true);
                database.close();
            };
        });
    }

    /**
     * Initializes the database from a schema and returns the ORM-like API
     * for every declared store.
     *
     * The schema declares stores and their indexed keys; missing stores and
     * indexes are created automatically (with a version upgrade when the
     * existing database differs). `init` itself is callback-only because it
     * synchronously returns the store methods.
     *
     * @param {string} dbName - Database name.
     * @param {Object<string, string[]>} stores - Schema: store name -> list of indexed keys.
     * @param {Function} initCallback - Receives `(error, database, upgrade, isWorker)`.
     * @returns {Object<string, {update: Function, find: Function, insert: Function, remove: Function}>} Per-store methods.
     */
    function init(dbName, stores, initCallback) {
        if (stores) {
            initIndexedDB(dbName, stores, (error, database, upgrade) => {
                initCallback(error, database, upgrade, (worker ? true : false));
            });
        } else {
            return initCallback(Error('Set stores to init database'));
        }

        /**
         * Creates the `update` method bound to a store.
         *
         * @param {string} storeName - Store name.
         * @returns {Function} `update(query, update, options, callback)`.
         */
        const update = function (storeName) {
            /**
             * Updates the first document matching `query` (or the document
             * with `query._id`) using MongoDB-style operators.
             *
             * Supported operators: `$set` (assign fields), `$addToSet`
             * (append to an array if not present), `$pull` (remove matching
             * array elements). The `_id` field is never overwritten.
             *
             * Without a callback, returns a Promise resolving to
             * `{ error, result: numReplaced }`. Promise calls bypass the
             * cache and always read fresh data.
             *
             * @param {object} object - Query: `{ _id }` to update by id, or any field set to match the first document.
             * @param {object} [update={ $set: {} }] - Update operators: `$set`, `$addToSet`, `$pull`.
             * @param {object} [options={ upsert: true }] - Options (`upsert` is reported back via callback).
             * @param {Function} [callback] - Receives `(error, numReplaced, upsert, result)`; omit to get a Promise.
             * @returns {Promise<{error: *, result: number}>|undefined}
             */
            return function updateObject(object, update = { $set: {} }, options = { upsert: true }, callback) {
                if (!callback) return new Promise((resolve) => {
                    cachefresh(storeName);
                    updateObject(object, update, options, (error, numReplaced) => {
                        cacheunlock(storeName);
                        resolve({ error, result: numReplaced });
                    });
                });

                object = Object.assign({}, object);
                if (object._id) {
                    getItem(dbName, storeName, object._id, function (error, document) {
                        if (error && callback) return callback(error);
                        if (!document || !Object.keys(document).length) document = object;

                        if (update.$set) {
                            Object.keys(update.$set).forEach(key => {
                                if (document._id && key === '_id') return;
                                document[key] = update.$set[key];
                            });
                        }

                        if (update.$addToSet) {
                            Object.keys(update.$addToSet).forEach(key => {
                                if (document[key] && Array.isArray(document[key])) {
                                    if (!JSON.stringify(document[key]).includes(JSON.stringify(update.$addToSet[key]))) document[key].push(update.$addToSet[key]);
                                } else {
                                    document[key] = [update.$addToSet[key]];
                                }
                            });
                        }

                        if (update.$pull) {
                            Object.keys(update.$pull).forEach(key => {
                                if (document[key] && Array.isArray(document[key])) {
                                    document[key].forEach((element, index) => {
                                        if (JSON.stringify(element).includes(JSON.stringify(update.$pull[key]))) delete document[key][index];
                                    });
                                    document[key] = document[key].filter(item => item);
                                }
                            });
                        }

                        setItem(dbName, storeName, document, function (error, result) {
                            if (callback) callback(error, 1, options.upsert, result);
                        });
                    });
                } else {
                    getItems(dbName, storeName, object, function (error, documents) {
                        if (error && callback) return callback(error);
                        if (!documents[0] || !Object.keys(documents[0]).length) documents[0] = object;

                        if (update.$set) {
                            documents[0].timestamp = Date.now();
                            Object.keys(update.$set).forEach(key => {
                                if (documents[0]._id && key === '_id') return;
                                documents[0][key] = update.$set[key];
                            });
                        }

                        if (update.$addToSet) {
                            Object.keys(update.$addToSet).forEach(key => {
                                if (documents[0][key] && Array.isArray(documents[0][key])) {
                                    if (!JSON.stringify(documents[0][key]).includes(JSON.stringify(update.$addToSet[key]))) documents[0][key].push(update.$addToSet[key]);
                                } else {
                                    documents[0][key] = [update.$addToSet[key]];
                                }
                            });
                        }

                        if (update.$pull) {
                            Object.keys(update.$pull).forEach(key => {
                                if (documents[0][key] && Array.isArray(documents[0][key])) {
                                    documents[0][key].forEach((element, index) => {
                                        if (JSON.stringify(element).includes(JSON.stringify(update.$pull[key]))) delete documents[0][key][index];
                                    });
                                    documents[0][key] = documents[0][key].filter(item => item);
                                }
                            });
                        }

                        setItem(dbName, storeName, documents[0], function (error, result) {
                            if (callback) callback(error, 1, options.upsert, result);
                        });
                    });
                }
            }
        };

        /**
         * Creates the `find` method bound to a store.
         *
         * @param {string} storeName - Store name.
         * @returns {Function} `find(query, callback, options)`.
         */
        const find = function (storeName) {
            /**
             * Finds documents matching a query. Supports:
             * - `{ field: value }` — plain match via {@link getItems};
             * - `{ field: { $bound: [min, max] } }`, `{ field: { $gt: min } }`,
             *   `{ field: { $gte: min } }`, `{ field: { $lt: max } }`,
             *   `{ field: { $lte: max } }` — range queries via {@link getItems};
             * - `{ _id: '...' }` and `{ _id: { $in: [...] } }` — by primary key;
             * - `{ field: { $in: [...] } }` — union of per-value matches;
             * - `{ $or: [ {...}, ... ] }` — union of several queries
             *   (each branch may itself use `_id` / `$in`).
             *
             * Without a callback, returns a Promise resolving to
             * `{ error, result: documents }`. Promise calls bypass the cache
             * and always read fresh data.
             *
             * @param {object} object - Query object (may be empty to match all documents).
             * @param {Function} [callback] - Receives `(error, documents)`; omit to get a Promise.
             * @param {object} [options] - Passed through to {@link getItems} (e.g. `{ unique: 'field' }`).
             * @returns {Promise<{error: *, result: object[]}>|undefined}
             */
            return function findObjects(object, callback, options) {
                if (!callback) return new Promise((resolve) => {
                    cachefresh(storeName);
                    findObjects(object, (error, result) => {
                        cacheunlock(storeName);
                        resolve({ error, result });
                    }, options);
                });

                object = Object.assign({}, object);
                if (hasOperators(object)) {
                    if (object.$or) {
                        let results = [];
                        operatorIteration(0);

                        function operatorIteration(i) {
                            if (object.$or[i]._id) {
                                if (hasOperators(object.$or[i]._id)) {
                                    if (object.$or[i]._id.$in) {
                                        nestedOperatorIteration(0);

                                        function nestedOperatorIteration(x) {
                                            getItem(dbName, storeName, object.$or[i]._id.$in[x], function (error, document) {
                                                results = results.concat(!emptyObject(document) ? [document] : []), x++;
                                                if (x < object.$or[i]._id.$in.length) return nestedOperatorIteration(x);
                                                i++;
                                                if (i < object.$or.length) return operatorIteration(i);
                                                if (callback) callback(error, results);
                                            });
                                        }
                                    }
                                } else {
                                    getItem(dbName, storeName, object.$or[i]._id, function (error, document) {
                                        results = results.concat(!emptyObject(document) ? [document] : []), i++;
                                        if (i < object.$or.length) return operatorIteration(i);
                                        if (callback) callback(error, results);
                                    });
                                }
                            } else {
                                getItems(dbName, storeName, object.$or[i], function (error, documents) {
                                    results = results.concat(documents), i++;
                                    if (i < object.$or.length) return operatorIteration(i);
                                    if (callback) callback(error, results);
                                }, options);
                            }
                        }
                    }
                } else {
                    if (object._id) {
                        if (hasOperators(object._id)) {
                            if (object._id.$in) {
                                let results = [];
                                operatorIteration(0);

                                function operatorIteration(i) {
                                    getItem(dbName, storeName, object._id.$in[i], function (error, document) {
                                        results = results.concat(!emptyObject(document) ? [document] : []), i++;
                                        if (i < object._id.$in.length) return operatorIteration(i);
                                        if (callback) callback(error, results);
                                    });
                                }
                            }
                        } else {
                            getItem(dbName, storeName, object._id, function (error, document) {
                                if (callback) callback(error, !emptyObject(document) ? [document] : []);
                            });
                        }
                    } else if (hasNestedOperators(object)) {
                        const keys = Object.keys(object);
                        let results = [];
                        operatorIteration(0);

                        function operatorIteration(i) {
                            if (hasOperators(object[keys[i]])) {
                                if (object[keys[i]].$in) {
                                    nestedOperatorIteration(0);

                                    function nestedOperatorIteration(x) {
                                        getItems(dbName, storeName, {
                                            [keys[i]]: object[keys[i]].$in[x]
                                        }, function (error, documents) {
                                            results = results.concat(documents), x++;
                                            if (x < object[keys[i]].$in.length) return nestedOperatorIteration(x);
                                            i++;
                                            if (i < keys.length) return operatorIteration(i);
                                            if (callback) callback(error, results);
                                        }, options);
                                    }
                                }
                            } else {
                                getItems(dbName, storeName, {
                                    [keys[i]]: object[keys[i]]
                                }, function (error, documents) {
                                    results = results.concat(documents), i++;
                                    if (i < keys.length) return operatorIteration(i);
                                    if (callback) callback(error, results);
                                }, options);
                            }
                        }
                    } else {
                        getItems(dbName, storeName, object, function (error, documents) {
                            if (callback) callback(error, documents);
                        }, options);
                    }
                }
            }
        };

        /**
         * Creates the `insert` method bound to a store.
         *
         * @param {string} storeName - Store name.
         * @returns {Function} `insert(document, callback, options)`.
         */
        const insert = function (storeName) {
            /**
             * Inserts a document into the store (a thin wrapper over
             * {@link setItem}: `_id`, `timestamp` and cache handling included).
             *
             * Without a callback, returns a Promise resolving to
             * `{ error, result: document }`.
             *
             * @param {object} object - Document to insert.
             * @param {Function} [callback] - Receives `(error, document)`; omit to get a Promise.
             * @param {object} [options] - Passed through to {@link setItem}.
             * @returns {Promise<{error: *, result: object}>|undefined}
             */
            return function insertObject(object, callback, options) {
                if (!callback) return new Promise((resolve) => insertObject(object, (error, result) => resolve({ error, result }), options));

                object = Object.assign({}, object);
                setItem(dbName, storeName, object, function (error, result) {
                    if (callback) callback(error, result);
                }, options);
            }
        };

        /**
         * Creates the `remove` method bound to a store.
         *
         * @param {string} storeName - Store name.
         * @returns {Function} `remove(query, options, callback)`.
         */
        const remove = function (storeName) {
            /**
             * Removes documents matching a query:
             * - `{}` with `{ multi: true }` clears the whole store;
             * - `{ _id }` removes a single document by id;
             * - any other query removes the first match, or all matches with
             *   `{ multi: true }`.
             *
             * Without a callback, returns a Promise resolving to
             * `{ error, result: numRemoved }`. Promise calls bypass the cache
             * and always read fresh data.
             *
             * @param {object} object - Query object.
             * @param {object} [options] - Options: `multi` — remove all matches instead of the first one.
             * @param {Function} [callback] - Receives `(error, numRemoved, result)`; omit to get a Promise.
             * @returns {Promise<{error: *, result: number}>|undefined}
             */
            return function removeObjects(object, options, callback) {
                if (!callback) return new Promise((resolve) => {
                    cachefresh(storeName);
                    removeObjects(object, options, (error, numRemoved) => {
                        cacheunlock(storeName);
                        resolve({ error, result: numRemoved });
                    });
                });

                object = Object.assign({}, object);
                options = options || {};
                if (Object.keys(object).length === 0 && options.multi === true) {
                    clearStore(dbName, storeName, {}, function (error, result) {
                        if (callback) callback(error, (result ? 1 : 0), result);
                    });
                } else if (object._id) {
                    deleteItem(dbName, storeName, object._id, function (error, result) {
                        if (callback) callback(error, (result ? 1 : 0), result);
                    });
                } else {
                    getItems(dbName, storeName, object, function (error, documents) {
                        if (error && callback) return callback(error);
                        if (documents.length > 0) {
                            if (options.multi === true) {
                                let results = [];
                                for (let i = 0; i < documents.length; i++) {
                                    deleteItem(dbName, storeName, documents[i]._id, function (error, result) {
                                        results.push(result);
                                        if (i === documents.length - 1 && callback) callback(error, results.length, results);
                                    });
                                }
                            } else {
                                deleteItem(dbName, storeName, documents[0]._id, function (error, result) {
                                    if (callback) callback(error, (result ? 1 : 0), result);
                                });
                            }
                        } else {
                            if (callback) callback(null, 0, []);
                        }
                    });
                }
            }
        };

        const methods = {};
        for (const storeName of Object.keys(stores)) {
            methods[storeName] = {
                update: update(storeName),
                find: find(storeName),
                insert: insert(storeName),
                remove: remove(storeName)
            };
        }
        return methods;
    }

    return {
        init: init,
        setItem: setItem,
        setItems: setItems,
        getItem: getItem,
        getItems: getItems,
        deleteItem: deleteItem
    }
}

/**
 * AppDB MongoDB-compatible layer.
 *
 * Provides an API that mirrors the Node.js `mongodb` driver (modern,
 * Promise-based, v6 style): {@link AppDBClient} with `connect()`,
 * `db(name)`, `collection(name)` and the familiar CRUD surface
 * (`insertOne`, `find`, `updateOne`, `deleteMany`, `aggregate`, ...).
 *
 * The layer is built on top of the regular AppDB client and works with
 * the same IndexedDB databases and stores, so data written through the
 * MongoDB API stays readable through the classic AppDB API and vice versa.
 *
 * @module appdb/mongo
 */


/**
 * Generates a MongoDB-style ObjectId string: hex timestamp + random hex suffix, 24 chars total.
 *
 * @returns {string} 24-character hexadecimal identifier.
 */
function generateObjectId() {
    const timestamp = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0');
    let random = '';
    while (random.length < 16) random += Math.random().toString(16).substring(2);
    return (timestamp + random).substring(0, 24);
}

/**
 * Minimal MongoDB-compatible ObjectId.
 *
 * In AppDB identifiers are stored as plain 24-char hex strings; `ObjectId`
 * is a thin wrapper over such a string. Everywhere in this layer ObjectId
 * instances are normalized to their string form before hitting storage,
 * and comparisons are done by string value.
 *
 * @constructor
 * @param {string|ObjectId} [id] - Existing 24-char hex id; omitted to generate a new one.
 */
function ObjectId(id) {
    if (id === undefined || id === null) {
        this.id = generateObjectId();
    } else if (id instanceof ObjectId) {
        this.id = id.id;
    } else if (typeof id === 'string' && ObjectId.isValid(id)) {
        this.id = id.toLowerCase();
    } else {
        throw new Error('Argument passed in must be a string of 24 hex characters');
    }
}

/** @returns {string} The id as a 24-char hex string. */
ObjectId.prototype.toString = function () {
    return this.id;
};

/** @returns {string} The id as a 24-char hex string. */
ObjectId.prototype.toHexString = function () {
    return this.id;
};

/** @returns {string} JSON representation (hex string). */
ObjectId.prototype.toJSON = function () {
    return this.id;
};

/**
 * Compares with another ObjectId or hex string by value.
 *
 * @param {ObjectId|string} other - Value to compare with.
 * @returns {boolean} `true` when both represent the same id.
 */
ObjectId.prototype.equals = function (other) {
    if (other === null || other === undefined) return false;
    return String(other).toLowerCase() === this.id;
};

/** @returns {Date} Generation time embedded in the id. */
ObjectId.prototype.getTimestamp = function () {
    return new Date(parseInt(this.id.substring(0, 8), 16) * 1000);
};

/**
 * Checks whether a value is a valid ObjectId representation.
 *
 * @param {*} id - Value to check.
 * @returns {boolean} `true` for ObjectId instances and 24-char hex strings.
 */
ObjectId.isValid = function (id) {
    if (id instanceof ObjectId) return true;
    return typeof id === 'string' && /^[0-9a-fA-F]{24}$/.test(id);
};

/**
 * Deep clone via JSON (ObjectId instances serialize to hex strings via `toJSON`).
 *
 * @param {*} value - Value to clone.
 * @returns {*} Cloned value.
 */
function deepClone(value) {
    return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

/**
 * Deep equality comparison. Key order matters, matching MongoDB semantics
 * for exact object matches.
 *
 * @param {*} a - First value.
 * @param {*} b - Second value.
 * @returns {boolean} `true` when deeply equal.
 */
function deepEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Normalizes a value for comparison/storage: ObjectId instances become
 * their hex string form, everything else is passed through.
 *
 * @param {*} value - Value to normalize.
 * @returns {*} Normalized value.
 */
function normValue(value) {
    return value instanceof ObjectId ? value.toString() : value;
}

/**
 * Resolves a dot-notation path (`'a.b.0.c'`) against a document.
 *
 * @param {object} doc - Document to read from.
 * @param {string} path - Dot-notation path.
 * @returns {{found: boolean, value: *}} Whether the full path exists and its value.
 */
function getField(doc, path) {
    const parts = String(path).split('.');
    let value = doc;
    for (const part of parts) {
        if (value === null || value === undefined) return { found: false, value: undefined };
        if (Array.isArray(value)) {
            const index = Number(part);
            if (Number.isInteger(index) && String(index) === part) {
                if (index >= value.length) return { found: false, value: undefined };
                value = value[index];
            } else {
                return { found: false, value: undefined };
            }
        } else if (typeof value === 'object') {
            if (!(part in value)) return { found: false, value: undefined };
            value = value[part];
        } else {
            return { found: false, value: undefined };
        }
    }
    return { found: true, value: normValue(value) };
}

/**
 * Sets a dot-notation path on a document, creating intermediate containers.
 *
 * @param {object} doc - Document to modify.
 * @param {string} path - Dot-notation path.
 * @param {*} value - Value to set.
 */
function setPath(doc, path, value) {
    const parts = String(path).split('.');
    let target = doc;
    for (let i = 0; i < parts.length - 1; i++) {
        const part = parts[i];
        if (target[part] === null || typeof target[part] !== 'object') {
            target[part] = /^\d+$/.test(parts[i + 1]) ? [] : {};
        }
        target = target[part];
    }
    target[parts[parts.length - 1]] = value;
}

/**
 * Removes a dot-notation path from a document (no-op when missing).
 *
 * @param {object} doc - Document to modify.
 * @param {string} path - Dot-notation path.
 */
function unsetPath(doc, path) {
    const parts = String(path).split('.');
    let target = doc;
    for (let i = 0; i < parts.length - 1; i++) {
        if (target === null || typeof target !== 'object') return;
        target = target[parts[i]];
    }
    if (target !== null && typeof target === 'object') delete target[parts[parts.length - 1]];
}

/**
 * Equality check with MongoDB semantics: `null` matches missing fields,
 * an array field matches when it contains the condition value, ObjectId
 * compares by string.
 *
 * @param {*} value - Document field value (already normalized).
 * @param {*} condition - Condition value.
 * @param {boolean} found - Whether the field exists in the document.
 * @returns {boolean} `true` on match.
 */
function equalsValue(value, condition, found = true) {
    condition = normValue(condition);
    if (condition === null) return !found || value === null || value === undefined;
    if (Array.isArray(value)) {
        if (Array.isArray(condition)) return deepEqual(value, condition);
        return value.some((element) => equalsValue(normValue(element), condition, true));
    }
    if (!found || value === undefined) return condition === undefined;
    if (condition && typeof condition === 'object') return deepEqual(value, condition);
    return value === condition;
}

/**
 * Tests a regex against a field value or any of its array elements.
 *
 * @param {RegExp} regex - Regular expression.
 * @param {*} value - Field value.
 * @returns {boolean} `true` on match.
 */
function testRegex(regex, value) {
    if (typeof value === 'string') return regex.test(value);
    if (Array.isArray(value)) return value.some((element) => typeof element === 'string' && regex.test(element));
    return false;
}

/**
 * Matches a single field operator (`$gt`, `$in`, `$regex`, ...) against a field.
 *
 * @param {string} operator - Operator name.
 * @param {{found: boolean, value: *}} field - Resolved field.
 * @param {*} argument - Operator argument.
 * @param {object} condition - Full condition object (for `$options`).
 * @returns {boolean} `true` on match.
 */
function matchOperator(operator, field, argument, condition) {
    const argumentNorm = normValue(argument);
    const each = (fn) => {
        if (!field.found) return false;
        if (Array.isArray(field.value)) return fn(field.value) || field.value.some((element) => fn(normValue(element)));
        return fn(field.value);
    };
    switch (operator) {
        case '$eq': return equalsValue(field.value, argument, field.found);
        case '$ne': return !equalsValue(field.value, argument, field.found);
        case '$gt': return each((value) => value !== null && value !== undefined && value > argumentNorm);
        case '$gte': return each((value) => value !== null && value !== undefined && value >= argumentNorm);
        case '$lt': return each((value) => value !== null && value !== undefined && value < argumentNorm);
        case '$lte': return each((value) => value !== null && value !== undefined && value <= argumentNorm);
        case '$in':
            if (!Array.isArray(argument)) throw new Error('$in requires an array');
            return argument.some((candidate) => candidate instanceof RegExp
                ? testRegex(candidate, field.value)
                : equalsValue(field.value, candidate, field.found));
        case '$nin':
            if (!Array.isArray(argument)) throw new Error('$nin requires an array');
            return !argument.some((candidate) => candidate instanceof RegExp
                ? testRegex(candidate, field.value)
                : equalsValue(field.value, candidate, field.found));
        case '$exists': return field.found === !!argument;
        case '$regex': {
            const regex = argument instanceof RegExp ? argument : new RegExp(argument, condition.$options || '');
            return field.found && testRegex(regex, field.value);
        }
        case '$options': return true;
        case '$not': {
            if (!argument || typeof argument !== 'object') throw new Error('$not requires an object');
            if (argument instanceof RegExp) return !testRegex(argument, field.value);
            return !Object.keys(argument).every((op) => matchOperator(op, field, argument[op], argument));
        }
        case '$size': return Array.isArray(field.value) && field.value.length === argument;
        default: throw new Error(`Unknown query operator: ${operator}`);
    }
}

/**
 * Matches a field condition: either an operator object (`{ $gt: 5 }`),
 * a RegExp, or a plain equality value.
 *
 * @param {object} doc - Document.
 * @param {string} path - Dot-notation field path.
 * @param {*} condition - Condition.
 * @returns {boolean} `true` on match.
 */
function matchCondition(doc, path, condition) {
    const field = getField(doc, path);
    if (condition instanceof RegExp) return testRegex(condition, field.value);
    if (condition && typeof condition === 'object' && !Array.isArray(condition) && !(condition instanceof ObjectId)) {
        const keys = Object.keys(condition);
        if (keys.length > 0 && keys.every((key) => key[0] === '$')) {
            return keys.every((operator) => matchOperator(operator, field, condition[operator], condition));
        }
    }
    return equalsValue(field.value, condition, field.found);
}

/**
 * Matches a document against a MongoDB-style filter. Supports exact
 * matches, dot-notation, array containment, field operators
 * (`$eq $ne $gt $gte $lt $lte $in $nin $exists $regex $not $size`) and
 * top-level `$and $or $nor`.
 *
 * @param {object} doc - Document to test.
 * @param {object} filter - MongoDB-style filter.
 * @returns {boolean} `true` when the document matches.
 */
function matches(doc, filter) {
    for (const [key, condition] of Object.entries(filter || {})) {
        if (key === '$and') {
            if (!condition.every((sub) => matches(doc, sub))) return false;
        } else if (key === '$or') {
            if (!condition.some((sub) => matches(doc, sub))) return false;
        } else if (key === '$nor') {
            if (condition.some((sub) => matches(doc, sub))) return false;
        } else if (!matchCondition(doc, key, condition)) {
            return false;
        }
    }
    return true;
}

/**
 * Compares two values for sorting: missing/null first, then natural order.
 *
 * @param {*} a - First value.
 * @param {*} b - Second value.
 * @returns {number} Negative, zero or positive.
 */
function compareValues(a, b) {
    a = normValue(a);
    b = normValue(b);
    if (a === undefined || a === null) return (b === undefined || b === null) ? 0 : -1;
    if (b === undefined || b === null) return 1;
    if (a < b) return -1;
    if (a > b) return 1;
    return 0;
}

/**
 * Builds a comparator from a MongoDB sort spec (`{ field: 1|-1, ... }`).
 *
 * @param {object} spec - Sort specification.
 * @returns {Function} Comparator for `Array.prototype.sort`.
 */
function comparator(spec) {
    const entries = Object.entries(spec || {});
    return (a, b) => {
        for (const [path, direction] of entries) {
            const result = compareValues(getField(a, path).value, getField(b, path).value);
            if (result !== 0) return direction < 0 ? -result : result;
        }
        return 0;
    };
}

/**
 * Natural order approximation: insertion order via `(timestamp, _id)` ascending.
 *
 * @param {object} a - First document.
 * @param {object} b - Second document.
 * @returns {number} Negative, zero or positive.
 */
function naturalOrder(a, b) {
    const byTimestamp = compareValues(a.timestamp, b.timestamp);
    return byTimestamp !== 0 ? byTimestamp : compareValues(a._id, b._id);
}

/**
 * Evaluates an aggregation expression: `'$field'` path references,
 * literals, arrays, plain objects and `$literal`.
 *
 * @param {object} doc - Current document.
 * @param {*} expression - Expression to evaluate.
 * @returns {*} Evaluated value.
 */
function evalExpression(doc, expression) {
    if (typeof expression === 'string') {
        return expression[0] === '$' ? getField(doc, expression.slice(1)).value : expression;
    }
    if (Array.isArray(expression)) return expression.map((item) => evalExpression(doc, item));
    if (expression && typeof expression === 'object') {
        const keys = Object.keys(expression);
        if (keys.length === 1 && keys[0] === '$literal') return expression.$literal;
        return Object.fromEntries(keys.map((key) => [key, evalExpression(doc, expression[key])]));
    }
    return expression;
}

/**
 * Applies a MongoDB projection to a document. Inclusion mode (any truthy
 * non-`_id` field) builds a new document from the listed paths; exclusion
 * mode removes the listed paths. Non-boolean values are treated as
 * aggregation expressions (`'$field'`, `$literal`, nested objects).
 *
 * @param {object} doc - Source document.
 * @param {object} projection - Projection spec.
 * @returns {object} Projected document.
 */
function projectDoc(doc, projection) {
    const entries = Object.entries(projection || {});
    if (!entries.length) return doc;
    const inclusion = entries.some(([path, flag]) => path !== '_id' && !!flag);
    if (!inclusion) {
        const output = deepClone(doc);
        for (const [path, flag] of entries) if (!flag) unsetPath(output, path);
        return output;
    }
    const output = {};
    for (const [path, flag] of entries) {
        if (path === '_id') continue;
        if (flag === 1 || flag === true) {
            const field = getField(doc, path);
            if (field.found) setPath(output, path, deepClone(field.value));
        } else if (flag) {
            setPath(output, path, evalExpression(doc, flag));
        }
    }
    if (projection._id !== 0 && projection._id !== false) {
        const id = getField(doc, '_id');
        if (id.found) output._id = id.value;
    }
    return output;
}

/**
 * Applies MongoDB update operators to a document in place. Supported:
 * `$set $unset $inc $mul $min $max $rename $currentDate $push $addToSet
 * $pull $pop`. Dot-notation paths are supported everywhere.
 *
 * @param {object} doc - Document to modify.
 * @param {object} update - Update operators object.
 */
function applyUpdate(doc, update) {
    for (const [operator, fields] of Object.entries(update)) {
        switch (operator) {
            case '$set':
                for (const [path, value] of Object.entries(fields)) setPath(doc, path, deepClone(normValue(value)));
                break;
            case '$unset':
                for (const path of Object.keys(fields)) unsetPath(doc, path);
                break;
            case '$inc':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    const base = field.found ? field.value : 0;
                    if (typeof base !== 'number') throw new Error(`Cannot apply $inc to a value of non-numeric type. Field '${path}' holds: ${typeof base}`);
                    setPath(doc, path, base + value);
                }
                break;
            case '$mul':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    const base = field.found ? field.value : 0;
                    if (typeof base !== 'number') throw new Error(`Cannot apply $mul to a value of non-numeric type. Field '${path}' holds: ${typeof base}`);
                    setPath(doc, path, base * value);
                }
                break;
            case '$min':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    if (!field.found || compareValues(value, field.value) < 0) setPath(doc, path, deepClone(normValue(value)));
                }
                break;
            case '$max':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    if (!field.found || compareValues(value, field.value) > 0) setPath(doc, path, deepClone(normValue(value)));
                }
                break;
            case '$rename':
                for (const [path, newPath] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    if (field.found) {
                        unsetPath(doc, path);
                        setPath(doc, newPath, field.value);
                    }
                }
                break;
            case '$currentDate':
                for (const path of Object.keys(fields)) setPath(doc, path, Date.now());
                break;
            case '$push':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    const array = Array.isArray(field.value) ? field.value : [];
                    const values = value && typeof value === 'object' && Array.isArray(value.$each) ? value.$each : [value];
                    setPath(doc, path, array.concat(values.map((item) => deepClone(normValue(item)))));
                }
                break;
            case '$addToSet':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    const array = Array.isArray(field.value) ? field.value.slice() : [];
                    const values = value && typeof value === 'object' && Array.isArray(value.$each) ? value.$each : [value];
                    for (const item of values) {
                        const candidate = deepClone(normValue(item));
                        if (!array.some((element) => deepEqual(element, candidate))) array.push(candidate);
                    }
                    setPath(doc, path, array);
                }
                break;
            case '$pull':
                for (const [path, condition] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    if (Array.isArray(field.value)) {
                        setPath(doc, path, field.value.filter((item) => !matchCondition({ item }, 'item', condition)));
                    }
                }
                break;
            case '$pop':
                for (const [path, value] of Object.entries(fields)) {
                    const field = getField(doc, path);
                    if (Array.isArray(field.value) && field.value.length) {
                        const array = field.value.slice();
                        if (value === -1) array.shift(); else array.pop();
                        setPath(doc, path, array);
                    }
                }
                break;
            default:
                throw new Error(`Unknown update operator: ${operator}`);
        }
    }
}

/**
 * Checks whether an update document consists of atomic operators.
 *
 * @param {object} update - Update document.
 * @returns {boolean} `true` when every top-level key starts with `$`.
 */
function isOperatorUpdate(update) {
    const keys = Object.keys(update || {});
    return keys.length > 0 && keys.every((key) => key[0] === '$');
}

/**
 * Builds the base document for an upsert from the equality conditions of a filter.
 *
 * @param {object} filter - Filter used in the update.
 * @returns {object} Base document (without `_id`).
 */
function upsertBase(filter) {
    const doc = {};
    for (const [key, value] of Object.entries(filter || {})) {
        if (key[0] === '$') continue;
        if (value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof ObjectId) && !(value instanceof RegExp)) {
            const keys = Object.keys(value);
            if (keys.some((sub) => sub[0] === '$')) {
                if (value.$eq !== undefined) setPath(doc, key, deepClone(normValue(value.$eq)));
                continue;
            }
        }
        setPath(doc, key, deepClone(normValue(value)));
    }
    return doc;
}

/**
 * Converts an AppDB error value into an Error. Constraint violations get
 * `code = 11000` (duplicate key), mirroring the MongoDB driver.
 *
 * @param {*} error - Error value coming from the AppDB callback API.
 * @returns {Error} Error instance.
 */
function toMongoError(error) {
    if (error instanceof Error) return error;
    const message = typeof error === 'string' ? error : String(error && error.message || error);
    if (/already exists|constraint/i.test(message)) {
        const duplicate = new Error(`E11000 duplicate key error collection: ${message}`);
        duplicate.code = 11000;
        return duplicate;
    }
    return new Error(message);
}

/**
 * Checks whether an AppDB error means "store does not exist" (which the
 * MongoDB layer treats as an empty collection).
 *
 * @param {*} error - Error value coming from the AppDB callback API.
 * @returns {boolean} `true` for missing-store errors.
 */
function isMissingStore(error) {
    return /not exist/.test(String(error && error.message || error));
}

/**
 * Lists the object store names of a database without triggering upgrades.
 *
 * @param {string} dbName - Database name.
 * @returns {Promise<string[]>} Store names.
 */
function listStoreNames(dbName) {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
            const names = [...request.result.objectStoreNames];
            request.result.close();
            resolve(names);
        };
    });
}

/**
 * Cursor over query results, mirroring the driver `FindCursor`. Query
 * execution is lazy: it happens on the first terminal call (`toArray`,
 * `next`, `forEach`, iteration). `sort`, `limit`, `skip` and `project`
 * must be called before execution starts.
 *
 * @constructor
 * @param {Function} executor - Async function producing the raw matching documents.
 * @param {object} [options={}] - Initial `sort`, `limit`, `skip`, `projection`.
 */
function FindCursor(executor, options = {}) {
    this._executor = executor;
    this._sort = options.sort || null;
    this._limit = options.limit || 0;
    this._skip = options.skip || 0;
    this._projection = options.projection || null;
    this._docs = null;
    this._index = 0;
    this._closed = false;
}

FindCursor.prototype._assertMutable = function () {
    if (this._docs) throw new Error('Cursor is already initialized');
    if (this._closed) throw new Error('Cursor is closed');
};

/**
 * Sets the sort order (`{ field: 1|-1, ... }`).
 *
 * @param {object} spec - Sort specification.
 * @returns {FindCursor} This cursor.
 */
FindCursor.prototype.sort = function (spec) {
    this._assertMutable();
    this._sort = spec;
    return this;
};

/**
 * Limits the number of returned documents.
 *
 * @param {number} value - Maximum count.
 * @returns {FindCursor} This cursor.
 */
FindCursor.prototype.limit = function (value) {
    this._assertMutable();
    this._limit = value;
    return this;
};

/**
 * Skips the first N documents.
 *
 * @param {number} value - Count to skip.
 * @returns {FindCursor} This cursor.
 */
FindCursor.prototype.skip = function (value) {
    this._assertMutable();
    this._skip = value;
    return this;
};

/**
 * Sets the projection (`{ field: 1 }` inclusion or `{ field: 0 }` exclusion).
 *
 * @param {object} spec - Projection spec.
 * @returns {FindCursor} This cursor.
 */
FindCursor.prototype.project = function (spec) {
    this._assertMutable();
    this._projection = spec;
    return this;
};

/**
 * Maps results through a function and returns a new cursor.
 *
 * @param {Function} fn - Mapping function.
 * @returns {FindCursor} New cursor over mapped results.
 */
FindCursor.prototype.map = function (fn) {
    return new FindCursor(async () => (await this.toArray()).map(fn));
};

FindCursor.prototype._exec = async function () {
    if (!this._docs) {
        let docs = await this._executor();
        if (this._sort) docs = docs.slice().sort(comparator(this._sort));
        if (this._skip) docs = docs.slice(this._skip);
        if (this._limit) docs = docs.slice(0, this._limit);
        if (this._projection) docs = docs.map((doc) => projectDoc(doc, this._projection));
        this._docs = docs;
    }
    return this._docs;
};

/** @returns {Promise<object[]>} All matching documents (consumes the cursor). */
FindCursor.prototype.toArray = async function () {
    const docs = await this._exec();
    this._index = docs.length;
    return docs.slice();
};

/** @returns {Promise<object|null>} Next document, or `null` when exhausted. */
FindCursor.prototype.next = async function () {
    if (this._closed) return null;
    const docs = await this._exec();
    return this._index < docs.length ? docs[this._index++] : null;
};

/** @returns {Promise<boolean>} `true` when more documents are available. */
FindCursor.prototype.hasNext = async function () {
    if (this._closed) return false;
    const docs = await this._exec();
    return this._index < docs.length;
};

/**
 * Iterates over all documents, calling `fn` on each.
 *
 * @param {Function} fn - Callback receiving each document.
 * @returns {Promise<void>}
 */
FindCursor.prototype.forEach = async function (fn) {
    let doc;
    while ((doc = await this.next()) !== null) await fn(doc);
};

/** @returns {Promise<number>} Number of documents in the cursor. */
FindCursor.prototype.count = async function () {
    return (await this._exec()).length;
};

/** @returns {Promise<void>} Closes the cursor. */
FindCursor.prototype.close = async function () {
    this._closed = true;
};

/** Async iteration support: `for await (const doc of cursor)`. */
FindCursor.prototype[Symbol.asyncIterator] = async function* () {
    while (await this.hasNext()) yield await this.next();
};

/**
 * Cursor over aggregation pipeline results. Same surface as {@link FindCursor}.
 *
 * @constructor
 * @augments {FindCursor}
 * @param {Function} executor - Async function producing the pipeline result documents.
 * @param {object} [options={}] - Initial `sort`, `limit`, `skip`, `projection`.
 */
function AggregationCursor(executor, options) {
    FindCursor.call(this, executor, options);
}

AggregationCursor.prototype = Object.create(FindCursor.prototype);
Object.defineProperty(AggregationCursor.prototype, 'constructor', {
    value: AggregationCursor,
    writable: true,
    configurable: true
});

/**
 * Executes an aggregation pipeline against the raw documents of a collection.
 * Supported stages: `$match $sort $limit $skip $project $count $unwind
 * $addFields/$set $unset $group $lookup`.
 *
 * @param {Db} db - Database handle (for `$lookup`).
 * @param {string} collectionName - Source collection.
 * @param {object[]} pipeline - Aggregation stages.
 * @param {Function} readAll - `async (collectionName) => documents`.
 * @returns {Promise<object[]>} Pipeline result.
 */
async function runPipeline(db, collectionName, pipeline, readAll) {
    let docs = await readAll(collectionName);
    for (const stage of pipeline) {
        const [operator, spec] = Object.entries(stage)[0];
        switch (operator) {
            case '$match':
                docs = docs.filter((doc) => matches(doc, spec));
                break;
            case '$sort':
                docs = docs.slice().sort(comparator(spec));
                break;
            case '$limit':
                docs = docs.slice(0, spec);
                break;
            case '$skip':
                docs = docs.slice(spec);
                break;
            case '$project':
                docs = docs.map((doc) => projectDoc(doc, spec));
                break;
            case '$count':
                docs = [{ [spec]: docs.length }];
                break;
            case '$unwind': {
                const path = (typeof spec === 'string' ? spec : spec.path).replace(/^\$/, '');
                const preserve = typeof spec === 'object' && !!spec.preserveNullAndEmptyArrays;
                const unwound = [];
                for (const doc of docs) {
                    const field = getField(doc, path);
                    if (Array.isArray(field.value) && field.value.length) {
                        for (const element of field.value) {
                            const copy = deepClone(doc);
                            setPath(copy, path, element);
                            unwound.push(copy);
                        }
                    } else if (preserve || (field.found && !Array.isArray(field.value))) {
                        unwound.push(doc);
                    }
                }
                docs = unwound;
                break;
            }
            case '$addFields':
            case '$set':
                docs = docs.map((doc) => {
                    const copy = deepClone(doc);
                    for (const [path, expression] of Object.entries(spec)) setPath(copy, path, evalExpression(doc, expression));
                    return copy;
                });
                break;
            case '$unset': {
                const paths = Array.isArray(spec) ? spec : [spec];
                docs = docs.map((doc) => {
                    const copy = deepClone(doc);
                    for (const path of paths) unsetPath(copy, path);
                    return copy;
                });
                break;
            }
            case '$group':
                docs = groupStage(docs, spec);
                break;
            case '$lookup': {
                const foreign = await readAll(spec.from);
                docs = docs.map((doc) => {
                    const localValue = getField(doc, spec.localField).value;
                    const matchesLookup = foreign.filter((foreignDoc) => equalsValue(getField(foreignDoc, spec.foreignField).value, localValue));
                    const copy = deepClone(doc);
                    copy[spec.as] = matchesLookup;
                    return copy;
                });
                break;
            }
            default:
                throw new Error(`Unsupported aggregation stage: ${operator}`);
        }
    }
    return docs;
}

/**
 * Implements the `$group` stage with accumulators `$sum $avg $min $max
 * $first $last $push`.
 *
 * @param {object[]} docs - Input documents.
 * @param {object} spec - Group specification.
 * @returns {object[]} Grouped documents.
 */
function groupStage(docs, spec) {
    const groups = new Map();
    for (const doc of docs) {
        const key = spec._id === undefined ? null : evalExpression(doc, spec._id);
        const hash = JSON.stringify(key === undefined ? null : key);
        if (!groups.has(hash)) groups.set(hash, { key: key === undefined ? null : key, docs: [] });
        groups.get(hash).docs.push(doc);
    }
    const results = [];
    for (const { key, docs: groupDocs } of groups.values()) {
        const output = { _id: key };
        for (const [field, accumulator] of Object.entries(spec)) {
            if (field === '_id') continue;
            const [operator, argument] = Object.entries(accumulator)[0];
            switch (operator) {
                case '$sum':
                    output[field] = groupDocs.reduce((sum, doc) => sum + (argument === 1 ? 1 : Number(evalExpression(doc, argument)) || 0), 0);
                    break;
                case '$avg': {
                    const values = groupDocs.map((doc) => Number(evalExpression(doc, argument))).filter((value) => !Number.isNaN(value));
                    output[field] = values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
                    break;
                }
                case '$min':
                    output[field] = groupDocs.reduce((min, doc) => {
                        const value = evalExpression(doc, argument);
                        return min === undefined || compareValues(value, min) < 0 ? value : min;
                    }, undefined) ?? null;
                    break;
                case '$max':
                    output[field] = groupDocs.reduce((max, doc) => {
                        const value = evalExpression(doc, argument);
                        return max === undefined || compareValues(value, max) > 0 ? value : max;
                    }, undefined) ?? null;
                    break;
                case '$first':
                    output[field] = groupDocs.length ? evalExpression(groupDocs[0], argument) : null;
                    break;
                case '$last':
                    output[field] = groupDocs.length ? evalExpression(groupDocs[groupDocs.length - 1], argument) : null;
                    break;
                case '$push':
                    output[field] = groupDocs.map((doc) => evalExpression(doc, argument));
                    break;
                default:
                    throw new Error(`Unsupported group accumulator: ${operator}`);
            }
        }
        results.push(output);
    }
    return results;
}

/**
 * A MongoDB-style collection. Instances are created via `db.collection(name)`;
 * the underlying IndexedDB store is created automatically on the first write.
 *
 * @constructor
 * @param {Db} db - Parent database.
 * @param {string} name - Collection name.
 */
function Collection(db, name) {
    this._db = db;
    this.collectionName = name;
}

/** @returns {string} Name of the parent database. */
Object.defineProperty(Collection.prototype, 'dbName', {
    get: function () {
        return this._db.databaseName;
    },
    configurable: true
});

Collection.prototype._appdb = function () {
    return this._db._client._ensureClient();
};

/**
 * Reads every document of the collection in natural (insertion) order.
 * A missing store is treated as an empty collection.
 *
 * @returns {Promise<object[]>} All documents.
 */
Collection.prototype._readAll = async function () {
    const { error, result } = await this._appdb().getItems(this.dbName, this.collectionName, {});
    if (error) {
        if (isMissingStore(error)) return [];
        throw toMongoError(error);
    }
    return (result || []).sort(naturalOrder);
};

Collection.prototype._matched = async function (filter) {
    return (await this._readAll()).filter((doc) => matches(doc, filter));
};

/**
 * Inserts a single document.
 *
 * @param {object} doc - Document to insert (`_id` is generated as an ObjectId when omitted).
 * @param {object} [options={}] - Reserved for driver compatibility (write concern etc.).
 * @returns {Promise<{acknowledged: boolean, insertedId: *}>} Insert result.
 */
Collection.prototype.insertOne = async function (doc, options = {}) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('doc parameter must be an object');
    const object = deepClone(doc);
    const insertedId = doc._id !== undefined ? doc._id : new ObjectId();
    object._id = String(normValue(insertedId));
    const { error } = await this._appdb().setItem(this.dbName, this.collectionName, object, undefined, { bufferlock: false, updatelock: true, origin: false });
    if (error) throw toMongoError(error);
    return { acknowledged: true, insertedId };
};

/**
 * Inserts multiple documents in one transaction.
 *
 * @param {object[]} docs - Documents to insert.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<{acknowledged: boolean, insertedCount: number, insertedIds: Object<number, *>}>} Insert result.
 */
Collection.prototype.insertMany = async function (docs, options = {}) {
    if (!Array.isArray(docs) || docs.length === 0) throw new Error('docs parameter must be a non-empty array');
    const insertedIds = {};
    const objects = docs.map((doc, index) => {
        const object = deepClone(doc);
        insertedIds[index] = doc._id !== undefined ? doc._id : new ObjectId();
        object._id = String(normValue(insertedIds[index]));
        return object;
    });
    const { error } = await this._appdb().setItems(this.dbName, this.collectionName, objects, undefined, { bufferlock: false, updatelock: true });
    if (error) throw toMongoError(error);
    return { acknowledged: true, insertedCount: docs.length, insertedIds };
};

/**
 * Finds documents matching a filter.
 *
 * @param {object} [filter={}] - MongoDB-style filter.
 * @param {object} [options={}] - Options: `sort`, `limit`, `skip`, `projection`.
 * @returns {FindCursor} Cursor over the results.
 */
Collection.prototype.find = function (filter = {}, options = {}) {
    return new FindCursor(() => this._matched(filter), options);
};

/**
 * Finds the first document matching a filter.
 *
 * @param {object} [filter={}] - MongoDB-style filter.
 * @param {object} [options={}] - Options: `sort`, `skip`, `projection`.
 * @returns {Promise<object|null>} Document or `null`.
 */
Collection.prototype.findOne = async function (filter = {}, options = {}) {
    const docs = await this.find(filter, options).limit(1).toArray();
    return docs[0] || null;
};

/**
 * Shared implementation of `updateOne`/`updateMany`.
 *
 * @param {object} filter - Filter.
 * @param {object} update - Update operators.
 * @param {object} options - Options (`upsert`).
 * @param {boolean} multi - Update all matches (`updateMany`) or only the first (`updateOne`).
 * @returns {Promise<{acknowledged: boolean, matchedCount: number, modifiedCount: number, upsertedId: *, upsertedCount: number}>}
 */
Collection.prototype._update = async function (filter, update, options, multi) {
    if (!isOperatorUpdate(update)) throw new Error('Update document requires atomic operators');
    const docs = await this._matched(filter);
    const targets = multi ? docs : docs.slice(0, 1);
    let modifiedCount = 0;
    for (const doc of targets) {
        const updated = deepClone(doc);
        applyUpdate(updated, update);
        if (!deepEqual(updated, doc)) modifiedCount++;
        const { error } = await this._appdb().setItem(this.dbName, this.collectionName, updated, undefined, { bufferlock: false, updatelock: false, origin: false });
        if (error) throw toMongoError(error);
    }
    let upsertedId = null;
    let upsertedCount = 0;
    if (docs.length === 0 && options.upsert) {
        const doc = upsertBase(filter);
        applyUpdate(doc, update);
        upsertedId = (await this.insertOne(doc)).insertedId;
        upsertedCount = 1;
    }
    return {
        acknowledged: true,
        matchedCount: multi ? docs.length : Math.min(docs.length, 1),
        modifiedCount,
        upsertedId,
        upsertedCount
    };
};

/**
 * Updates the first document matching a filter.
 *
 * @param {object} filter - Filter.
 * @param {object} update - Update operators (`$set`, `$inc`, ...).
 * @param {object} [options={}] - Options (`upsert`).
 * @returns {Promise<object>} Update result (`matchedCount`, `modifiedCount`, `upsertedId`, ...).
 */
Collection.prototype.updateOne = function (filter, update, options = {}) {
    return this._update(filter, update, options, false);
};

/**
 * Updates all documents matching a filter.
 *
 * @param {object} filter - Filter.
 * @param {object} update - Update operators (`$set`, `$inc`, ...).
 * @param {object} [options={}] - Options (`upsert`).
 * @returns {Promise<object>} Update result.
 */
Collection.prototype.updateMany = function (filter, update, options = {}) {
    return this._update(filter, update, options, true);
};

/**
 * Replaces the first document matching a filter (the replacement must
 * not contain atomic operators; `_id` is preserved).
 *
 * @param {object} filter - Filter.
 * @param {object} replacement - Replacement document.
 * @param {object} [options={}] - Options (`upsert`).
 * @returns {Promise<object>} Update result.
 */
Collection.prototype.replaceOne = async function (filter, replacement, options = {}) {
    if (isOperatorUpdate(replacement)) throw new Error('Replacement document must not contain atomic operators');
    const docs = await this._matched(filter);
    if (docs.length === 0) {
        if (!options.upsert) return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: null, upsertedCount: 0 };
        const doc = Object.assign(upsertBase(filter), deepClone(replacement));
        if (filter._id !== undefined && !Array.isArray(filter._id) && !(filter._id instanceof ObjectId) && (!filter._id || typeof filter._id !== 'object')) {
            doc._id = normValue(filter._id);
        }
        const upsertedId = (await this.insertOne(doc)).insertedId;
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId, upsertedCount: 1 };
    }
    const doc = docs[0];
    const object = deepClone(replacement);
    object._id = doc._id;
    object.timestamp = doc.timestamp;
    const { error } = await this._appdb().setItem(this.dbName, this.collectionName, object, undefined, { bufferlock: false, updatelock: false, origin: false });
    if (error) throw toMongoError(error);
    return { acknowledged: true, matchedCount: 1, modifiedCount: deepEqual(object, doc) ? 0 : 1, upsertedId: null, upsertedCount: 0 };
};

/**
 * Shared implementation of `deleteOne`/`deleteMany`.
 *
 * @param {object} filter - Filter.
 * @param {boolean} multi - Delete all matches or only the first.
 * @returns {Promise<{acknowledged: boolean, deletedCount: number}>}
 */
Collection.prototype._delete = async function (filter, multi) {
    let docs;
    try {
        docs = await this._matched(filter);
    } catch (error) {
        if (isMissingStore(error)) docs = [];
        else throw error;
    }
    const targets = multi ? docs : docs.slice(0, 1);
    let deletedCount = 0;
    for (const doc of targets) {
        const { error } = await this._appdb().deleteItem(this.dbName, this.collectionName, doc._id);
        if (error) throw toMongoError(error);
        deletedCount++;
    }
    return { acknowledged: true, deletedCount };
};

/**
 * Deletes the first document matching a filter.
 *
 * @param {object} filter - Filter.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<{acknowledged: boolean, deletedCount: number}>}
 */
Collection.prototype.deleteOne = function (filter, options = {}) {
    return this._delete(filter, false);
};

/**
 * Deletes all documents matching a filter.
 *
 * @param {object} filter - Filter.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<{acknowledged: boolean, deletedCount: number}>}
 */
Collection.prototype.deleteMany = function (filter, options = {}) {
    return this._delete(filter, true);
};

/**
 * Finds the first matching document, updates it and returns it.
 *
 * @param {object} filter - Filter.
 * @param {object} update - Update operators.
 * @param {object} [options={}] - Options: `returnDocument` (`'before'` default, `'after'`), `upsert`, `projection`.
 * @returns {Promise<object|null>} The document, or `null`.
 */
Collection.prototype.findOneAndUpdate = async function (filter, update, options = {}) {
    if (!isOperatorUpdate(update)) throw new Error('Update document requires atomic operators');
    const docs = await this._matched(filter);
    if (docs.length === 0) {
        if (!options.upsert) return null;
        const doc = upsertBase(filter);
        applyUpdate(doc, update);
        const { insertedId } = await this.insertOne(doc);
        if (options.returnDocument !== 'after') return null;
        const inserted = await this.findOne({ _id: String(normValue(insertedId)) });
        return options.projection ? projectDoc(inserted, options.projection) : inserted;
    }
    const before = docs[0];
    const updated = deepClone(before);
    applyUpdate(updated, update);
    const { error } = await this._appdb().setItem(this.dbName, this.collectionName, updated, undefined, { bufferlock: false, updatelock: false, origin: false });
    if (error) throw toMongoError(error);
    const result = options.returnDocument === 'after' ? updated : before;
    return options.projection ? projectDoc(result, options.projection) : result;
};

/**
 * Finds the first matching document, replaces it and returns it.
 *
 * @param {object} filter - Filter.
 * @param {object} replacement - Replacement document (no atomic operators).
 * @param {object} [options={}] - Options: `returnDocument`, `upsert`, `projection`.
 * @returns {Promise<object|null>} The document, or `null`.
 */
Collection.prototype.findOneAndReplace = async function (filter, replacement, options = {}) {
    if (isOperatorUpdate(replacement)) throw new Error('Replacement document must not contain atomic operators');
    const docs = await this._matched(filter);
    if (docs.length === 0) {
        if (!options.upsert) return null;
        const { insertedId } = await this.insertOne(Object.assign(upsertBase(filter), deepClone(replacement)));
        if (options.returnDocument !== 'after') return null;
        return this.findOne({ _id: String(normValue(insertedId)) }, { projection: options.projection });
    }
    const before = docs[0];
    const object = deepClone(replacement);
    object._id = before._id;
    object.timestamp = before.timestamp;
    const { error } = await this._appdb().setItem(this.dbName, this.collectionName, object, undefined, { bufferlock: false, updatelock: false, origin: false });
    if (error) throw toMongoError(error);
    const result = options.returnDocument === 'after' ? object : before;
    return options.projection ? projectDoc(result, options.projection) : result;
};

/**
 * Finds the first matching document, deletes it and returns it.
 *
 * @param {object} filter - Filter.
 * @param {object} [options={}] - Options: `projection`.
 * @returns {Promise<object|null>} The deleted document, or `null`.
 */
Collection.prototype.findOneAndDelete = async function (filter, options = {}) {
    const docs = await this._matched(filter);
    if (docs.length === 0) return null;
    const before = docs[0];
    const { error } = await this._appdb().deleteItem(this.dbName, this.collectionName, before._id);
    if (error) throw toMongoError(error);
    return options.projection ? projectDoc(before, options.projection) : before;
};

/**
 * Counts documents matching a filter.
 *
 * @param {object} [filter={}] - Filter.
 * @param {object} [options={}] - Options: `skip`, `limit`.
 * @returns {Promise<number>} Document count.
 */
Collection.prototype.countDocuments = async function (filter = {}, options = {}) {
    let docs = await this._matched(filter);
    if (options.skip) docs = docs.slice(options.skip);
    if (options.limit) docs = docs.slice(0, options.limit);
    return docs.length;
};

/**
 * Returns the total number of documents in the collection.
 *
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<number>} Document count.
 */
Collection.prototype.estimatedDocumentCount = async function (options = {}) {
    return (await this._readAll()).length;
};

/**
 * Returns the distinct values of a field (array fields contribute each element).
 *
 * @param {string} field - Field name (dot-notation supported).
 * @param {object} [filter={}] - Filter applied before collecting values.
 * @returns {Promise<Array>} Distinct values.
 */
Collection.prototype.distinct = async function (field, filter = {}) {
    const docs = await this._matched(filter);
    const seen = new Map();
    for (const doc of docs) {
        const { found, value } = getField(doc, field);
        if (!found) continue;
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) seen.set(JSON.stringify(item), item);
    }
    return [...seen.values()];
};

/**
 * Runs an aggregation pipeline. Supported stages: `$match $sort $limit
 * $skip $project $count $unwind $addFields/$set $unset $group $lookup`.
 *
 * @param {object[]} [pipeline=[]] - Aggregation stages.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {AggregationCursor} Cursor over the pipeline results.
 */
Collection.prototype.aggregate = function (pipeline = [], options = {}) {
    if (!Array.isArray(pipeline)) throw new Error('pipeline parameter must be an array');
    const readAll = (name) => this._db.collection(name)._readAll();
    return new AggregationCursor(() => runPipeline(this._db, this.collectionName, pipeline, readAll));
};

/**
 * Removes all documents from the collection.
 *
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<boolean>} `true` on success.
 */
Collection.prototype.drop = async function (options = {}) {
    await this._delete({}, true);
    return true;
};

/**
 * A MongoDB-style database handle. Created via `client.db(name)`.
 *
 * @constructor
 * @param {AppDBClient} client - Parent client.
 * @param {string} name - Database name.
 */
function Db(client, name) {
    this._client = client;
    this.databaseName = name;
    this._collections = {};
}

/**
 * Returns a collection handle (cached per name). The underlying
 * IndexedDB store is created lazily on the first write.
 *
 * @param {string} name - Collection name.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Collection} Collection handle.
 */
Db.prototype.collection = function (name, options = {}) {
    if (!this._collections[name]) this._collections[name] = new Collection(this, name);
    return this._collections[name];
};

/**
 * Creates a collection. In IndexedDB stores are created lazily on the
 * first write, so this simply returns the collection handle.
 *
 * @param {string} name - Collection name.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<Collection>} Collection handle.
 */
Db.prototype.createCollection = async function (name, options = {}) {
    return this.collection(name);
};

/**
 * Lists the collections of the database.
 *
 * @param {object} [filter={}] - Filter on collection info (`{ name: ... }`).
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {FindCursor} Cursor over `{ name, type: 'collection' }` documents.
 */
Db.prototype.listCollections = function (filter = {}, options = {}) {
    const dbName = this.databaseName;
    return new FindCursor(async () => {
        const names = await listStoreNames(dbName);
        return names.map((name) => ({ name, type: 'collection' })).filter((info) => matches(info, filter));
    }, options);
};

/**
 * Returns collection handles for every existing collection.
 *
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<Collection[]>} Collection handles.
 */
Db.prototype.collections = async function (options = {}) {
    const infos = await this.listCollections().toArray();
    return infos.map((info) => this.collection(info.name));
};

/**
 * Removes all documents of a collection.
 *
 * @param {string} name - Collection name.
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<boolean>} `true` on success.
 */
Db.prototype.dropCollection = async function (name, options = {}) {
    return this.collection(name).drop();
};

/**
 * Deletes the whole IndexedDB database.
 *
 * @param {object} [options={}] - Reserved for driver compatibility.
 * @returns {Promise<boolean>} `true` on success.
 */
Db.prototype.dropDatabase = async function (options = {}) {
    const dbName = this.databaseName;
    await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(dbName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve();
    });
    return true;
};

/**
 * Extracts the database name from a legacy connection URL path
 * (`appdb://host/mydb`, `mongodb://host/mydb`).
 *
 * @param {string} url - Connection URL.
 * @returns {string|null} Database name or `null`.
 */
function parseDbName(url) {
    const match = /^(?:mongodb(?:\+srv)?|appdb):\/\/[^/]*\/([^?]+)/.exec(String(url || ''));
    return match ? decodeURIComponent(match[1]) : null;
}

/**
 * MongoDB-driver-compatible client. Mirrors the Node.js `mongodb` driver:
 * construct with a database name, `await client.connect()`, then use
 * `client.db(name).collection(name)` for CRUD. For backward compatibility
 * a legacy connection URL (`mongodb://` or `appdb://` scheme) is also
 * accepted; its path segment is used as the database name.
 *
 * @example
 * import { AppDBClient } from 'appdb';
 * const client = new AppDBClient('mydb');
 * await client.connect();
 * const users = client.db().collection('users');
 * await users.insertOne({ name: 'Ann' });
 * console.log(await users.find({ name: 'Ann' }).toArray());
 * await client.close();
 *
 * @constructor
 * @param {string} [dbName='appdb'] - Database name (a legacy connection URL whose path holds the database name is also accepted).
 * @param {object} [options={}] - Options. AppDB-specific: `inWorker` (run operations in a Web Worker, browser only), `buffer` and `cachelock` (passed through to the AppDB client factory).
 */
function AppDBClient(dbName = 'appdb', options = {}) {
    this._options = options;
    this._defaultDbName = String(dbName).includes('://') ? parseDbName(dbName) : dbName;
    this._client = null;
    this._dbs = {};
    this._connected = false;
}

/**
 * Lazily creates the internal AppDB client (also allows operations
 * before an explicit `connect()`, like the real driver).
 *
 * @returns {object} AppDB client instance.
 */
AppDBClient.prototype._ensureClient = function () {
    if (!this._client) {
        this._client = appdb(!!this._options.inWorker, this._options.buffer || [], this._options.cachelock || []);
    }
    return this._client;
};

/**
 * Connects the client. IndexedDB connections are opened per operation,
 * so this mainly mirrors the driver's lifecycle.
 *
 * @returns {Promise<AppDBClient>} This client.
 */
AppDBClient.prototype.connect = async function () {
    this._ensureClient();
    this._connected = true;
    return this;
};

/**
 * Returns a database handle.
 *
 * @param {string} [name] - Database name; falls back to the name passed to the constructor.
 * @returns {Db} Database handle.
 */
AppDBClient.prototype.db = function (name) {
    const dbName = name || this._defaultDbName;
    if (!dbName) throw new Error('No database name provided: pass a name to db() or to the AppDBClient constructor');
    if (!this._dbs[dbName]) this._dbs[dbName] = new Db(this, dbName);
    return this._dbs[dbName];
};

/**
 * Closes the client and releases its internal state.
 *
 * @returns {Promise<void>}
 */
AppDBClient.prototype.close = async function () {
    this._connected = false;
    this._client = null;
    this._dbs = {};
};

// @ts-nocheck
const e="undefined"!=typeof process&&process.versions?.node;function index_min(t=false,n=[],r=[]){e&&(t=false),n=n.filter(e=>"buffer"!==e);let o=null;if(t){const e=new Blob([`\n        const thread = 'worker';\n        const worker = null;\n        const buffer = '${n}'.split(',');\n\n        ${function(){const e=["a","b","c","d","e","f","g","h","i","j","k","l","m","n","o","p","q","r","s","t","u","v","w","x","y","z"];return e[Math.floor(Math.random()*e.length)]+Math.random().toString(36).substring(2,15)+Math.random().toString(36).substring(2,15)}}\n        ${i}\n        ${u}\n        ${l}\n        ${c}\n        ${f}\n        ${a}\n        ${d}\n        ${g}\n        ${I}\n        ${j}\n        ${S}\n        ${O}\n        ${w}\n        ${v}\n\n        const collector = getCollector();\n\n        const methods = {\n            setItem: setItem,\n            setItems: setItems,\n            getItem: getItem,\n            getItems: getItems,\n            deleteItem: deleteItem,\n            clearStore: clearStore\n        }\n\n        self.onmessage = function(e) {\n            const method = e.data[0].split(':')[0];\n            methods[method](e.data[1], e.data[2], e.data[3], (error, result) => {\n                if (!Array.isArray(result) || !result.length) {\n                    self.postMessage([e.data[0], error, result]);\n                } else {\n                    const length = result.length;\n                    while (result.length > 0) {\n                        const part = result.splice(0, 1000);\n                        self.postMessage([e.data[0], error, part, length]);\n                    }\n                }\n                return result = null, delete e.data;\n            }, e.data[4]);\n        };`],{type:"application/json"});o=new Worker(URL.createObjectURL(e)),o.onmessage=function(e){return this.dispatchEvent(new CustomEvent(e.data[0],{bubbles:false,detail:{error:e.data[1],result:e.data[2],length:e.data[3]}})),delete e.data};}async function s(e,t,n){const r=`${e}:${Math.random().toString(36).substring(2)}`;(t=Array.from(t).filter(e=>"function"!=typeof e)).unshift(r),o.postMessage(t);let s=[];const i=e=>e.detail.length?(s=s.concat(e.detail.result),s.length===e.detail.length||e.detail.error?(n(e.detail.error,s),o.removeEventListener(r,i),s=[]):void 0):(n(e.detail.error,e.detail.result),o.removeEventListener(r,i));return o.addEventListener(r,i),null}function i(){const e=Math.floor(new Date/1e3).toString(16)+Math.random().toString(16).substring(2,12)+Math.random().toString(16).substring(2,8);return /^[0-9A-F]{24}$/i.test(String(e))?e:i()}function u(e,t){return [e.filter(e=>!t.includes(e)),t.filter(t=>!e.includes(t))]}function l(e={},t=false){return Object.fromEntries(Object.entries(e).map((e,n,r)=>{if(null!==e[1]&&void 0!==e[1])if(t)"false"===e[1]?e[1]=false:"true"===e[1]&&(e[1]=true);else if("boolean"==typeof e[1])e[1]=String(e[1]);else if(e[1].$bound)e[1]=IDBKeyRange.bound(...e[1].$bound);else if(void 0!==e[1].$gt||void 0!==e[1].$gte||void 0!==e[1].$lt||void 0!==e[1].$lte){const t=void 0!==e[1].$gt?e[1].$gt:e[1].$gte,n=void 0!==e[1].$lt?e[1].$lt:e[1].$lte,r=void 0!==e[1].$gt,o=void 0!==e[1].$lt;e[1]=void 0!==t&&void 0!==n?IDBKeyRange.bound(t,n,r,o):void 0!==t?IDBKeyRange.lowerBound(t,r):IDBKeyRange.upperBound(n,o);}return e}))}function c(e){for(let t in e)return  false;return  true}function f(e){for(let t in e)if("$"===t[0])return  true;return  false}function a(e){const t=["$bound","$gt","$lt","$gte","$lte"];for(let n in e)for(let r in e[n])if("$"===r[0]&&!t.includes(r))return  true;return  false}function d(e,t,n,r){!function o(s){const i=s?indexedDB.open(e,s):indexedDB.open(e);i.onerror=function(e){r(e);},i.onupgradeneeded=function(e){const o=e.target.result;if(o.onerror=function(e){r(e),o.close();},o.onversionchange=function(e){o.close();},!n)return;const s=o.objectStoreNames.contains(t)?e.currentTarget.transaction.objectStore(t):o.createObjectStore(t,{keyPath:"_id",autoIncrement:true}),i=u(n,[...s.indexNames]);i[0].forEach(e=>{s.createIndex(e,e,{unique:false,multiEntry:true});}),i[1].forEach(e=>{s.deleteIndex(e);});},i.onsuccess=function(e){const s=e.target.result;if(!s.objectStoreNames.contains(t))return n?(s.close(),o(s.version+1)):(s.close(),r(Error("Store "+t+" not exist")));r(null,s);};}();}function g(){return {setItem:{buffer:[],writing:false,next:()=>{h.setItem.writing=false,h.setItem.buffer.length>0&&I(...h.setItem.buffer.shift());}},setItems:{buffer:[],writing:false,next:()=>{h.setItems.writing=false,h.setItems.buffer.length>0&&j(...h.setItems.buffer.shift());}},getItems:{buffer:[],reading:false,next:()=>{h.getItems.reading=false,h.getItems.buffer.length>0&&O(...h.getItems.buffer.shift());}}}}const h=g(),m={};function p(e){return r.includes(e)||m[e]>0}function b(e){m[e]=(m[e]||0)+1;}function $(e){m[e]>1?m[e]--:delete m[e];}const y={data:{},hashes:{},hash:e=>("0000000"+(JSON.stringify(e).split("").map(e=>e.charCodeAt(0)).reduce((e,t)=>e+((e<<7)+(e<<3))^t)>>>0).toString(16)).substr(-8),get:e=>y.hashes[e]?y.hashes[e].map(e=>Object.assign({},y.data[e])):null,getById:e=>y.data[e]?[Object.assign({},y.data[e])]:null,set:(e,t)=>{y.hashes[e]=[];for(let n=0;n<t.length;n++)y.data[t[n]._id]=Object.assign({},t[n]),y.hashes[e][n]=t[n]._id;},setById:e=>{y.hashes={};for(let t of e)t._id&&(y.data[t._id]=Object.assign({},t));},delete:e=>{delete y.data[e];for(const t of Object.keys(y.hashes))y.hashes[t]=y.hashes[t].filter(t=>t!==e);}};function I(e,t,r,u,c={bufferlock:false,updatelock:false,origin:false}){return u?o?s("setItem",arguments,(e,n)=>{n&&n._id&&!p(t)&&y.setById([n]),u(e,n);}):h.setItem.writing?h.setItem.buffer.push(arguments):(h.setItem.writing=true,void d(e,t,Object.keys(r),(o,s)=>{if(o)return u(o),h.setItem.next();const f=s.transaction([t],"readwrite").objectStore(t);(r=l(r))._id||(r._id=i()),r.origin||true!==c.origin||(r.origin=r._id),r.timestamp||(r.timestamp=Date.now());const a=c.updatelock?f.add(r):f.put(r);a.onerror=function(e){const t=e.target.error.message;u(t),s.close(),h.setItem.next();},a.onsuccess=function(e){if(a.result===r._id){let e=l(r,true);p(t)||y.setById([e]),u(null,e);}else u(Error("Data saved without result"));s.close(),h.setItem.next();},n.includes(t)&&!c.bufferlock&&I(e,"buffer",r,function(e,t){});})):new Promise(n=>I(e,t,r,(e,t)=>n({error:e,result:t}),c))}function j(e,t,r,u,c={bufferlock:false,updatelock:false}){return u?o?s("setItems",arguments,(e,n)=>{n&&n.length&&!p(t)&&y.setById(n),u(e,n);}):h.setItems.writing?h.setItems.buffer.push(arguments):(h.setItems.writing=true,void d(e,t,Object.keys(r[0]),(o,s)=>{if(o)return u(o),h.setItems.next();const f=s.transaction([t],"readwrite"),a=f.objectStore(t);for(let e of r){e=l(e),e._id||(e._id=i()),e.timestamp||(e.timestamp=Date.now());(c.updatelock?a.add(e):a.put(e)).onerror=e=>{e.preventDefault();};}f.onerror=function(e){const t=e.target.error.message;t.includes("already exists")||(u(t),s.close(),h.setItems.next());},f.oncomplete=function(e){let n=r.map(e=>l(e,true));p(t)||y.setById(n),u(null,n),s.close(),h.setItems.next();},n.includes(t)&&!c.bufferlock&&j(e,"buffer",r,function(e,t){});})):new Promise(n=>j(e,t,r,(e,t)=>n({error:e,result:t}),c))}function S(e,t,n,r){if(!r)return new Promise(r=>{b(t),S(e,t,n,(e,n)=>{$(t),r({error:e,result:n});});});const i={};if(p(t)||(i.hash=y.hash([e,t,n]),i.results=y.get(i.hash)||("string"==typeof n?y.getById(n):null),i.results&&i.results[0]&&r(null,i.results[0])),o)return s("getItem",arguments,(e,n)=>{i.results&&i.results[0]||r(e,n),p(t)||y.set(i.hash,[n]);});d(e,t,null,(e,o)=>{if(e)return r(e);const s=o.transaction([t]).objectStore(t);if("string"==typeof n){const e=s.get(n);e.onerror=function(e){r(e),o.close();},e.onsuccess=function(n){let s=l(e.result,true);i.results&&i.results[0]||r(null,s),p(t)||y.set(i.hash,[s]),o.close();};}else {const e=s.indexNames.contains("timestamp")?s.index("timestamp"):null,n=e?e.openKeyCursor(null,"prev"):s.openKeyCursor(null,"prev");n.onerror=()=>{r(event),o.close();},n.onsuccess=()=>{const e=s.get(n.result.primaryKey);e.onerror=function(e){r(e),o.close();},e.onsuccess=function(n){let s=l(e.result,true);i.results&&i.results[0]||r(null,s),p(t)||y.set(i.hash,[s]),o.close();};};}});}function O(e,t,n,r,i={unique:false}){if(!r)return new Promise(r=>{b(t),O(e,t,n,(e,n)=>{$(t),r({error:e,result:n});},i);});const u={};if(p(t)||(u.hash=y.hash([e,t,n,i]),u.results=y.get(u.hash),u.results&&r(null,u.results)),o)return s("getItems",arguments,(e,n)=>{u.results||r(e,n),p(t)||y.set(u.hash,n);});d(e,t,null,(e,o)=>{if(e)return r(e);const s=o.transaction([t]).objectStore(t);n=l(n);const c=Object.entries(n),f=e=>{if(i.unique&&i.unique.length){"string"==typeof i.unique&&(i.unique=[i.unique]);for(let t of i.unique){let n={};for(let r of e)n[r[t]]=r;e=Object.values(n);}}e.sort((e,t)=>t.timestamp-e.timestamp),e=e.map(e=>l(e,true)),u.results||r(null,e),p(t)||y.set(u.hash,e),o.close();};if(0===c.length){const e=s.getAll();return e.onerror=function(e){r(e),o.close();},void(e.onsuccess=function(e){f(e.target.result);})}const a=(()=>{for(let e=0;e<c.length;e++)if(s.indexNames.contains(c[e][0]))return e})(),d=s.index(c[a][0]),g=["number","date","string","binary","array","object"].some(e=>e===typeof c[a][1])?d.getAll(c[a][1]):d.getAll();g.onerror=function(e){r(e),o.close();},g.onsuccess=function(e){f(g.result.filter(e=>(e=>{for(const t of c)if(!(e[t[0]]==t[1]||Array.isArray(e[t[0]])&&e[t[0]].includes(t[1]))){if("object"!=typeof t[1])return  false;if(!("lower"in t[1])||!("upper"in t[1]))return  false;if(null!==t[1].lower){if(t[1].lowerOpen&&e[t[0]]<=t[1].lower)return  false;if(!t[1].lowerOpen&&e[t[0]]<t[1].lower)return  false}if(null!==t[1].upper){if(t[1].upperOpen&&e[t[0]]>=t[1].upper)return  false;if(!t[1].upperOpen&&e[t[0]]>t[1].upper)return  false}}return  true})(e)));};});}function w(e,t,n,r){return r?o?s("deleteItem",arguments,(e,n)=>{n&&!p(t)&&y.delete(n),r(e,n);}):void d(e,t,null,(e,o)=>{if(e)return r(e);const s=o.transaction([t],"readwrite").objectStore(t).delete(n);s.onerror=function(e){r(e),o.close();},s.onsuccess=function(e){p(t)||y.delete(n),r(null,n),o.close();};}):new Promise(r=>w(e,t,n,(e,t)=>r({error:e,result:t})))}function v(e,t,n,r){return r?o?s("clearStore",arguments,(e,t)=>r(e,t)):void d(e,t,null,(e,n)=>{if(e)return r(e);const o=n.transaction([t],"readwrite").objectStore(t).clear();o.onerror=function(e){r(e),n.close();},o.onsuccess=function(e){r(null,true),n.close();};}):new Promise(r=>v(e,t,n,(e,t)=>r({error:e,result:t})))}return {init:function(e,t,n){if(!t)return n(Error("Set stores to init database"));!function(e,t,n){!function r(o){const s=o?indexedDB.open(e,o):indexedDB.open(e);s.onerror=function(e){n(e);},s.onupgradeneeded=function(e){const r=e.target.result;function o(t){return r.objectStoreNames.contains(t)?e.currentTarget.transaction.objectStore(t):r.createObjectStore(t,{keyPath:"_id",autoIncrement:true})}r.onerror=function(e){n(e),r.close();},r.onversionchange=function(e){r.close();};for(let e of Object.keys(t)){const n=o(e),r=u(t[e],[...n.indexNames]);r[0].forEach(e=>{n.createIndex(e,e,{unique:false,multiEntry:true});}),r[1].forEach(e=>{n.deleteIndex(e);});}},s.onsuccess=function(e){const s=e.target.result,i=[...s.objectStoreNames];function l(){s.close(),r(s.version+1);}const c=u(Object.keys(t),i);if(c[0].length>0||c[1].length>0)return l();for(let e of i){const n=s.transaction([e]).objectStore(e),r=u(t[e],[...n.indexNames]);if(r[0].length>0||r[1].length>0)return l()}n(null,s,o),s.close();};}();}(e,t,(e,t,r)=>{n(e,t,r,!!o);});const r=function(t){return function n(r,o={$set:{}},s={upsert:true},i){if(!i)return new Promise(e=>{b(t),n(r,o,s,(n,r)=>{$(t),e({error:n,result:r});});});(r=Object.assign({},r))._id?S(e,t,r._id,function(n,u){if(n&&i)return i(n);u&&Object.keys(u).length||(u=r),o.$set&&Object.keys(o.$set).forEach(e=>{u._id&&"_id"===e||(u[e]=o.$set[e]);}),o.$addToSet&&Object.keys(o.$addToSet).forEach(e=>{u[e]&&Array.isArray(u[e])?JSON.stringify(u[e]).includes(JSON.stringify(o.$addToSet[e]))||u[e].push(o.$addToSet[e]):u[e]=[o.$addToSet[e]];}),o.$pull&&Object.keys(o.$pull).forEach(e=>{u[e]&&Array.isArray(u[e])&&(u[e].forEach((t,n)=>{JSON.stringify(t).includes(JSON.stringify(o.$pull[e]))&&delete u[e][n];}),u[e]=u[e].filter(e=>e));}),I(e,t,u,function(e,t){i&&i(e,1,s.upsert,t);});}):O(e,t,r,function(n,u){if(n&&i)return i(n);u[0]&&Object.keys(u[0]).length||(u[0]=r),o.$set&&(u[0].timestamp=Date.now(),Object.keys(o.$set).forEach(e=>{u[0]._id&&"_id"===e||(u[0][e]=o.$set[e]);})),o.$addToSet&&Object.keys(o.$addToSet).forEach(e=>{u[0][e]&&Array.isArray(u[0][e])?JSON.stringify(u[0][e]).includes(JSON.stringify(o.$addToSet[e]))||u[0][e].push(o.$addToSet[e]):u[0][e]=[o.$addToSet[e]];}),o.$pull&&Object.keys(o.$pull).forEach(e=>{u[0][e]&&Array.isArray(u[0][e])&&(u[0][e].forEach((t,n)=>{JSON.stringify(t).includes(JSON.stringify(o.$pull[e]))&&delete u[0][e][n];}),u[0][e]=u[0][e].filter(e=>e));}),I(e,t,u[0],function(e,t){i&&i(e,1,s.upsert,t);});});}},s=function(t){return function n(r,o,s){if(!o)return new Promise(e=>{b(t),n(r,(n,r)=>{$(t),e({error:n,result:r});},s);});if(f(r=Object.assign({},r))){if(r.$or){let i=[];function u(n){if(r.$or[n]._id)if(f(r.$or[n]._id)){if(r.$or[n]._id.$in){function l(s){S(e,t,r.$or[n]._id.$in[s],function(e,t){return i=i.concat(c(t)?[]:[t]),++s<r.$or[n]._id.$in.length?l(s):++n<r.$or.length?u(n):void(o&&o(e,i))});}l(0);}}else S(e,t,r.$or[n]._id,function(e,t){if(i=i.concat(c(t)?[]:[t]),++n<r.$or.length)return u(n);o&&o(e,i);});else O(e,t,r.$or[n],function(e,t){if(i=i.concat(t),++n<r.$or.length)return u(n);o&&o(e,i);},s);}u(0);}}else if(r._id)if(f(r._id)){if(r._id.$in){let l=[];function d(n){S(e,t,r._id.$in[n],function(e,t){if(l=l.concat(c(t)?[]:[t]),++n<r._id.$in.length)return d(n);o&&o(e,l);});}d(0);}}else S(e,t,r._id,function(e,t){o&&o(e,c(t)?[]:[t]);});else if(a(r)){const g=Object.keys(r);let h=[];function m(n){if(f(r[g[n]])){if(r[g[n]].$in){function i(u){O(e,t,{[g[n]]:r[g[n]].$in[u]},function(e,t){return h=h.concat(t),++u<r[g[n]].$in.length?i(u):++n<g.length?m(n):void(o&&o(e,h))},s);}i(0);}}else O(e,t,{[g[n]]:r[g[n]]},function(e,t){if(h=h.concat(t),++n<g.length)return m(n);o&&o(e,h);},s);}m(0);}else O(e,t,r,function(e,t){o&&o(e,t);},s);}},i=function(t){return function n(r,o,s){if(!o)return new Promise(e=>n(r,(t,n)=>e({error:t,result:n}),s));r=Object.assign({},r),I(e,t,r,function(e,t){o&&o(e,t);},s);}},l=function(t){return function n(r,o,s){if(!s)return new Promise(e=>{b(t),n(r,o,(n,r)=>{$(t),e({error:n,result:r});});});r=Object.assign({},r),o=o||{},0===Object.keys(r).length&&true===o.multi?v(e,t,{},function(e,t){s&&s(e,t?1:0,t);}):r._id?w(e,t,r._id,function(e,t){s&&s(e,t?1:0,t);}):O(e,t,r,function(n,r){if(n&&s)return s(n);if(r.length>0)if(true===o.multi){let n=[];for(let o=0;o<r.length;o++)w(e,t,r[o]._id,function(e,t){n.push(t),o===r.length-1&&s&&s(e,n.length,n);});}else w(e,t,r[0]._id,function(e,t){s&&s(e,t?1:0,t);});else s&&s(null,0,[]);});}},d={};for(const e of Object.keys(t))d[e]={update:r(e),find:s(e),insert:i(e),remove:l(e)};return d},setItem:I,setItems:j,getItem:S,getItems:O,deleteItem:w}}

exports.AggregationCursor = AggregationCursor;
exports.AppDBClient = AppDBClient;
exports.Collection = Collection;
exports.Db = Db;
exports.FindCursor = FindCursor;
exports.ObjectId = ObjectId;
exports.default = index_min;
//# sourceMappingURL=appdb.min.cjs.map
