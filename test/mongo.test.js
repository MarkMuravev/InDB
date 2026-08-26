import 'fake-indexeddb/auto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import AppDB, { AppDBClient, ObjectId } from '../src/index.js';

// ---------------------------------------------------------------------------
// Backward compatibility: the classic AppDB API must work unchanged
// ---------------------------------------------------------------------------

test('classic API: init + insert/find/update/remove', async () => {
    const appdb = new AppDB(false, [], []);
    let db;
    await new Promise((resolve, reject) => {
        db = appdb.init('classic-orm', { projects: ['mission', 'timestamp'] }, (error) => error ? reject(error) : resolve());
    });

    const inserted = await db.projects.insert({ mission: 'm1', project: 'p1' });
    assert.equal(inserted.error, null);
    assert.ok(inserted.result._id);
    assert.ok(inserted.result.timestamp);

    const found = await db.projects.find({ mission: 'm1' });
    assert.equal(found.error, null);
    assert.equal(found.result.length, 1);
    assert.equal(found.result[0].project, 'p1');

    const updated = await db.projects.update({ mission: 'm1' }, { $set: { project: 'p2' } });
    assert.equal(updated.error, null);
    assert.equal(updated.result, 1);

    const afterUpdate = await db.projects.find({ _id: inserted.result._id });
    assert.equal(afterUpdate.result[0].project, 'p2');

    const removed = await db.projects.remove({ _id: inserted.result._id });
    assert.equal(removed.error, null);
    assert.equal(removed.result, 1);

    const afterRemove = await db.projects.find({ mission: 'm1' });
    assert.equal(afterRemove.result.length, 0);
});

test('classic API: setItem/getItem/getItems/deleteItem', async () => {
    const appdb = new AppDB(false, [], []);

    const saved = await appdb.setItem('classic-low', 'items', { name: 'a', value: 1 });
    assert.equal(saved.error, null);
    assert.ok(saved.result._id);

    const got = await appdb.getItem('classic-low', 'items', saved.result._id);
    assert.equal(got.error, null);
    assert.equal(got.result.name, 'a');

    const listed = await appdb.getItems('classic-low', 'items', { name: 'a' });
    assert.equal(listed.error, null);
    assert.equal(listed.result.length, 1);

    const deleted = await appdb.deleteItem('classic-low', 'items', saved.result._id);
    assert.equal(deleted.error, null);
    assert.equal(deleted.result, saved.result._id);
});

// ---------------------------------------------------------------------------
// MongoDB-compatible API
// ---------------------------------------------------------------------------

test('AppDBClient: connect/db/collection/close', async () => {
    const client = new AppDBClient('mongo-lifecycle');
    const connected = await client.connect();
    assert.equal(connected, client);

    const db = client.db();
    assert.equal(db.databaseName, 'mongo-lifecycle');
    assert.equal(client.db(), db, 'db() is cached');
    assert.equal(db.collection('users'), db.collection('users'), 'collection() is cached');

    const legacy = new AppDBClient('appdb://localhost/mongo-legacy');
    assert.equal(legacy.db().databaseName, 'mongo-legacy', 'legacy connection URL still works');

    await client.close();
    assert.throws(() => new AppDBClient('appdb://localhost').db(), /No database name/);
});

test('insertOne/insertMany: insertedId, generated ObjectId, duplicate _id error', async () => {
    const client = await new AppDBClient('mongo-insert').connect();
    const users = client.db().collection('users');

    const one = await users.insertOne({ name: 'Ann' });
    assert.equal(one.acknowledged, true);
    assert.ok(one.insertedId instanceof ObjectId);

    const many = await users.insertMany([{ name: 'Bob' }, { name: 'Cid', _id: 'custom-id' }]);
    assert.equal(many.acknowledged, true);
    assert.equal(many.insertedCount, 2);
    assert.ok(many.insertedIds[0] instanceof ObjectId);
    assert.equal(many.insertedIds[1], 'custom-id');

    await assert.rejects(
        users.insertOne({ _id: 'custom-id', name: 'duplicate' }),
        (error) => error.code === 11000
    );
    await assert.rejects(users.insertMany([]), /non-empty/);

    await client.close();
});

test('find: operators, dot-notation, arrays, regex; cursor sort/limit/skip/project', async () => {
    const client = await new AppDBClient('mongo-find').connect();
    const items = client.db().collection('items');
    await items.insertMany([
        { name: 'apple', price: 10, tags: ['fruit', 'red'], meta: { origin: 'us' } },
        { name: 'banana', price: 20, tags: ['fruit', 'yellow'], meta: { origin: 'ec' } },
        { name: 'carrot', price: 30, tags: ['vegetable'], meta: { origin: 'us' } },
        { name: 'donut', price: 40, tags: ['sweet'], meta: { origin: 'us' } }
    ]);

    assert.equal((await items.find({ price: { $gte: 20, $lt: 40 } }).toArray()).length, 2);
    assert.equal((await items.find({ price: { $in: [10, 40] } }).toArray()).length, 2);
    assert.equal((await items.find({ price: { $nin: [10, 40] } }).toArray()).length, 2);
    assert.equal((await items.find({ $or: [{ price: 10 }, { price: 40 }] }).toArray()).length, 2);
    assert.equal((await items.find({ $and: [{ price: { $gte: 20 } }, { price: { $lte: 30 } }] }).toArray()).length, 2);
    assert.equal((await items.find({ tags: 'fruit' }).toArray()).length, 2, 'array containment');
    assert.equal((await items.find({ 'meta.origin': 'us' }).toArray()).length, 3, 'dot-notation');
    assert.equal((await items.find({ name: /^[ac]/ }).toArray()).length, 2, 'regex');
    assert.equal((await items.find({ name: { $regex: 'an' } }).toArray()).length, 1, '$regex');
    assert.equal((await items.find({ price: { $not: { $gte: 20 } } }).toArray()).length, 1, '$not');
    assert.equal((await items.find({ missing: { $exists: false } }).toArray()).length, 4, '$exists');
    assert.equal((await items.find({}).toArray()).length, 4);

    const page = await items.find({}).sort({ price: -1 }).skip(1).limit(2).toArray();
    assert.deepEqual(page.map((doc) => doc.name), ['carrot', 'banana']);

    const projected = await items.find({ name: 'apple' }).project({ name: 1, _id: 0 }).toArray();
    assert.deepEqual(projected, [{ name: 'apple' }]);

    const excluded = await items.find({ name: 'apple' }).project({ meta: 0, tags: 0 }).toArray();
    assert.equal(excluded[0].meta, undefined);
    assert.equal(excluded[0].tags, undefined);
    assert.equal(excluded[0].price, 10);

    const iterated = [];
    await items.find({ price: { $lt: 15 } }).forEach((doc) => iterated.push(doc.name));
    assert.deepEqual(iterated, ['apple']);

    const cursor = items.find({}).sort({ price: 1 });
    assert.equal((await cursor.next()).name, 'apple');
    assert.equal(await cursor.hasNext(), true);

    const generated = [];
    for await (const doc of items.find({}).sort({ price: -1 })) generated.push(doc.name);
    assert.deepEqual(generated, ['donut', 'carrot', 'banana', 'apple']);

    await client.close();
});

test('findOne returns document or null', async () => {
    const client = await new AppDBClient('mongo-findone').connect();
    const items = client.db().collection('items');
    await items.insertOne({ name: 'solo', value: 42 });

    const found = await items.findOne({ name: 'solo' });
    assert.equal(found.value, 42);
    assert.equal(await items.findOne({ name: 'nope' }), null);

    await client.close();
});

test('updateOne/updateMany: operators and upsert', async () => {
    const client = await new AppDBClient('mongo-update').connect();
    const items = client.db().collection('items');
    await items.insertMany([
        { name: 'a', group: 'x', count: 1, tags: ['t1'] },
        { name: 'b', group: 'x', count: 5, tags: ['t1', 't2'] }
    ]);

    const one = await items.updateOne({ name: 'a' }, { $inc: { count: 4 }, $set: { 'meta.flag': true } });
    assert.equal(one.matchedCount, 1);
    assert.equal(one.modifiedCount, 1);
    assert.equal(one.upsertedCount, 0);
    assert.equal((await items.findOne({ name: 'a' })).count, 5);
    assert.equal((await items.findOne({ name: 'a' })).meta.flag, true);

    const many = await items.updateMany({ group: 'x' }, { $set: { marked: 'yes' } });
    assert.equal(many.matchedCount, 2);
    assert.equal(many.modifiedCount, 2);

    await items.updateOne({ name: 'b' }, { $push: { tags: 't3' }, $addToSet: { tags: 't1' } });
    assert.deepEqual((await items.findOne({ name: 'b' })).tags, ['t1', 't2', 't3']);

    await items.updateOne({ name: 'b' }, { $pull: { tags: 't2' }, $unset: { marked: '' }, $rename: { count: 'total' } });
    const b = await items.findOne({ name: 'b' });
    assert.deepEqual(b.tags, ['t1', 't3']);
    assert.equal(b.marked, undefined);
    assert.equal(b.total, 5);

    await assert.rejects(items.updateOne({ name: 'a' }, { count: 1 }), /atomic operators/);

    const upserted = await items.updateOne({ name: 'new' }, { $set: { count: 1 } }, { upsert: true });
    assert.equal(upserted.matchedCount, 0);
    assert.equal(upserted.upsertedCount, 1);
    assert.ok(upserted.upsertedId instanceof ObjectId);
    assert.equal((await items.findOne({ name: 'new' })).count, 1);

    await client.close();
});

test('replaceOne', async () => {
    const client = await new AppDBClient('mongo-replace').connect();
    const items = client.db().collection('items');
    const inserted = await items.insertOne({ name: 'old', value: 1 });

    const result = await items.replaceOne({ _id: inserted.insertedId }, { name: 'new' });
    assert.equal(result.matchedCount, 1);
    assert.equal(result.modifiedCount, 1);

    const doc = await items.findOne({ _id: inserted.insertedId });
    assert.equal(doc.name, 'new');
    assert.equal(doc.value, undefined, 'replacement drops old fields');
    assert.equal(doc._id, String(inserted.insertedId), '_id preserved');

    await assert.rejects(items.replaceOne({ name: 'new' }, { $set: { a: 1 } }), /must not contain atomic/);

    const upsert = await items.replaceOne({ name: 'ghost' }, { name: 'ghost', v: 9 }, { upsert: true });
    assert.equal(upsert.upsertedCount, 1);
    assert.equal((await items.findOne({ name: 'ghost' })).v, 9);

    await client.close();
});

test('deleteOne/deleteMany', async () => {
    const client = await new AppDBClient('mongo-delete').connect();
    const items = client.db().collection('items');
    await items.insertMany([{ k: 1 }, { k: 2 }, { k: 2 }, { k: 3 }]);

    const one = await items.deleteOne({ k: 2 });
    assert.equal(one.acknowledged, true);
    assert.equal(one.deletedCount, 1);
    assert.equal(await items.countDocuments({ k: 2 }), 1);

    const many = await items.deleteMany({ k: 2 });
    assert.equal(many.deletedCount, 1);
    assert.equal(await items.countDocuments({}), 2);

    assert.equal((await items.deleteOne({ k: 999 })).deletedCount, 0);

    await client.close();
});

test('countDocuments/estimatedDocumentCount/distinct', async () => {
    const client = await new AppDBClient('mongo-count').connect();
    const items = client.db().collection('items');
    await items.insertMany([
        { color: 'red', size: 's' },
        { color: 'red', size: 'm' },
        { color: 'blue', size: 'm' }
    ]);

    assert.equal(await items.countDocuments(), 3);
    assert.equal(await items.countDocuments({ color: 'red' }), 2);
    assert.equal(await items.countDocuments({}, { limit: 2 }), 2);
    assert.equal(await items.estimatedDocumentCount(), 3);
    assert.deepEqual((await items.distinct('color')).sort(), ['blue', 'red']);
    assert.deepEqual(await items.distinct('size', { color: 'red' }), ['s', 'm']);

    await client.close();
});

test('findOneAndUpdate/findOneAndReplace/findOneAndDelete', async () => {
    const client = await new AppDBClient('mongo-f1').connect();
    const items = client.db().collection('items');
    await items.insertOne({ name: 'target', count: 1 });

    const before = await items.findOneAndUpdate({ name: 'target' }, { $inc: { count: 1 } });
    assert.equal(before.count, 1, 'default returns the document before the update');

    const after = await items.findOneAndUpdate({ name: 'target' }, { $inc: { count: 1 } }, { returnDocument: 'after' });
    assert.equal(after.count, 3);

    const replaced = await items.findOneAndReplace({ name: 'target' }, { name: 'target2' }, { returnDocument: 'after' });
    assert.equal(replaced.name, 'target2');
    assert.equal(replaced.count, undefined);

    const upsert = await items.findOneAndUpdate({ name: 'ghost' }, { $set: { v: 1 } }, { upsert: true, returnDocument: 'after' });
    assert.equal(upsert.name, 'ghost');

    const deleted = await items.findOneAndDelete({ name: 'target2' });
    assert.equal(deleted.name, 'target2');
    assert.equal(await items.findOne({ name: 'target2' }), null);
    assert.equal(await items.findOneAndDelete({ name: 'missing' }), null);

    await client.close();
});

test('aggregate: $match/$group/$sort/$limit/$project/$count/$unwind/$lookup', async () => {
    const client = await new AppDBClient('mongo-agg').connect();
    const db = client.db();
    const orders = db.collection('orders');
    await orders.insertMany([
        { customer: 'a', status: 'done', total: 10, lines: ['x', 'y'] },
        { customer: 'b', status: 'done', total: 20, lines: ['z'] },
        { customer: 'a', status: 'open', total: 5, lines: [] }
    ]);

    const grouped = await orders.aggregate([
        { $match: { status: 'done' } },
        { $group: { _id: '$customer', sum: { $sum: '$total' }, n: { $sum: 1 } } },
        { $sort: { sum: -1 } }
    ]).toArray();
    assert.deepEqual(grouped, [
        { _id: 'b', sum: 20, n: 1 },
        { _id: 'a', sum: 10, n: 1 }
    ]);

    const limited = await orders.aggregate([{ $sort: { total: -1 } }, { $limit: 1 }]).toArray();
    assert.equal(limited[0].total, 20);

    const counted = await orders.aggregate([{ $match: { status: 'done' } }, { $count: 'n' }]).toArray();
    assert.deepEqual(counted, [{ n: 2 }]);

    const unwound = await orders.aggregate([{ $unwind: '$lines' }, { $count: 'n' }]).toArray();
    assert.deepEqual(unwound, [{ n: 3 }]);

    const projected = await orders.aggregate([{ $project: { customer: 1, _id: 0 } }, { $sort: { customer: 1 } }]).toArray();
    assert.deepEqual(projected, [{ customer: 'a' }, { customer: 'a' }, { customer: 'b' }]);

    await db.collection('customers').insertMany([{ name: 'a', tier: 'gold' }, { name: 'b', tier: 'silver' }]);
    const joined = await orders.aggregate([
        { $match: { status: 'done', customer: 'a' } },
        { $lookup: { from: 'customers', localField: 'customer', foreignField: 'name', as: 'cust' } }
    ]).toArray();
    assert.equal(joined[0].cust[0].tier, 'gold');

    await assert.rejects(orders.aggregate([{ $bogus: {} }]).toArray(), /Unsupported aggregation stage/);

    await client.close();
});

test('drop, listCollections, dropCollection', async () => {
    const client = await new AppDBClient('mongo-drop').connect();
    const db = client.db();
    await db.collection('one').insertOne({ a: 1 });
    await db.collection('two').insertOne({ b: 2 });

    const names = (await db.listCollections().toArray()).map((info) => info.name).sort();
    assert.deepEqual(names, ['one', 'two']);

    assert.equal(await db.collection('one').drop(), true);
    assert.equal(await db.collection('one').countDocuments({}), 0);

    assert.equal(await db.dropCollection('two'), true);
    assert.equal(await db.collection('two').countDocuments({}), 0);

    await client.close();
});

test('find on a missing collection returns empty results', async () => {
    const client = await new AppDBClient('mongo-empty').connect();
    const items = client.db().collection('ghost');
    assert.deepEqual(await items.find({ a: 1 }).toArray(), []);
    assert.equal(await items.findOne({}), null);
    assert.equal(await items.countDocuments({}), 0);
    assert.equal((await items.deleteMany({})).deletedCount, 0);
    await client.close();
});

test('ObjectId: generation, validation, equality, queries by ObjectId', async () => {
    const id = new ObjectId();
    assert.match(id.toString(), /^[0-9a-f]{24}$/);
    assert.equal(ObjectId.isValid(id), true);
    assert.equal(ObjectId.isValid(id.toString()), true);
    assert.equal(ObjectId.isValid('nope'), false);
    assert.equal(id.equals(id.toString()), true);
    assert.equal(id.equals(new ObjectId()), false);
    assert.ok(id.getTimestamp() instanceof Date);
    assert.throws(() => new ObjectId('bad'), /24 hex/);

    const client = await new AppDBClient('mongo-oid').connect();
    const items = client.db().collection('items');
    await items.insertOne({ _id: id, name: 'oid-doc' });

    const byObjectId = await items.findOne({ _id: id });
    assert.equal(byObjectId.name, 'oid-doc');
    const byString = await items.findOne({ _id: id.toString() });
    assert.equal(byString.name, 'oid-doc');

    await client.close();
});

// ---------------------------------------------------------------------------
// Interop: both APIs work on the same database/store
// ---------------------------------------------------------------------------

test('interop: Mongo API and classic API share the same data', async () => {
    const dbName = 'interop-db';

    const appdb = new AppDB(false, [], []);
    let classic;
    await new Promise((resolve, reject) => {
        classic = appdb.init(dbName, { items: ['name', 'timestamp'] }, (error) => error ? reject(error) : resolve());
    });
    await classic.items.insert({ name: 'classic-doc', value: 1 });

    const client = await new AppDBClient(dbName).connect();
    const items = client.db().collection('items');

    const seenByMongo = await items.find({ name: 'classic-doc' }).toArray();
    assert.equal(seenByMongo.length, 1, 'Mongo API reads data written by the classic API');

    await items.insertOne({ name: 'mongo-doc', value: 2 });
    const seenByClassic = await appdb.getItems(dbName, 'items', { name: 'mongo-doc' });
    assert.equal(seenByClassic.error, null);
    assert.equal(seenByClassic.result.length, 1, 'classic API reads data written by the Mongo API');
    assert.equal(seenByClassic.result[0].value, 2);

    await client.close();
});
