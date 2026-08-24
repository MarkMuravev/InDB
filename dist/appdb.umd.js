(function (global, factory) {
    typeof exports === 'object' && typeof module !== 'undefined' ? factory(exports) :
    typeof define === 'function' && define.amd ? define(['exports'], factory) :
    (global = typeof globalThis !== 'undefined' ? globalThis : global || self, factory(global.AppDBClient = {}));
})(this, (function (exports) { 'use strict';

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
    function index (inWorker = false, buffer = [], cachelock = []) {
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

    exports.default = index;

    Object.defineProperty(exports, '__esModule', { value: true });

}));
//# sourceMappingURL=appdb.umd.js.map
