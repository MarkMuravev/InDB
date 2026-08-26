// Type definitions for AppDB
// Project: AppDB - IndexedDB wrapper with NeDB-style API
// Definitions by: AppDB Team

interface AppDBOptions {
    bufferlock?: boolean;
    updatelock?: boolean;
    origin?: boolean;
}

interface AppDBQueryOptions {
    unique?: string | string[];
}

interface AppDBUpdateOptions {
    upsert?: boolean;
}

interface AppDBRemoveOptions {
    multi?: boolean;
}

interface AppDBError {
    name: string;
    message: string;
}

interface AppDBResult<T = any> {
    error: AppDBError | null;
    result: T;
}

type AppDBCallback<T = any> = (error: AppDBError | null, result: T) => void;

type AppDBUpdateCallback = (
    error: AppDBError | null,
    numReplaced: number,
    upsert: boolean,
    response: any
) => void;

type AppDBRemoveCallback = (
    error: AppDBError | null,
    numRemoved: number,
    result: any
) => void;

type AppDBInitCallback = (
    error: AppDBError | null,
    database: IDBDatabase | null,
    upgrade: number | undefined,
    isWorker: boolean
) => void;

// Query Operators
interface AppDBQueryOperators {
    $in?: any[];
    $bound?: [any, any];
    $gt?: any;
    $lt?: any;
    $gte?: any;
    $lte?: any;
    $or?: AppDBQueryObject[];
}

interface AppDBQueryObject {
    [key: string]: any | AppDBQueryOperators;
    _id?: string | AppDBQueryOperators;
}

// Update Operators
interface AppDBUpdateObject {
    $set?: { [key: string]: any };
    $addToSet?: { [key: string]: any };
    $pull?: { [key: string]: any };
}

// Document interface
interface AppDBDocument {
    _id?: string;
    timestamp?: number;
    origin?: string;
    [key: string]: any;
}

// Store methods interface
interface AppDBStore<T extends AppDBDocument = AppDBDocument> {
    /**
     * Insert a new document into the store
     */
    insert(object: T, callback?: AppDBCallback<T>): Promise<AppDBResult<T>>;
    insert(object: T, callback: AppDBCallback<T>, options?: AppDBOptions): void;

    /**
     * Find documents matching the query
     */
    find(object: AppDBQueryObject, callback?: AppDBCallback<T[]>): Promise<AppDBResult<T[]>>;
    find(object: AppDBQueryObject, callback: AppDBCallback<T[]>, options?: AppDBQueryOptions): void;

    /**
     * Update documents matching the query
     */
    update(
        query: AppDBQueryObject,
        updateObject: AppDBUpdateObject,
        options?: AppDBUpdateOptions,
        callback?: AppDBUpdateCallback
    ): Promise<AppDBResult<number>>;

    /**
     * Remove documents matching the query
     */
    remove(query: AppDBQueryObject, options?: AppDBRemoveOptions, callback?: AppDBRemoveCallback): Promise<AppDBResult<number>>;
}

// Database stores map
interface AppDBStoresMap {
    [storeName: string]: string[];
}

// Main AppDB Client interface
interface AppDBClientInstance {
    /**
     * Initialize the database with stores and indexes
     */
    init<T extends AppDBStoresMap>(
        dbName: string,
        stores: T,
        callback: AppDBInitCallback
    ): { [K in keyof T]: AppDBStore };

    /**
     * Insert or update a single item
     */
    setItem<T = any>(
        dbName: string,
        storeName: string,
        object: T,
        callback?: AppDBCallback<T>,
        options?: AppDBOptions
    ): Promise<AppDBResult<T>>;

    /**
     * Insert or update multiple items
     */
    setItems<T = any>(
        dbName: string,
        storeName: string,
        objects: T[],
        callback?: AppDBCallback<T[]>,
        options?: AppDBOptions
    ): Promise<AppDBResult<T[]>>;

    /**
     * Get a single item by ID
     */
    getItem<T = any>(
        dbName: string,
        storeName: string,
        id: string | null,
        callback?: AppDBCallback<T>
    ): Promise<AppDBResult<T>>;

    /**
     * Get multiple items matching the query
     */
    getItems<T = any>(
        dbName: string,
        storeName: string,
        object: AppDBQueryObject,
        callback?: AppDBCallback<T[]>,
        options?: AppDBQueryOptions
    ): Promise<AppDBResult<T[]>>;

    /**
     * Delete an item by ID
     */
    deleteItem(
        dbName: string,
        storeName: string,
        id: string,
        callback?: AppDBCallback<string>
    ): Promise<AppDBResult<string>>;
}

// Constructor type
interface AppDBClientConstructor {
    new(inWorker?: boolean, buffer?: string[], cachelock?: string[]): AppDBClientInstance;
}

// Default export: the classic AppDB client factory
declare const appdb: AppDBClientConstructor;


// ---------------------------------------------------------------------------
// MongoDB-compatible API
// ---------------------------------------------------------------------------

/**
 * Minimal MongoDB-compatible ObjectId. Stored internally as a 24-char hex
 * string (the native AppDB `_id` format); comparisons are done by value.
 */
declare class ObjectId {
    constructor(id?: string | ObjectId);
    toString(): string;
    toHexString(): string;
    toJSON(): string;
    equals(other: ObjectId | string | null | undefined): boolean;
    getTimestamp(): Date;
    static isValid(id: any): boolean;
}

/** MongoDB-style filter (exact match, dot-notation, query operators). */
type Filter<T = any> = {
    [K in keyof T]?: any;
} & {
    [key: string]: any;
};

/** MongoDB-style update document with atomic operators. */
interface UpdateFilter<T = any> {
    $set?: { [key: string]: any };
    $unset?: { [key: string]: any };
    $inc?: { [key: string]: number };
    $mul?: { [key: string]: number };
    $min?: { [key: string]: any };
    $max?: { [key: string]: any };
    $rename?: { [key: string]: string };
    $currentDate?: { [key: string]: any };
    $push?: { [key: string]: any };
    $addToSet?: { [key: string]: any };
    $pull?: { [key: string]: any };
    $pop?: { [key: string]: 1 | -1 };
}

/** Sort specification: field -> 1 (ascending) or -1 (descending). */
type SortSpec = { [key: string]: 1 | -1 };

/** Projection specification: field -> 1/true (include) or 0/false (exclude). */
type Projection = { [key: string]: 0 | 1 | boolean | any };

interface AppDBClientOptions {
    /** Run database operations inside a Web Worker (browser only). */
    inWorker?: boolean;
    /** Stores whose writes are duplicated into the special `buffer` store. */
    buffer?: string[];
    /** Stores for which the in-memory cache is permanently disabled. */
    cachelock?: string[];
    [key: string]: any;
}

interface FindOptions {
    sort?: SortSpec;
    limit?: number;
    skip?: number;
    projection?: Projection;
}

interface UpdateOptions {
    upsert?: boolean;
}

interface FindOneAndOptions extends UpdateOptions {
    returnDocument?: 'before' | 'after';
    projection?: Projection;
}

interface InsertOneResult<T = any> {
    acknowledged: boolean;
    insertedId: T;
}

interface InsertManyResult<T = any> {
    acknowledged: boolean;
    insertedCount: number;
    insertedIds: { [index: number]: T };
}

interface UpdateResult<T = any> {
    acknowledged: boolean;
    matchedCount: number;
    modifiedCount: number;
    upsertedId: T | null;
    upsertedCount: number;
}

interface DeleteResult {
    acknowledged: boolean;
    deletedCount: number;
}

interface CollectionInfo {
    name: string;
    type: 'collection';
}

/** Cursor over query results (lazy execution, driver-style surface). */
declare class FindCursor<T = any> {
    sort(spec: SortSpec): this;
    limit(value: number): this;
    skip(value: number): this;
    project(spec: Projection): this;
    map<U>(fn: (doc: T) => U): FindCursor<U>;
    toArray(): Promise<T[]>;
    next(): Promise<T | null>;
    hasNext(): Promise<boolean>;
    forEach(fn: (doc: T) => void | Promise<void>): Promise<void>;
    count(): Promise<number>;
    close(): Promise<void>;
    [Symbol.asyncIterator](): AsyncGenerator<T, void, unknown>;
}

/** Cursor over aggregation pipeline results. */
declare class AggregationCursor<T = any> extends FindCursor<T> {
}

/** A MongoDB-style collection handle. */
declare class Collection<T extends AppDBDocument = AppDBDocument> {
    readonly collectionName: string;
    readonly dbName: string;

    insertOne(doc: T, options?: object): Promise<InsertOneResult>;
    insertMany(docs: T[], options?: object): Promise<InsertManyResult>;
    find(filter?: Filter<T>, options?: FindOptions): FindCursor<T>;
    findOne(filter?: Filter<T>, options?: FindOptions): Promise<T | null>;
    updateOne(filter: Filter<T>, update: UpdateFilter<T>, options?: UpdateOptions): Promise<UpdateResult>;
    updateMany(filter: Filter<T>, update: UpdateFilter<T>, options?: UpdateOptions): Promise<UpdateResult>;
    replaceOne(filter: Filter<T>, replacement: T, options?: UpdateOptions): Promise<UpdateResult>;
    deleteOne(filter: Filter<T>, options?: object): Promise<DeleteResult>;
    deleteMany(filter: Filter<T>, options?: object): Promise<DeleteResult>;
    findOneAndUpdate(filter: Filter<T>, update: UpdateFilter<T>, options?: FindOneAndOptions): Promise<T | null>;
    findOneAndReplace(filter: Filter<T>, replacement: T, options?: FindOneAndOptions): Promise<T | null>;
    findOneAndDelete(filter: Filter<T>, options?: { projection?: Projection }): Promise<T | null>;
    countDocuments(filter?: Filter<T>, options?: { skip?: number; limit?: number }): Promise<number>;
    estimatedDocumentCount(options?: object): Promise<number>;
    distinct(field: string, filter?: Filter<T>): Promise<any[]>;
    aggregate<R = any>(pipeline?: object[], options?: object): AggregationCursor<R>;
    drop(options?: object): Promise<boolean>;
}

/** A MongoDB-style database handle. */
declare class Db {
    readonly databaseName: string;

    collection<T extends AppDBDocument = AppDBDocument>(name: string, options?: object): Collection<T>;
    createCollection<T extends AppDBDocument = AppDBDocument>(name: string, options?: object): Promise<Collection<T>>;
    listCollections(filter?: Filter<CollectionInfo>, options?: object): FindCursor<CollectionInfo>;
    collections(options?: object): Promise<Collection[]>;
    dropCollection(name: string, options?: object): Promise<boolean>;
    dropDatabase(options?: object): Promise<boolean>;
}

/**
 * MongoDB-driver-compatible client. Construct with a database name (a
 * legacy connection URL with the database name in its path is still
 * accepted), call `connect()`, then `db(name).collection(name)`.
 */
declare class AppDBClient {
    constructor(dbName?: string, options?: AppDBClientOptions);
    connect(): Promise<AppDBClient>;
    db(name?: string): Db;
    close(): Promise<void>;
}

// Global declaration for script tag usage
declare global {
    interface Window {
        AppDBClient: AppDBClientConstructor;
        ObjectId: typeof ObjectId;
    }
}

export { AggregationCursor, AppDBClient, Collection, Db, FindCursor, ObjectId, appdb as default };
export type { AppDBCallback, AppDBClientConstructor, AppDBClientInstance, AppDBClientOptions, AppDBDocument, AppDBError, AppDBInitCallback, AppDBOptions, AppDBQueryObject, AppDBQueryOperators, AppDBQueryOptions, AppDBRemoveCallback, AppDBRemoveOptions, AppDBResult, AppDBStore, AppDBStoresMap, AppDBUpdateCallback, AppDBUpdateObject, AppDBUpdateOptions, CollectionInfo, DeleteResult, Filter, FindOneAndOptions, FindOptions, InsertManyResult, InsertOneResult, Projection, SortSpec, UpdateFilter, UpdateOptions, UpdateResult };
