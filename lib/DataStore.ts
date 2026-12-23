/**
 * @module DataStore
 * This module contains the DataStore class, which is a general purpose, sync and async persistent database for JSON-serializable data - [see the documentation for more info](https://github.com/Sv443-Network/CoreUtils/blob/main/docs.md#class-datastore)
 */

import { DataLoadError, DatedError, MigrationError } from "./Errors.ts";
import type { DataStoreEngine, DataStoreEngineDSOptions } from "./DataStoreEngine.ts";
import type { LooseUnion, Prettify, SerializableVal } from "./types.ts";
import { compress, decompress } from "./crypto.ts";
import { NanoEmitter, type NanoEmitterOptions } from "./NanoEmitter.ts";

//#region types

/** Function that takes the data in the old format and returns the data in the new format. Also supports an asynchronous migration. */
type MigrationFunc = (oldData: any) => any | Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Dictionary of format version numbers and the function that migrates to them from the previous whole integer */
export type DataMigrationsDict = Record<number, MigrationFunc>;

/** Tuple of a compression format identifier and a function to use to encode the data */
export type EncodeTuple = [format: LooseUnion<CompressionFormat> | null, encode: (data: string) => string | Promise<string>];
/** Tuple of a compression format identifier and a function to use to decode the data */
export type DecodeTuple = [format: LooseUnion<CompressionFormat> | null, decode: (data: string) => string | Promise<string>];

/** Options for the DataStore instance */
export type DataStoreOptions<TData extends DataStoreData, TMemCache extends boolean = true> = Prettify<
  & {
    /**
     * A unique internal ID for this data store.  
     * To avoid conflicts with other scripts, it is recommended to use a prefix that is unique to your script.  
     * If you want to change the ID, you should make use of the {@linkcode DataStore.migrateId()} method.
     */
    id: string;
    /**
     * The default data object to use if no data is saved in persistent storage yet.  
     * Until the data is loaded from persistent storage with {@linkcode DataStore.loadData()}, this will be the data returned by {@linkcode DataStore.getData()}.  
     *   
     * - ⚠️ This has to be an object that can be serialized to JSON using `JSON.stringify()`, so no functions or circular references are allowed, they will cause unexpected behavior.  
     */
    defaultData: TData;
    /**
     * An incremental, whole integer version number of the current format of data.  
     * If the format of the data is changed in any way, this number should be incremented, in which case all necessary functions of the migrations dictionary will be run consecutively.  
     *   
     * - ⚠️ Never decrement this number and optimally don't skip any numbers either!
     */
    formatVersion: number;
    /**
     * The engine middleware to use for persistent storage.  
     * Create an instance of {@linkcode FileStorageEngine} (Node.js), {@linkcode BrowserStorageEngine} (DOM) or your own engine class that extends {@linkcode DataStoreEngine} and pass it here.  
     *   
     * - ⚠️ Don't reuse the same engine instance for multiple DataStores, unless it explicitly supports it!
     */
    engine: (() => DataStoreEngine) | DataStoreEngine;
    /**
     * A dictionary of functions that can be used to migrate data from older versions to newer ones.  
     * The keys of the dictionary should be the format version that the functions can migrate to, from the previous whole integer value.  
     * The values should be functions that take the data in the old format and return the data in the new format.  
     * The functions will be run in order from the oldest (smallest number) to the newest (biggest number) version.  
     * If the current format version is not in the dictionary, no migrations will be run.
     */
    migrations?: DataMigrationsDict;
    /**
     * If an ID or multiple IDs are passed here, the data will be migrated from the old ID(s) to the current ID.  
     * This will happen once per page load, when {@linkcode DataStore.loadData()} is called.  
     * All future calls to {@linkcode DataStore.loadData()} in the session will not check for the old ID(s) anymore.  
     * To migrate IDs manually, use the method {@linkcode DataStore.migrateId()} instead.
     */
    migrateIds?: string | string[];
    /**
     * Whether to keep a copy of the data in memory for synchronous read access. Defaults to `true`.  
     *   
     * - ⚠️ If turned off, {@linkcode DataStore.getData()} will be unavailable at the type level and only {@linkcode DataStore.loadData()} can be used to access the data.  
     *   This may be useful if multiple sources are modifying the data, or the data is very large and you want to save memory, but it will make accessing the data slower, especially when combined with compression.
     */
    memoryCache?: TMemCache;
    /**
     * Allows overriding the default prefix (`__ds-`) that is prepended to all keys used for persistent storage.  
     * Note: this will break backwards compatibility with any previously saved data, so only change this if you know what you're doing and ideally before any non-volatile data is saved by the end user.
     */
    keyPrefix?: string;
    /** Options for the internal NanoEmitter instance. */
    nanoEmitterOptions?: NanoEmitterOptions;
    /** Enable this if you want to make failed calls to `getData()` and `loadData()` throw an error instead of returning `defaultData` */
    pedanticDataLoad?: boolean;
  }
  & (
    // make sure that encodeData and decodeData are *both* either defined or undefined
    | {
      encodeData?: never;
      decodeData?: never;
      /**
       * The format to use for compressing the data. Defaults to `deflate-raw`. Explicitly set to `null` to store data uncompressed.  
       * - ⚠️ Use either this property, or both `encodeData` and `decodeData`, but not a combination of the three!
       */
      compressionFormat?: CompressionFormat | null;
    }
    | {
      /**
       * Tuple of a compression format identifier and a function to use to encode the data prior to saving it in persistent storage.  
       * Set the identifier to `null` or `"identity"` to indicate that no traditional compression is used.  
       *   
       * - ⚠️ If this is specified, `compressionFormat` can't be used. Also make sure to declare {@linkcode decodeData()} as well.  
       *   
       * You can make use of the [`compress()` function](https://github.com/Sv443-Network/CoreUtils/blob/main/docs.md#function-compress) here to make the data use up less space at the cost of a little bit of performance.
       * @param data The input data as a serialized object (JSON string)
       */
      encodeData: EncodeTuple;
      /**
       * Tuple of a compression format identifier and a function to use to decode the data after reading it from persistent storage.  
       * Set the identifier to `null` or `"identity"` to indicate that no traditional compression is used.  
       *   
       * - ⚠️ If this is specified, `compressionFormat` can't be used. Also make sure to declare {@linkcode encodeData()} as well.  
       *   
       * You can make use of the [`decompress()` function](https://github.com/Sv443-Network/CoreUtils/blob/main/docs.md#function-decompress) here to make the data use up less space at the cost of a little bit of performance.
       * @returns The resulting data as a valid serialized object (JSON string)
       */
      decodeData: DecodeTuple;
      compressionFormat?: never;
    }
  )
>;

/**
 * Generic type that represents the serializable data structure saved in a {@linkcode DataStore} instance.  
 * - ⚠️ Uses `object` instead of an index signature so that interfaces without an explicit index signature can be used as `TData`.  
 *   However, this also means that the type system won't prevent you from using non-serializable data structures in the data, which will cause errors at runtime.  
 *   For engines that only support JSON data like the `BrowserStorageEngine` and `FileStorageEngine`, make sure to only use types that are compatible with `JSON.stringify()`, and use `null` instead of `undefined` when you need to preserve the key of an empty value.  
 *   For engines like the `IndexedDBStorageEngine`, make sure all your passed data is compatible with [`structuredClone()`](https://developer.mozilla.org/en-US/docs/Web/API/structuredClone).
 */
export type DataStoreData = object;

/** Map of event names and their corresponding listener function signatures for the {@linkcode DataStore} class. */
export type DataStoreEventMap<TData> = {
  /** Emitted whenever the data is loaded from persistent storage with {@linkcode DataStore.loadData()}. */
  loadData: (data: TData) => void;
  /** Emitted when the data is updated with {@linkcode DataStore.setData()} or {@linkcode DataStore.runMigrations()} */
  updateData: (newData: TData) => void;
  /** Emitted when the memory cache was updated with {@linkcode DataStore.setData()}, before the data is saved to persistent storage. Not emitted if `memoryCache` is set to `false`. */
  updateDataSync: (newData: TData) => void;
  /** Emitted for every called migration function with the resulting data. */
  migrateData: (migratedTo: number, migratedData: unknown, isFinalMigration: boolean) => void;
  /** Emitted for every successfully migrated old ID. Gets passed the old and new ID. */
  migrateId: (oldId: string, newId: string) => void;
  /** Emitted whenever the data is reset to the default value with {@linkcode DataStore.saveDefaultData()} (will not be called on the initial population of persistent storage with the default data in {@linkcode DataStore.loadData()}). */
  setDefaultData: (defaultData: TData) => void;
  /** Emitted after the data was deleted from persistent storage with {@linkcode DataStore.deleteData()}. */
  deleteData: () => void;
  /** Emitted when an error occurs at any point. */
  error: (error: Error) => void;
  /** Emitted only when an error occurs during a migration function. */
  migrationError: (migratingTo: number, error: MigrationError) => void;
};

//#region class

/** Current version of the overarching DataStore format */
const dsFmtVer = 1;

/**
 * Manages a hybrid synchronous & asynchronous persistent JSON database that is cached in memory and persistently saved across sessions using one of the preset DataStoreEngines or your own one.  
 * Supports migrating data from older format versions to newer ones and populating the cache with default data if no persistent data is found.  
 * Can be overridden to implement any other storage method.  
 *   
 * All methods are `protected` or `public`, so you can easily extend this class and overwrite them to use a different storage method or to add other functionality.  
 * Remember that you can use `super.methodName()` in the subclass to call the original method if needed.  
 *   
 * - ⚠️ The data is stored as a JSON string, so only data compatible with [`JSON.stringify()`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/JSON/stringify) can be used. Circular structures and complex objects (containing functions, symbols, etc.) will either throw an error on load and save or cause otherwise unexpected behavior. Properties with a value of `undefined` will be removed from the data prior to saving it, so use `null` instead.  
 * - ⚠️ Make sure to call {@linkcode loadData()} at least once after creating an instance, or the returned data will be the same as `options.defaultData`  
 * 
 * @template TData The type of the data that is saved in persistent storage for the currently set format version
 */
export class DataStore<TData extends DataStoreData, TMemCache extends boolean = true> extends NanoEmitter<DataStoreEventMap<TData>> {
  public readonly id: string;
  public readonly formatVersion: number;
  public readonly defaultData: TData;
  public readonly encodeData: DataStoreOptions<TData>["encodeData"];
  public readonly decodeData: DataStoreOptions<TData>["decodeData"];
  public readonly compressionFormat: Exclude<DataStoreOptions<TData>["compressionFormat"], undefined> = "deflate-raw";
  public readonly memoryCache: TMemCache;
  public readonly engine: DataStoreEngine;
  public readonly keyPrefix: string;
  public options: DataStoreOptions<TData, TMemCache>;

  /**
   * Whether all first-init checks should be done.  
   * This includes migrating the internal DataStore format, migrating data from the UserUtils format, and anything similar.  
   * This is set to `true` by default. Create a subclass and set it to `false` before calling {@linkcode loadData()} if you want to explicitly skip these checks.
   */
  protected firstInit = true;

  /** In-memory cached copy of the data that is saved in persistent storage used for synchronous read access. */
  protected cachedData: TData;
  protected migrations?: DataMigrationsDict;
  protected migrateIds: string[] = [];

  //#region constructor

  /**
   * Creates an instance of DataStore to manage a sync & async database that is cached in memory and persistently saved across sessions.  
   * Supports migrating data from older versions to newer ones and populating the cache with default data if no persistent data is found.  
   *   
   * - ⚠️ Make sure to call {@linkcode loadData()} at least once after creating an instance, or the returned data will be the same as `options.defaultData`
   * 
   * @template TData The type of the data that is saved in persistent storage for the currently set format version (will be automatically inferred from `defaultData` if not provided) - **This has to be a JSON-compatible object!** (no undefined, circular references, etc.)
   * @param opts The options for this DataStore instance
   */
  constructor(opts: DataStoreOptions<TData, TMemCache>) {
    super(opts.nanoEmitterOptions);

    this.id = opts.id;
    this.formatVersion = opts.formatVersion;
    this.defaultData = opts.defaultData;
    this.memoryCache = (opts.memoryCache ?? true) as TMemCache;
    this.cachedData = this.memoryCache && opts.pedanticDataLoad !== true ? opts.defaultData : {} as TData;
    this.migrations = opts.migrations;
    if(opts.migrateIds)
      this.migrateIds = Array.isArray(opts.migrateIds) ? opts.migrateIds : [opts.migrateIds];
    this.engine = typeof opts.engine === "function" ? opts.engine() : opts.engine;
    this.keyPrefix = opts.keyPrefix ?? "__ds-";

    this.options = opts;

    if("encodeData" in opts && "decodeData" in opts && Array.isArray(opts.encodeData) && Array.isArray(opts.decodeData)) {
      this.encodeData = [opts.encodeData![0], opts.encodeData![1]];
      this.decodeData = [opts.decodeData![0], opts.decodeData![1]];
      this.compressionFormat = opts.encodeData[0] as CompressionFormat ?? null;
    }
    else if(opts.compressionFormat === null) {
      this.encodeData = undefined;
      this.decodeData = undefined;
      this.compressionFormat = null;
    }
    else {
      const fmt = typeof opts.compressionFormat === "string" ? opts.compressionFormat : "deflate-raw";
      this.compressionFormat = fmt;
      this.encodeData = [fmt, async (data: string) => await compress(data, fmt, "string")];
      this.decodeData = [fmt, async (data: string) => await decompress(data, fmt, "string")];
    }

    this.engine.setDataStoreOptions({
      id: this.id,
      encodeData: this.encodeData,
      decodeData: this.decodeData,
    } as DataStoreEngineDSOptions<TData>);
  }

  //#region loadData

  /**
   * Loads the data saved in persistent storage into the in-memory cache and also returns a copy of it.  
   * Automatically populates persistent storage with default data if it doesn't contain any data yet.  
   * Also runs all necessary migration functions if the data format has changed since the last time the data was saved.
   */
  public async loadData(): Promise<TData> {
    try {
      if(this.firstInit) {
        this.firstInit = false;
        const dsVer = Number(await this.engine.getValue("__ds_fmt_ver", 0));

        // migrate from UserUtils <=9.x format (per-instance, independent of __ds_fmt_ver):
        const oldData = await this.engine.getValue(`_uucfg-${this.id}`, null);
        if(oldData) {
          const oldVer = Number(await this.engine.getValue(`_uucfgver-${this.id}`, NaN));
          const oldEnc = await this.engine.getValue(`_uucfgenc-${this.id}`, null);

          const promises: Promise<void>[] = [];

          /** Migrates one UserUtils key */
          const migrateFmt = (oldKey: string, newKey: string, value: SerializableVal): void => {
            promises.push(this.engine.setValue(newKey, value));
            promises.push(this.engine.deleteValue(oldKey));
          };

          migrateFmt(`_uucfg-${this.id}`, `${this.keyPrefix}${this.id}-dat`, oldData);

          if(!isNaN(oldVer))
            migrateFmt(`_uucfgver-${this.id}`, `${this.keyPrefix}${this.id}-ver`, oldVer);

          if(typeof oldEnc === "boolean" || oldEnc === "true" || oldEnc === "false" || typeof oldEnc === "number" || oldEnc === "0" || oldEnc === "1")
            migrateFmt(`_uucfgenc-${this.id}`, `${this.keyPrefix}${this.id}-enf`, [0, "0", true, "true"].includes(oldEnc) ? this.compressionFormat ?? null : null);
          else {
            promises.push(this.engine.setValue(`${this.keyPrefix}${this.id}-enf`, this.compressionFormat));
            promises.push(this.engine.deleteValue(`_uucfgenc-${this.id}`));
          }

          await Promise.allSettled(promises);
        }

        if(isNaN(dsVer) || dsVer < dsFmtVer)
          await this.engine.setValue("__ds_fmt_ver", dsFmtVer);
        // if(dsVer < 2) {
        //   // migrations for dsFmtVer 2 in here
        // }
      }

      // migrate ids
      if(this.migrateIds.length > 0) {
        await this.migrateId(this.migrateIds);
        this.migrateIds = [];
      }

      // load data
      const storedDataRaw = await this.engine.getValue(`${this.keyPrefix}${this.id}-dat`, null);
      const storedFmtVer = Number(await this.engine.getValue(`${this.keyPrefix}${this.id}-ver`, NaN));

      // save default if no data is found, or throw error if pedantic
      if((typeof storedDataRaw !== "string" && typeof storedDataRaw !== "object") || storedDataRaw === null || isNaN(storedFmtVer)) {
        if(this.options.pedanticDataLoad) {
          const err = new DataLoadError(`Persistent storage for pedantically loaded DataStore with ID '${this.id}' is empty. To initialize the store, call 'saveDefaultData()' first.`);
          this.emitEvent("error", err);
          throw err;
        }
        else {
          await this.saveDefaultData(false);
          const data = this.engine.deepCopy(this.defaultData);
          this.emitEvent("loadData", data);
          return data;
        }
      }

      const storedData = storedDataRaw ?? JSON.stringify(this.defaultData);

      // check if the data is encoded
      const encodingFmt = String(await this.engine.getValue(`${this.keyPrefix}${this.id}-enf`, null));
      const isEncoded = encodingFmt !== "null" && encodingFmt !== "false" && encodingFmt !== "0" && encodingFmt !== "" && encodingFmt !== null;

      // deserialize the data if needed
      let parsed = typeof storedData === "string"
        ? await this.engine.deserializeData(storedData, isEncoded) as TData
        : storedData;

      // run migrations if needed
      if(storedFmtVer < this.formatVersion && this.migrations)
        parsed = await this.runMigrations(parsed, storedFmtVer); // data is persistently saved in the runMigrations() call

      const result = this.memoryCache
        ? (this.cachedData = this.engine.deepCopy(parsed))
        : this.engine.deepCopy(parsed);
      this.emitEvent("loadData", result);
      return result;
    }
    catch(err) {
      const error = err instanceof Error ? err : new Error(String(err));
      if(!this.options.pedanticDataLoad && !(err instanceof DataLoadError)) {
        console.warn("Error while parsing JSON data, resetting it to the default value.", err);
        this.emitEvent("error", error);
        await this.saveDefaultData();
        return this.defaultData;
      }
      else
        throw error;
    }
  }

  //#region getData

  /**
   * Returns a copy of the data from the in-memory cache.  
   * Use {@linkcode loadData()} to get fresh data from persistent storage (usually not necessary since the cache should always exactly reflect persistent storage).  
   * ⚠️ Only available when `memoryCache` is `true` (default). When set to `false`, this produces a type and runtime error - use {@linkcode loadData()} instead.
   */
  public getData(this: DataStore<TData, true>): TData {
    if(!this.memoryCache)
      throw new DatedError("In-memory cache is disabled for this DataStore instance, so getData() can't be used. Please use loadData() instead.");

    return this.engine.deepCopy(this.cachedData);
  }

  //#region setData

  /** Saves the data synchronously to the in-memory cache and asynchronously to the persistent storage */
  public setData(data: TData): Promise<void> {
    const dataCopy = this.engine.deepCopy(data);
    if(this.memoryCache) {
      this.cachedData = data;
      this.emitEvent("updateDataSync", dataCopy);
    }

    // resolve asynchronously
    return new Promise<void>(async (resolve) => {
      const results = await Promise.allSettled([
        this.engine.setValue(`${this.keyPrefix}${this.id}-dat`, await this.engine.serializeData(data, this.encodingEnabled())),
        this.engine.setValue(`${this.keyPrefix}${this.id}-ver`, this.formatVersion),
        this.engine.setValue(`${this.keyPrefix}${this.id}-enf`, this.compressionFormat),
      ]);

      if(results.every(r => r.status === "fulfilled"))
        this.emitEvent("updateData", dataCopy);
      else {
        const error = new Error("Error while saving data to persistent storage: " + results.map(r => r.status === "rejected" ? r.reason : null).filter(Boolean).join("; "));
        console.error(error);
        this.emitEvent("error", error);
      }

      resolve();
    });
  }

  //#region saveDefaultData

  /**
   * Saves the default data passed in the constructor synchronously to the in-memory cache and asynchronously to persistent storage.
   * @param emitEvent Whether to emit the `setDefaultData` event - set to `false` to prevent event emission (used internally during initial population in {@linkcode loadData()})
   */
  public async saveDefaultData(emitEvent = true): Promise<void> {
    if(this.memoryCache)
      this.cachedData = this.defaultData;

    const results = await Promise.allSettled([
      this.engine.setValue(`${this.keyPrefix}${this.id}-dat`, await this.engine.serializeData(this.defaultData, this.encodingEnabled())),
      this.engine.setValue(`${this.keyPrefix}${this.id}-ver`, this.formatVersion),
      this.engine.setValue(`${this.keyPrefix}${this.id}-enf`, this.compressionFormat),
    ]);

    if(results.every(r => r.status === "fulfilled"))
      emitEvent && this.emitEvent("setDefaultData", this.defaultData);
    else {
      const error = new Error("Error while saving default data to persistent storage: " + results.map(r => r.status === "rejected" ? r.reason : null).filter(Boolean).join("; "));
      console.error(error);
      this.emitEvent("error", error);
    }
  }

  //#region deleteData

  /**
   * Call this method to clear all persistently stored data associated with this DataStore instance, including the storage container (if supported by the DataStoreEngine).  
   * The in-memory cache will be left untouched, so you may still access the data with {@linkcode getData()}  
   * Calling {@linkcode loadData()} or {@linkcode setData()} after this method was called will recreate persistent storage with the cached or default data.
   */
  public async deleteData(): Promise<void> {
    await Promise.allSettled([
      this.engine.deleteValue(`${this.keyPrefix}${this.id}-dat`),
      this.engine.deleteValue(`${this.keyPrefix}${this.id}-ver`),
      this.engine.deleteValue(`${this.keyPrefix}${this.id}-enf`),
    ]);
    await this.engine.deleteStorage?.();
    this.emitEvent("deleteData");
  }

  //#region encodingEnabled

  /** Returns whether encoding and decoding are enabled for this DataStore instance */
  public encodingEnabled(): this is Required<Pick<DataStoreOptions<TData>, "encodeData" | "decodeData">> {
    return Boolean(this.encodeData && this.decodeData) && this.compressionFormat !== null || Boolean(this.compressionFormat);
  }

  //#region runMigrations

  /**
   * Runs all necessary migration functions consecutively and saves the result to the in-memory cache and persistent storage and also returns it.  
   * This method is automatically called by {@linkcode loadData()} if the data format has changed since the last time the data was saved.  
   * Though calling this method manually is not necessary, it can be useful if you want to run migrations for special occasions like a user importing potentially outdated data that has been previously exported.  
   *   
   * If one of the migrations fails, the data will be reset to the default value if `resetOnError` is set to `true` (default). Otherwise, an error will be thrown and no data will be saved.
   */
  public async runMigrations(oldData: unknown, oldFmtVer: number, resetOnError = true): Promise<TData> {
    if(!this.migrations)
      return oldData as TData;

    let newData = oldData;
    const sortedMigrations = Object.entries(this.migrations)
      .sort(([a], [b]) => Number(a) - Number(b));

    let lastFmtVer = oldFmtVer;

    for(let i = 0; i < sortedMigrations.length; i++) {
      const [fmtVer, migrationFunc] = sortedMigrations[i]!;
      const ver = Number(fmtVer);
      if(oldFmtVer < this.formatVersion && oldFmtVer < ver) {
        try {
          const migRes = migrationFunc(newData);
          newData = migRes instanceof Promise ? await migRes : migRes;
          lastFmtVer = oldFmtVer = ver;
          const isFinal = ver >= this.formatVersion || i === sortedMigrations.length - 1;
          this.emitEvent("migrateData", ver, newData, isFinal);
        }
        catch(err) {
          const migError = new MigrationError(`Error while running migration function for format version '${fmtVer}'`, { cause: err });
          this.emitEvent("migrationError", ver, migError);
          this.emitEvent("error", migError);

          if(!resetOnError)
            throw migError;

          await this.saveDefaultData();
          return this.engine.deepCopy(this.defaultData);
        }
      }
    }

    await Promise.allSettled([
      this.engine.setValue(`${this.keyPrefix}${this.id}-dat`, await this.engine.serializeData(newData as TData, this.encodingEnabled())),
      this.engine.setValue(`${this.keyPrefix}${this.id}-ver`, lastFmtVer),
      this.engine.setValue(`${this.keyPrefix}${this.id}-enf`, this.compressionFormat),
    ]);

    const result = this.memoryCache
      ? (this.cachedData = this.engine.deepCopy(newData as TData))
      : this.engine.deepCopy(newData as TData);
    this.emitEvent("updateData", result);
    return result;
  }

  //#region migrateId

  /**
   * Tries to migrate the currently saved persistent data from one or more old IDs to the ID set in the constructor.  
   * If no data exist for the old ID(s), nothing will be done, but some time may still pass trying to fetch the non-existent data.
   */
  public async migrateId(oldIds: string | string[]): Promise<void> {
    const ids = Array.isArray(oldIds) ? oldIds : [oldIds];
    await Promise.all(ids.map(async id => {
      const [data, fmtVer, isEncoded] = await (async () => {
        const [d, f, e] = await Promise.all([
          this.engine.getValue(`${this.keyPrefix}${id}-dat`, JSON.stringify(this.defaultData)),
          this.engine.getValue(`${this.keyPrefix}${id}-ver`, NaN),
          this.engine.getValue(`${this.keyPrefix}${id}-enf`, null),
        ]);
        return [d, Number(f), Boolean(e) && String(e) !== "null"] as const;
      })();

      if(data === undefined || isNaN(fmtVer))
        return;

      const parsed = await this.engine.deserializeData(data, isEncoded) as TData;
      await Promise.allSettled([
        this.engine.setValue(`${this.keyPrefix}${this.id}-dat`, await this.engine.serializeData(parsed, this.encodingEnabled())),
        this.engine.setValue(`${this.keyPrefix}${this.id}-ver`, fmtVer),
        this.engine.setValue(`${this.keyPrefix}${this.id}-enf`, this.compressionFormat),
        this.engine.deleteValue(`${this.keyPrefix}${id}-dat`),
        this.engine.deleteValue(`${this.keyPrefix}${id}-ver`),
        this.engine.deleteValue(`${this.keyPrefix}${id}-enf`),
      ]);
      this.emitEvent("migrateId", id, this.id);
    }));
  }
}
