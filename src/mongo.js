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

import appdb from './index.js';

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
export function ObjectId(id) {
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
export function FindCursor(executor, options = {}) {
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
export function AggregationCursor(executor, options) {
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
export function Collection(db, name) {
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
export function Db(client, name) {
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
export function AppDBClient(dbName = 'appdb', options = {}) {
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
