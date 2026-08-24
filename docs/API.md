<a name="module_appdb"></a>

## appdb
<p>AppDB — lightweight embedded database on top of IndexedDB with a
NeDB/MongoDB-style API. See [appdb](#module_appdb) for the client factory.</p>


* [appdb](#module_appdb)
    * [appdb.appdb](#module_appdb..appdb)
        * [new appdb([inWorker], [buffer], [cachelock])](#new_module_appdb..appdb_new)
    * [appdb.promiselock](#module_appdb..promiselock) : <code>Object.&lt;string, number&gt;</code>
    * [appdb.cache](#module_appdb..cache)
        * [cache.data](#module_appdb..cache.data) : <code>Object.&lt;string, object&gt;</code>
        * [cache.hashes](#module_appdb..cache.hashes) : <code>Object.&lt;string, Array.&lt;string&gt;&gt;</code>
        * [cache.hash(data)](#module_appdb..cache.hash) ⇒ <code>string</code>
        * [cache.get(hash)](#module_appdb..cache.get) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
        * [cache.getById(id)](#module_appdb..cache.getById) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
        * [cache.set(hash, result)](#module_appdb..cache.set)
        * [cache.setById(objects)](#module_appdb..cache.setById)
        * [cache.delete(id)](#module_appdb..cache.delete)
    * [appdb.workerBridge(method, transfer, callback)](#module_appdb..workerBridge) ⇒ <code>Worker</code>
    * [appdb.createUUID()](#module_appdb..createUUID) ⇒ <code>string</code>
    * [appdb.objectId()](#module_appdb..objectId) ⇒ <code>string</code>
    * [appdb.difference(a1, a2)](#module_appdb..difference) ⇒ <code>Array.&lt;Array&gt;</code>
    * [appdb.objectConverter([object], [result])](#module_appdb..objectConverter) ⇒ <code>object</code>
    * [appdb.emptyObject(object)](#module_appdb..emptyObject) ⇒ <code>boolean</code>
    * [appdb.hasOperators(object)](#module_appdb..hasOperators) ⇒ <code>boolean</code>
    * [appdb.hasNestedOperators(object)](#module_appdb..hasNestedOperators) ⇒ <code>boolean</code>
    * [appdb.initIndexedDB(dbName, stores, callback)](#module_appdb..initIndexedDB)
    * [appdb.openIndexedDB(dbName, storeName, keys, callback)](#module_appdb..openIndexedDB)
    * [appdb.getCollector()](#module_appdb..getCollector) ⇒ <code>object</code>
    * [appdb.cachelocked(storeName)](#module_appdb..cachelocked) ⇒ <code>boolean</code>
    * [appdb.cachefresh(storeName)](#module_appdb..cachefresh)
    * [appdb.cacheunlock(storeName)](#module_appdb..cacheunlock)
    * [appdb.setItem(dbName, storeName, object, [callback], [options])](#module_appdb..setItem) ⇒ <code>Promise.&lt;{error: \*, result: object}&gt;</code> \| <code>undefined</code>
    * [appdb.setItems(dbName, storeName, objects, [callback], [options])](#module_appdb..setItems) ⇒ <code>Promise.&lt;{error: \*, result: Array.&lt;object&gt;}&gt;</code> \| <code>undefined</code>
    * [appdb.getItem(dbName, storeName, id, [callback])](#module_appdb..getItem) ⇒ <code>Promise.&lt;{error: \*, result: object}&gt;</code> \| <code>undefined</code>
    * [appdb.getItems(dbName, storeName, object, [callback], [options])](#module_appdb..getItems) ⇒ <code>Promise.&lt;{error: \*, result: Array.&lt;object&gt;}&gt;</code> \| <code>undefined</code>
    * [appdb.deleteItem(dbName, storeName, id, [callback])](#module_appdb..deleteItem) ⇒ <code>Promise.&lt;{error: \*, result: string}&gt;</code> \| <code>undefined</code>
    * [appdb.clearStore(dbName, storeName, options, [callback])](#module_appdb..clearStore) ⇒ <code>Promise.&lt;{error: \*, result: boolean}&gt;</code> \| <code>undefined</code>
    * [appdb.init(dbName, stores, initCallback)](#module_appdb..init) ⇒ <code>Object.&lt;string, {update: function(), find: function(), insert: function(), remove: function()}&gt;</code>
        * [init.update(storeName)](#module_appdb..init..update) ⇒ <code>function</code>
        * [init.find(storeName)](#module_appdb..init..find) ⇒ <code>function</code>
        * [init.insert(storeName)](#module_appdb..init..insert) ⇒ <code>function</code>
        * [init.remove(storeName)](#module_appdb..init..remove) ⇒ <code>function</code>

<a name="module_appdb..appdb"></a>

### appdb.appdb
**Kind**: inner class of [<code>appdb</code>](#module_appdb)  
<a name="new_module_appdb..appdb_new"></a>

#### new appdb([inWorker], [buffer], [cachelock])
<p>AppDB client factory. Creates an instance of the database client.</p>
<p>The client exposes a low-level API (<code>setItem</code>, <code>setItems</code>, <code>getItem</code>,
<code>getItems</code>, <code>deleteItem</code>) and an ORM-like API per store (<code>insert</code>, <code>find</code>,
<code>update</code>, <code>remove</code>) returned by <code>init</code>. Every method supports both
callbacks and Promises: when no callback is passed, a Promise is returned
that resolves with <code>{ error, result }</code> (Promises never reject).</p>
<p>In browser environments the client can offload all IndexedDB work into a
Web Worker: the worker code is generated on the fly from the functions of
this module and executed from a Blob URL.</p>

**Returns**: <code>object</code> - <p>Client instance with <code>init</code>, <code>setItem</code>, <code>setItems</code>, <code>getItem</code>, <code>getItems</code> and <code>deleteItem</code> methods.</p>  

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| [inWorker] | <code>boolean</code> | <code>false</code> | <p>Run database operations inside a Web Worker (ignored in Node.js).</p> |
| [buffer] | <code>Array.&lt;string&gt;</code> | <code>[]</code> | <p>Names of stores whose writes are duplicated into the special <code>buffer</code> store.</p> |
| [cachelock] | <code>Array.&lt;string&gt;</code> | <code>[]</code> | <p>Names of stores for which the in-memory cache is permanently disabled.</p> |

<a name="module_appdb..promiselock"></a>

### appdb.promiselock : <code>Object.&lt;string, number&gt;</code>
<p>Per-store counters of in-flight Promise calls. While at least one
Promise-based call is active for a store, the cache is bypassed for
that store so Promise callers always get fresh data from IndexedDB.
A counter (not a boolean flag) is used to stay correct under
parallel Promise requests.</p>

**Kind**: inner constant of [<code>appdb</code>](#module_appdb)  
<a name="module_appdb..cache"></a>

### appdb.cache
<p>In-memory cache of query results (main thread only).</p>
<p><code>data</code> stores document copies by <code>_id</code>; <code>hashes</code> maps a query hash to
the list of <code>_id</code>s that matched it. Reads return shallow copies so
callers cannot mutate cached documents. Writes through <code>setById</code> reset
all query hashes because any query result may have changed.</p>

**Kind**: inner constant of [<code>appdb</code>](#module_appdb)  

* [appdb.cache](#module_appdb..cache)
    * [cache.data](#module_appdb..cache.data) : <code>Object.&lt;string, object&gt;</code>
    * [cache.hashes](#module_appdb..cache.hashes) : <code>Object.&lt;string, Array.&lt;string&gt;&gt;</code>
    * [cache.hash(data)](#module_appdb..cache.hash) ⇒ <code>string</code>
    * [cache.get(hash)](#module_appdb..cache.get) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
    * [cache.getById(id)](#module_appdb..cache.getById) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
    * [cache.set(hash, result)](#module_appdb..cache.set)
    * [cache.setById(objects)](#module_appdb..cache.setById)
    * [cache.delete(id)](#module_appdb..cache.delete)

<a name="module_appdb..cache.data"></a>

#### cache.data : <code>Object.&lt;string, object&gt;</code>
<p>Documents by <code>_id</code>.</p>

**Kind**: static property of [<code>cache</code>](#module_appdb..cache)  
<a name="module_appdb..cache.hashes"></a>

#### cache.hashes : <code>Object.&lt;string, Array.&lt;string&gt;&gt;</code>
<p>Query hash -&gt; matching <code>_id</code> list.</p>

**Kind**: static property of [<code>cache</code>](#module_appdb..cache)  
<a name="module_appdb..cache.hash"></a>

#### cache.hash(data) ⇒ <code>string</code>
<p>Computes a fast non-cryptographic 8-char hex hash for a query descriptor.</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  
**Returns**: <code>string</code> - <p>8-character hex hash.</p>  

| Param | Type | Description |
| --- | --- | --- |
| data | <code>\*</code> | <p>Value to hash (serialized via <code>JSON.stringify</code>).</p> |

<a name="module_appdb..cache.get"></a>

#### cache.get(hash) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
<p>Returns cached documents for a query hash, or <code>null</code> on a cache miss.</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  
**Returns**: <code>Array.&lt;object&gt;</code> \| <code>null</code> - <p>Copies of cached documents or <code>null</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| hash | <code>string</code> | <p>Query hash produced by <code>cache.hash</code>.</p> |

<a name="module_appdb..cache.getById"></a>

#### cache.getById(id) ⇒ <code>Array.&lt;object&gt;</code> \| <code>null</code>
<p>Returns the cached document for a single <code>_id</code>, or <code>null</code> on a cache miss.</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  
**Returns**: <code>Array.&lt;object&gt;</code> \| <code>null</code> - <p>Single-element array with a copy of the document or <code>null</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| id | <code>string</code> | <p>Document <code>_id</code>.</p> |

<a name="module_appdb..cache.set"></a>

#### cache.set(hash, result)
<p>Stores the result of a query under its hash.</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  

| Param | Type | Description |
| --- | --- | --- |
| hash | <code>string</code> | <p>Query hash produced by <code>cache.hash</code>.</p> |
| result | <code>Array.&lt;object&gt;</code> | <p>Documents that matched the query.</p> |

<a name="module_appdb..cache.setById"></a>

#### cache.setById(objects)
<p>Upserts documents into the cache by <code>_id</code> and invalidates all query
hashes (any stored query result may be affected by the change).</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  

| Param | Type | Description |
| --- | --- | --- |
| objects | <code>Array.&lt;object&gt;</code> | <p>Documents to upsert.</p> |

<a name="module_appdb..cache.delete"></a>

#### cache.delete(id)
<p>Removes a document from the cache and from every query hash that referenced it.</p>

**Kind**: static method of [<code>cache</code>](#module_appdb..cache)  

| Param | Type | Description |
| --- | --- | --- |
| id | <code>string</code> | <p>Document <code>_id</code>.</p> |

<a name="module_appdb..workerBridge"></a>

### appdb.workerBridge(method, transfer, callback) ⇒ <code>Worker</code>
<p>Forwards a database call to the Web Worker and routes the response back.</p>
<p>Each call gets a unique target name (<code>method:randomId</code>) that is used as
the event type for the worker response. Array results are transferred
in chunks of 1000 items and reassembled on the main thread.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>Worker</code> - <p>The worker the listener was attached to.</p>  

| Param | Type | Description |
| --- | --- | --- |
| method | <code>string</code> | <p>Name of the worker method to call (<code>setItem</code>, <code>getItems</code>, ...).</p> |
| transfer | <code>IArguments</code> \| <code>Array</code> | <p>Original arguments of the intercepted call (functions are stripped).</p> |
| callback | <code>function</code> | <p>Receives <code>(error, result)</code> once the worker responds.</p> |

<a name="module_appdb..createUUID"></a>

### appdb.createUUID() ⇒ <code>string</code>
<p>Generates a random alphanumeric identifier (not used for <code>_id</code>, kept for worker compatibility).</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>string</code> - <p>Random ID starting with a letter.</p>  
<a name="module_appdb..objectId"></a>

### appdb.objectId() ⇒ <code>string</code>
<p>Generates a MongoDB-style ObjectId: hex timestamp + random hex suffix, 24 chars total.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>string</code> - <p>24-character hexadecimal identifier.</p>  
<a name="module_appdb..difference"></a>

### appdb.difference(a1, a2) ⇒ <code>Array.&lt;Array&gt;</code>
<p>Computes the symmetric difference between two arrays.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>Array.&lt;Array&gt;</code> - <p>Tuple: items only in <code>a1</code>, items only in <code>a2</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| a1 | <code>Array</code> | <p>First array.</p> |
| a2 | <code>Array</code> | <p>Second array.</p> |

<a name="module_appdb..objectConverter"></a>

### appdb.objectConverter([object], [result]) ⇒ <code>object</code>
<p>Converts object values between the storage representation and the runtime representation.</p>
<p>Before writing (<code>result = false</code>): booleans are stringified (IndexedDB
indexes cannot contain booleans) and range operators become
<code>IDBKeyRange</code> instances: <code>$bound</code> ([min, max], inclusive) maps to
<code>IDBKeyRange.bound(...)</code>, <code>$gt</code>/<code>$gte</code> to <code>IDBKeyRange.lowerBound(...)</code>,
<code>$lt</code>/<code>$lte</code> to <code>IDBKeyRange.upperBound(...)</code>; a lower and an upper
operator combined in one object produce a single <code>IDBKeyRange.bound(...)</code>.
After reading (<code>result = true</code>): the strings <code>'true'</code>/<code>'false'</code> are
converted back to booleans.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>object</code> - <p>New object with converted values.</p>  

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| [object] | <code>object</code> | <code>{}</code> | <p>Object to convert.</p> |
| [result] | <code>boolean</code> | <code>false</code> | <p><code>false</code> for the write direction, <code>true</code> for the read direction.</p> |

<a name="module_appdb..emptyObject"></a>

### appdb.emptyObject(object) ⇒ <code>boolean</code>
<p>Checks whether an object has no own enumerable keys.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>boolean</code> - <p><code>true</code> when the object is empty.</p>  

| Param | Type | Description |
| --- | --- | --- |
| object | <code>object</code> | <p>Object to check.</p> |

<a name="module_appdb..hasOperators"></a>

### appdb.hasOperators(object) ⇒ <code>boolean</code>
<p>Checks whether an object contains top-level query operators (keys starting with <code>$</code>, e.g. <code>$or</code>).</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>boolean</code> - <p><code>true</code> when at least one top-level key is an operator.</p>  

| Param | Type | Description |
| --- | --- | --- |
| object | <code>object</code> | <p>Query object to inspect.</p> |

<a name="module_appdb..hasNestedOperators"></a>

### appdb.hasNestedOperators(object) ⇒ <code>boolean</code>
<p>Checks whether an object contains nested operators (e.g. <code>{ field: { $in: [...] } }</code>).</p>
<p>Range operators (<code>$bound</code>, <code>$gt</code>, <code>$lt</code>, <code>$gte</code>, <code>$lte</code>) are ignored
because they are handled by <code>getItems</code> directly through <code>IDBKeyRange</code>.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>boolean</code> - <p><code>true</code> when a nested non-range operator is present.</p>  

| Param | Type | Description |
| --- | --- | --- |
| object | <code>object</code> | <p>Query object to inspect.</p> |

<a name="module_appdb..initIndexedDB"></a>

### appdb.initIndexedDB(dbName, stores, callback)
<p>Opens (and, if necessary, upgrades) a database during <code>init</code>, creating
every store and index declared in the <code>stores</code> schema.</p>
<p>If the existing database differs from the schema (missing/extra stores
or indexes), the database version is incremented and the upgrade
callback recreates stores and indexes via <code>onupgradeneeded</code>.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| stores | <code>Object.&lt;string, Array.&lt;string&gt;&gt;</code> | <p>Schema: store name -&gt; list of indexed keys.</p> |
| callback | <code>function</code> | <p>Receives <code>(error, database, upgrade)</code>.</p> |

<a name="module_appdb..openIndexedDB"></a>

### appdb.openIndexedDB(dbName, storeName, keys, callback)
<p>Opens a database and ensures a single store (with indexes for the given
keys) exists. Used by all data methods before each operation.</p>
<p>When <code>keys</code> is provided and the store is missing, the database version
is incremented and the store is created during <code>onupgradeneeded</code>.
Without <code>keys</code>, a missing store is reported as an error.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| storeName | <code>string</code> | <p>Store name.</p> |
| keys | <code>Array.&lt;string&gt;</code> \| <code>null</code> | <p>Keys to index, or <code>null</code> for read-only access without schema changes.</p> |
| callback | <code>function</code> | <p>Receives <code>(error, database)</code>.</p> |

<a name="module_appdb..getCollector"></a>

### appdb.getCollector() ⇒ <code>object</code>
<p>Creates the write collector: a per-method queue that serializes
concurrent <code>setItem</code>/<code>setItems</code> calls so only one write transaction
per method is active at a time. While a write is in flight, further
calls are pushed into <code>buffer</code> and replayed by <code>next()</code>.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>object</code> - <p>Collector with <code>setItem</code>, <code>setItems</code> and <code>getItems</code> slots (<code>buffer</code>, <code>writing</code>/<code>reading</code>, <code>next()</code>).</p>  
<a name="module_appdb..cachelocked"></a>

### appdb.cachelocked(storeName) ⇒ <code>boolean</code>
<p>Checks whether the cache is currently disabled for a store: either
permanently via the constructor's <code>cachelock</code> list, or temporarily
because Promise-based calls are in flight (<code>promiselock</code>).</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>boolean</code> - <p><code>true</code> when the cache must be bypassed.</p>  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..cachefresh"></a>

### appdb.cachefresh(storeName)
<p>Marks the start of a Promise-based call for a store: increments the
<code>promiselock</code> counter, which forces fresh reads from IndexedDB.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..cacheunlock"></a>

### appdb.cacheunlock(storeName)
<p>Marks the end of a Promise-based call for a store: decrements the
<code>promiselock</code> counter and removes it when it reaches zero, re-enabling
the cache if no other Promise calls are in flight.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..setItem"></a>

### appdb.setItem(dbName, storeName, object, [callback], [options]) ⇒ <code>Promise.&lt;{error: \*, result: object}&gt;</code> \| <code>undefined</code>
<p>Inserts or updates a single document in a store.</p>
<p>The document gets <code>_id</code> (ObjectId-style), <code>timestamp</code> and, optionally,
<code>origin</code> fields automatically. Writes are serialized through the
collector: concurrent calls are queued and executed one by one.
If the store is listed in the constructor's <code>buffer</code>, the write is
duplicated into the <code>buffer</code> store. On success the in-memory cache is
updated (unless the store is cache-locked).</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is the saved document.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| dbName | <code>string</code> |  | <p>Database name.</p> |
| storeName | <code>string</code> |  | <p>Store name.</p> |
| object | <code>object</code> |  | <p>Document to save.</p> |
| [callback] | <code>function</code> |  | <p>Receives <code>(error, result)</code>; omit to get a Promise.</p> |
| [options] | <code>object</code> | <code>{ bufferlock: false, updatelock: false, origin: false }</code> | <p>Options: <code>bufferlock</code> skips the duplicate write into the <code>buffer</code> store, <code>updatelock</code> uses <code>add</code> instead of <code>put</code> (fails if <code>_id</code> exists), <code>origin</code> fills the <code>origin</code> field with the generated <code>_id</code>.</p> |

<a name="module_appdb..setItems"></a>

### appdb.setItems(dbName, storeName, objects, [callback], [options]) ⇒ <code>Promise.&lt;{error: \*, result: Array.&lt;object&gt;}&gt;</code> \| <code>undefined</code>
<p>Inserts or updates multiple documents in a store within a single transaction.</p>
<p>Each document gets <code>_id</code> and <code>timestamp</code> automatically. Writes are
serialized through the collector (see [setItem](setItem)). Individual
constraint errors are suppressed; only real transaction errors are
reported. On success the in-memory cache is updated (unless the store
is cache-locked).</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is the array of saved documents.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| dbName | <code>string</code> |  | <p>Database name.</p> |
| storeName | <code>string</code> |  | <p>Store name.</p> |
| objects | <code>Array.&lt;object&gt;</code> |  | <p>Documents to save.</p> |
| [callback] | <code>function</code> |  | <p>Receives <code>(error, results)</code>; omit to get a Promise.</p> |
| [options] | <code>object</code> | <code>{ bufferlock: false, updatelock: false }</code> | <p>See [setItem](setItem) options.</p> |

<a name="module_appdb..getItem"></a>

### appdb.getItem(dbName, storeName, id, [callback]) ⇒ <code>Promise.&lt;{error: \*, result: object}&gt;</code> \| <code>undefined</code>
<p>Reads a single document from a store.</p>
<p>With a string <code>id</code>, reads by primary key. With any other <code>id</code> value
(e.g. <code>null</code>), returns the latest document by <code>timestamp</code> (or by
primary key when no <code>timestamp</code> index exists).</p>
<p>On the main thread the callback may be served from the cache first;
the IndexedDB read still runs in the background to refresh the cache,
and the callback is invoked only once. Promise-based calls lock the
store's cache (<code>cachefresh</code>) so they always return fresh data.</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is the document (or <code>undefined</code> when not found).</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| storeName | <code>string</code> | <p>Store name.</p> |
| id | <code>string</code> \| <code>null</code> | <p>Document <code>_id</code>, or a falsy value to get the latest document.</p> |
| [callback] | <code>function</code> | <p>Receives <code>(error, result)</code>; omit to get a Promise.</p> |

<a name="module_appdb..getItems"></a>

### appdb.getItems(dbName, storeName, object, [callback], [options]) ⇒ <code>Promise.&lt;{error: \*, result: Array.&lt;object&gt;}&gt;</code> \| <code>undefined</code>
<p>Reads all documents of a store matching a query object.</p>
<p>An empty query returns all documents. When the query contains keys
covered by an index, the first matching index is used for the initial
fetch and the remaining conditions are applied in memory, including
range conditions produced by <code>$bound</code>, <code>$gt</code>, <code>$gte</code>, <code>$lt</code> and <code>$lte</code>
(converted to <code>IDBKeyRange</code> by [objectConverter](objectConverter)).
Results are sorted by <code>timestamp</code> descending and can be deduplicated
via the <code>unique</code> option.</p>
<p>Caching behaves like in [getItem](getItem): callbacks may be served from
the cache first; Promise-based calls always hit IndexedDB.</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is the array of matching documents.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Default | Description |
| --- | --- | --- | --- |
| dbName | <code>string</code> |  | <p>Database name.</p> |
| storeName | <code>string</code> |  | <p>Store name.</p> |
| object | <code>object</code> |  | <p>Query object (<code>{ field: value }</code>, <code>{ field: { $bound: [min, max] } }</code>, <code>{ field: { $gt: min } }</code>, or <code>{}</code> for all).</p> |
| [callback] | <code>function</code> |  | <p>Receives <code>(error, results)</code>; omit to get a Promise.</p> |
| [options] | <code>object</code> | <code>{ unique: false }</code> | <p>Options: <code>unique</code> — field name or list of field names to deduplicate results by.</p> |

<a name="module_appdb..deleteItem"></a>

### appdb.deleteItem(dbName, storeName, id, [callback]) ⇒ <code>Promise.&lt;{error: \*, result: string}&gt;</code> \| <code>undefined</code>
<p>Deletes a single document by <code>_id</code> and removes it from the cache
(unless the store is cache-locked).</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is the deleted <code>_id</code>.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| storeName | <code>string</code> | <p>Store name.</p> |
| id | <code>string</code> | <p><code>_id</code> of the document to delete.</p> |
| [callback] | <code>function</code> | <p>Receives <code>(error, id)</code>; omit to get a Promise.</p> |

<a name="module_appdb..clearStore"></a>

### appdb.clearStore(dbName, storeName, options, [callback]) ⇒ <code>Promise.&lt;{error: \*, result: boolean}&gt;</code> \| <code>undefined</code>
<p>Removes all documents from a store.</p>
<p>Note: the in-memory cache is not invalidated by this method.</p>
<p>Without a callback, returns a Promise resolving to <code>{ error, result }</code>
where <code>result</code> is <code>true</code> on success.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| storeName | <code>string</code> | <p>Store name.</p> |
| options | <code>object</code> | <p>Reserved options object (currently unused).</p> |
| [callback] | <code>function</code> | <p>Receives <code>(error, true)</code>; omit to get a Promise.</p> |

<a name="module_appdb..init"></a>

### appdb.init(dbName, stores, initCallback) ⇒ <code>Object.&lt;string, {update: function(), find: function(), insert: function(), remove: function()}&gt;</code>
<p>Initializes the database from a schema and returns the ORM-like API
for every declared store.</p>
<p>The schema declares stores and their indexed keys; missing stores and
indexes are created automatically (with a version upgrade when the
existing database differs). <code>init</code> itself is callback-only because it
synchronously returns the store methods.</p>

**Kind**: inner method of [<code>appdb</code>](#module_appdb)  
**Returns**: <code>Object.&lt;string, {update: function(), find: function(), insert: function(), remove: function()}&gt;</code> - <p>Per-store methods.</p>  

| Param | Type | Description |
| --- | --- | --- |
| dbName | <code>string</code> | <p>Database name.</p> |
| stores | <code>Object.&lt;string, Array.&lt;string&gt;&gt;</code> | <p>Schema: store name -&gt; list of indexed keys.</p> |
| initCallback | <code>function</code> | <p>Receives <code>(error, database, upgrade, isWorker)</code>.</p> |


* [appdb.init(dbName, stores, initCallback)](#module_appdb..init) ⇒ <code>Object.&lt;string, {update: function(), find: function(), insert: function(), remove: function()}&gt;</code>
    * [init.update(storeName)](#module_appdb..init..update) ⇒ <code>function</code>
    * [init.find(storeName)](#module_appdb..init..find) ⇒ <code>function</code>
    * [init.insert(storeName)](#module_appdb..init..insert) ⇒ <code>function</code>
    * [init.remove(storeName)](#module_appdb..init..remove) ⇒ <code>function</code>

<a name="module_appdb..init..update"></a>

#### init.update(storeName) ⇒ <code>function</code>
<p>Creates the <code>update</code> method bound to a store.</p>

**Kind**: inner method of [<code>init</code>](#module_appdb..init)  
**Returns**: <code>function</code> - <p><code>update(query, update, options, callback)</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..init..find"></a>

#### init.find(storeName) ⇒ <code>function</code>
<p>Creates the <code>find</code> method bound to a store.</p>

**Kind**: inner method of [<code>init</code>](#module_appdb..init)  
**Returns**: <code>function</code> - <p><code>find(query, callback, options)</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..init..insert"></a>

#### init.insert(storeName) ⇒ <code>function</code>
<p>Creates the <code>insert</code> method bound to a store.</p>

**Kind**: inner method of [<code>init</code>](#module_appdb..init)  
**Returns**: <code>function</code> - <p><code>insert(document, callback, options)</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

<a name="module_appdb..init..remove"></a>

#### init.remove(storeName) ⇒ <code>function</code>
<p>Creates the <code>remove</code> method bound to a store.</p>

**Kind**: inner method of [<code>init</code>](#module_appdb..init)  
**Returns**: <code>function</code> - <p><code>remove(query, options, callback)</code>.</p>  

| Param | Type | Description |
| --- | --- | --- |
| storeName | <code>string</code> | <p>Store name.</p> |

