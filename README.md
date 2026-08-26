# AppDB

**AppDB** is a lightweight embedded database for JavaScript applications (Browser, Electron.js, NW.js, Apache Cordova, Ionic and others), built on top of **IndexedDB**. It provides an API similar to **NeDB** and **MongoDB**, making it easy to learn for developers familiar with these tools.

AppDB supports execution in both the **main thread** and **Web Workers**, allowing heavy database operations to be performed without blocking the user interface.

## Features

* **IndexedDB Backend:** Reliable client-side storage supporting large volumes of data.
* **NeDB/MongoDB-style API:** Methods include `insert`, `find`, `update`, `remove`.
* **MongoDB driver-compatible API:** Optional `AppDBClient` interface (`connect()`, `db()`, `collection()`, `insertOne`, `find`, `aggregate`, ...) identical to the Node.js `mongodb` driver syntax.
* **Web Worker Support:** Offload database operations to a separate thread for better performance.
* **Automatic Indexing:** Indexes are created dynamically based on used keys.
* **Caching:** Built-in caching layer to speed up frequent queries.
* **Flexible Queries:** Supports operators like `$set`, `$addToSet`, `$pull`, `$or`, `$in`, `$bound`, etc.
* **Asynchronous:** Full support for Callbacks and Promises.
* **ID Generation:** Automatic unique identifier (`_id`) generation.

## Installation

Include the `appdb.js` file in your project:

```html
<script src="./dist/appdb.umd.js"></script>
```

Or import as a module (depending on your build setup):

```javascript
import AppDBClient from './dist/appdb.esm.js';
```

## Quick Start

### Initialization

To get started, initialize the database by defining store names and their indexes.

```javascript
// Initialize client (false = main thread, [] = buffer stores, [] = cache locked stores)
const AppDB = new AppDBClient(false, [], []); 

const db = AppDB.init('MyDatabase', {
    projects: ['mission', 'project', 'timestamp'],
    missions: ['status', 'timestamp'],
    users: ['email']
}, function (error, database, upgrade, isWorker) {
    if (error) return console.error(error);
    console.log('Database initialized');
  
    // Example insert
    db.projects.insert({
        mission: 'bla1',
        project: 'super1',
        status: 'active'
    }, function (err, newDoc) {
        console.log('Document added:', newDoc);
    });
});
```

### Basic Operations (CRUD)

#### Insert

```javascript
db.projects.insert({ name: 'New Project', value: 100 }, function (err, doc) {
    if (err) return console.error(err);
    console.log('Document ID:', doc._id);
});
```

#### Find

```javascript
// Find all projects with mission 'bla1'
db.projects.find({ mission: 'bla1' }, function (err, docs) {
    console.log('Documents found:', docs.length);
});

// Find by ID (auto-generated _id is a 24-char hex string)
db.projects.find({ _id: '66cb4f2a1b3c9d8e7f0a1b2c' }, function (err, docs) {
    console.log('Document:', docs[0]);
});

// Find by several IDs ($in on _id)
db.projects.find({ _id: { $in: ['66cb4f2a1b3c9d8e7f0a1b2c', '66cb4f301b3c9d8e7f0a1b3d'] } }, function (err, docs) {
    console.log('Documents:', docs);
});

// Using operators ($in, $or)
db.projects.find({
    $or: [
        { mission: 'bla1' },
        { mission: 'bla2' }
    ]
}, function (err, docs) {
    console.log('$or result:', docs);
});

// Match any of several values ($in on a field)
db.projects.find({ mission: { $in: ['bla1', 'bla2'] } }, function (err, docs) {
    console.log('$in result:', docs);
});

// Range search ($bound: [min, max], inclusive)
db.projects.find({
    timestamp: { $bound: [0, 1679322855220] }
}, function (err, docs) {
    console.log('Documents in range:', docs);
});

// Range search with $gt / $gte / $lt / $lte (combinable)
db.projects.find({
    timestamp: { $gte: 1679322855220, $lt: 1679409255220 }
}, function (err, docs) {
    console.log('Documents in half-open range:', docs);
});

// Deduplicate results by a field (unique option)
db.projects.find({ status: 'active' }, function (err, docs) {
    console.log('One document per mission:', docs);
}, { unique: 'mission' });
```

> **Note:** a field used in a query must be covered by an index. Indexes are
> created automatically from the keys of inserted documents (and from the
> `init` schema), so querying by a field that has never been written will
> throw an error.

#### Update

```javascript
db.projects.update(
    { _id: '66cb4f2a1b3c9d8e7f0a1b2c' }, // Query
    {
        $set: { status: 'completed' },
        $addToSet: { tags: 'important' },
        $pull: { tags: 'obsolete' }
    }, // Update
    { upsert: true }, // Options
    function (err, numReplaced, upsert, response) {
        console.log('Updated:', numReplaced);
    }
);
```

> **Note:** `update` always modifies the **first** document matching the query
> (there is no `{ multi: true }` mode). If no document matches, the query
> object itself is inserted as a new document (upsert behavior).

#### Remove

```javascript
// Remove one document
db.projects.remove({ _id: '66cb4f2a1b3c9d8e7f0a1b2c' }, {}, function (err, numRemoved) {
    console.log('Removed:', numRemoved);
});

// Remove multiple documents
db.projects.remove({ status: 'deleted' }, { multi: true }, function (err, numRemoved) {
    console.log('Multi remove:', numRemoved);
});

// Remove ALL documents (clear the whole store)
db.projects.remove({}, { multi: true }, function (err, numRemoved) {
    console.log('Store cleared');
});
```

#### Automatic fields

Every inserted document automatically gets:

* `_id` — a 24-character hex ObjectId-style identifier (unless provided);
* `timestamp` — `Date.now()` at insert time (unless provided);
* `origin` — equals `_id`, only when the option `{ origin: true }` is passed to `insert`.

```javascript
db.projects.insert({ name: 'With Origin' }, function (err, doc) {
    console.log(doc._id, doc.timestamp, doc.origin);
}, { origin: true });
```

## MongoDB-compatible API

In addition to the classic API above, AppDB ships a layer that mirrors the **Node.js `mongodb` driver** syntax (modern, Promise-based, v6 style) — including the `connect()` initialization flow:

```javascript
import { AppDBClient, ObjectId } from './dist/appdb.esm.js';

const client = new AppDBClient('MyDatabase');
await client.connect();

const users = client.db().collection('users');

await users.insertOne({ name: 'Ann', age: 30, tags: ['admin'] });
await users.insertMany([{ name: 'Bob', age: 25 }, { name: 'Cid', age: 35 }]);

const adults = await users
    .find({ age: { $gte: 18 }, $or: [{ name: 'Ann' }, { name: /^B/ }] })
    .sort({ age: -1 })
    .skip(0)
    .limit(10)
    .project({ name: 1, age: 1 })
    .toArray();

const ann = await users.findOne({ name: 'Ann' });
await users.updateOne({ name: 'Ann' }, { $inc: { age: 1 }, $push: { tags: 'owner' } });
await users.updateMany({ age: { $lt: 18 } }, { $set: { minor: true } }, { upsert: false });
await users.replaceOne({ name: 'Bob' }, { name: 'Bob', age: 26 });
await users.deleteOne({ name: 'Cid' });
await users.deleteMany({ minor: true });

await users.countDocuments({ age: { $gte: 18 } });
await users.distinct('name');
await users.findOneAndUpdate({ name: 'Ann' }, { $set: { age: 31 } }, { returnDocument: 'after' });

const report = await users.aggregate([
    { $match: { age: { $gte: 18 } } },
    { $group: { _id: '$name', total: { $sum: 1 } } },
    { $sort: { total: -1 } }
]).toArray();

await client.close();
```

**Supported surface:**

* **Client:** `new AppDBClient(dbName, options)`, `connect()`, `db(name?)`, `close()`. The first argument is the default database name (a legacy connection URL with the `appdb://` or `mongodb://` scheme is still accepted; its path is used as the database name). AppDB-specific options (`inWorker`, `buffer`, `cachelock`) are passed through to the underlying client.
* **Db:** `collection()`, `createCollection()`, `listCollections()`, `collections()`, `dropCollection()`, `dropDatabase()`.
* **Collection:** `insertOne`, `insertMany`, `find`, `findOne`, `updateOne`, `updateMany`, `replaceOne`, `deleteOne`, `deleteMany`, `findOneAndUpdate`, `findOneAndReplace`, `findOneAndDelete`, `countDocuments`, `estimatedDocumentCount`, `distinct`, `aggregate`, `drop` — with the same result shapes as the driver (`{ acknowledged, insertedId }`, `{ matchedCount, modifiedCount, upsertedId, ... }`, `{ deletedCount }`, ...).
* **Cursor:** `toArray()`, `forEach()`, `next()`, `hasNext()`, `close()`, `sort()`, `limit()`, `skip()`, `project()`, `map()`, `count()` and `for await` iteration.
* **Query operators:** `$eq $ne $gt $gte $lt $lte $in $nin $exists $regex $not $size`, top-level `$and $or $nor`, dot-notation, array containment.
* **Update operators:** `$set $unset $inc $mul $min $max $rename $currentDate $push $addToSet $pull $pop`.
* **Aggregation stages:** `$match $sort $limit $skip $project $count $unwind $addFields/$set $unset $group` (`$sum $avg $min $max $first $last $push`), `$lookup`.
* **`ObjectId`:** `new ObjectId(id?)`, `toString()`, `toHexString()`, `equals()`, `getTimestamp()`, `ObjectId.isValid()`.

Both APIs operate on the same IndexedDB databases and stores: data written via `AppDBClient` is readable via the classic API and vice versa.

**Known differences from the real driver:**

* `_id` values are stored as 24-char hex strings (the native AppDB format); `ObjectId` instances in queries and inserts are normalized to strings, and `insertedId` is returned as an `ObjectId` instance.
* Collections are created lazily on the first write; querying a missing collection returns empty results instead of failing.
* Transactions, sessions and change streams are not supported (not applicable to IndexedDB).
* Methods are Promise-only, like the modern driver (no callback forms).

## Low-level API

If you don't need the ORM-like interface, you can use direct IndexedDB methods:

* `AppDB.setItem(dbName, storeName, object, callback)`
* `AppDB.setItems(dbName, storeName, objects, callback)`
* `AppDB.getItem(dbName, storeName, id, callback)`
* `AppDB.getItems(dbName, storeName, queryObject, callback)`
* `AppDB.deleteItem(dbName, storeName, id, callback)`

```javascript
AppDB.setItem('MyDatabase', 'projects', { name: 'Direct Insert' }, function (err, result) {
    console.log('Saved:', result);
});

// Get the latest document (by timestamp) of a store: pass null instead of an id
AppDB.getItem('MyDatabase', 'projects', null, function (err, doc) {
    console.log('Latest document:', doc);
});
```

## Web Workers Support

AppDB supports running database operations inside a Web Worker to prevent blocking the main thread (UI).

```javascript
// Initialize in Worker mode
const AppDB = new AppDBClient(true, [], []); // true = use Worker

// The rest of the API remains the same
const db = AppDB.init('MyDatabase', { ... }, callback);
```

When using a Worker, all requests are passed asynchronously, which is particularly useful when processing large datasets or complex filtering.

## Supported Query Operators

The library supports several operators for flexible filtering:

* **Logical:** `$or`, `$in`
* **Update:** `$set`, `$addToSet`, `$pull`
* **Ranges:** `$bound` (array `[min, max]`), `$gt`, `$lt`, `$gte`, `$lte`
* **Uniqueness:** Option `{ unique: ['fieldName'] }` in the `find` method to deduplicate results.

## Caching & Buffering

### Caching

AppDB has a built-in mechanism to cache query results in memory.

* The cache automatically updates upon insert, update, or delete operations.
* Caching can be disabled for specific stores via the `cachelock` parameter in the constructor.

```javascript
// Disable cache for 'logs' store
const AppDB = new AppDBClient(false, [], ['logs']);
```

### Buffering

Stores listed in the `buffer` constructor parameter get every write
**duplicated into a special `buffer` store** (in the same database). This is
useful as a write journal or change log for further processing/synchronization.

* Configure via the `buffer` parameter in the constructor.
* A single write can skip the duplication with the option `{ bufferlock: true }`.

```javascript
// Duplicate all writes to the 'events' store into the 'buffer' store
const AppDB = new AppDBClient(false, ['events'], []);
```

## Promises Support

All methods support Promises if a callback is not provided. Promise-based calls always bypass the cache and return fresh data directly from IndexedDB (callback-based calls may serve cached results first).

```javascript
db.projects.insert({ name: 'Promise Project' })
    .then(({ error, result }) => {
        if (error) throw error;
        console.log('Inserted:', result);
    })
    .catch(console.error);

// With async/await
const { error, result: docs } = await db.projects.find({ mission: 'bla1' });

// update and remove resolve with the number of affected documents
const { result: numReplaced } = await db.projects.update(
    { _id: '66cb4f2a1b3c9d8e7f0a1b2c' },
    { $set: { status: 'completed' } }
);

const { result: numRemoved } = await db.projects.remove({ status: 'deleted' }, { multi: true });
```

## Documentation

The full API is documented with JSDoc comments directly in `src/index.js`. To generate the documentation:

```bash
npm run docs       # Markdown: docs/API.md
npm run docs:html  # HTML site: docs/html/index.html
```

## License

MIT

---

*Note: This library is a wrapper over IndexedDB and is intended for use in modern browsers.*
