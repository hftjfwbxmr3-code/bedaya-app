/**
 * Bedaya Storage & Cloud Sync Layer (IndexedDB + Offline Queue + Supabase REST/Auth)
 * Explicitly separates:
 *   1. localState (IndexedDB 'state' store)
 *   2. cloudState (last fetched snapshot from Supabase)
 *   3. pendingQueue (idempotent operations awaiting sync in IndexedDB 'sync_queue')
 *   4. lastSyncedAt & syncStatus ('offline' | 'local_only' | 'syncing' | 'synced' | 'error')
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const mergeEngine = require('./merge-engine.js');
    module.exports = factory(mergeEngine);
  } else {
    root.BedayaStorageSync = factory(root.BedayaMergeEngine);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (MergeEngine) {
  'use strict';

  const DB_NAME = 'bedaya_v2_db';
  const DB_VERSION = 1;
  const STORES = {
    STATE: 'state',
    QUEUE: 'sync_queue',
    QURAN: 'quran_cache',
    META: 'meta'
  };

  function generateOpId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'op_' + Date.now() + '_' + Math.random().toString(36).slice(2, 10);
  }

  class IndexedDBAdapter {
    constructor(idbFactory) {
      this.idb = idbFactory || (typeof indexedDB !== 'undefined' ? indexedDB : null);
      this.dbPromise = null;
    }

    open() {
      if (!this.idb) return Promise.resolve(null);
      if (this.dbPromise) return this.dbPromise;
      this.dbPromise = new Promise((resolve, reject) => {
        const req = this.idb.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORES.STATE)) db.createObjectStore(STORES.STATE);
          if (!db.objectStoreNames.contains(STORES.QUEUE)) db.createObjectStore(STORES.QUEUE, { keyPath: 'opId' });
          if (!db.objectStoreNames.contains(STORES.QURAN)) db.createObjectStore(STORES.QURAN);
          if (!db.objectStoreNames.contains(STORES.META)) db.createObjectStore(STORES.META);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return this.dbPromise;
    }

    async get(storeName, key) {
      const db = await this.open();
      if (!db) return null;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result ?? null);
        req.onerror = () => reject(req.error);
      });
    }

    async put(storeName, key, value) {
      const db = await this.open();
      if (!db) return false;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        if (storeName === STORES.QUEUE) {
          store.put(value);
        } else {
          store.put(value, key);
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    }

    async getAll(storeName) {
      const db = await this.open();
      if (!db) return [];
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => reject(req.error);
      });
    }

    async deleteKey(storeName, key) {
      const db = await this.open();
      if (!db) return false;
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  class SupabaseRestClient {
    constructor(config, fetchImpl) {
      this.url = (config?.SUPABASE_URL || '').replace(/\/+$/, '');
      this.anonKey = config?.SUPABASE_ANON_KEY || '';
      this.fetch = fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
    }

    isConfigured() {
      return Boolean(this.url && this.anonKey && this.fetch);
    }

    headers(accessToken, extra = {}) {
      const h = {
        apikey: this.anonKey,
        'Content-Type': 'application/json'
      };
      if (accessToken) {
        h.Authorization = `Bearer ${accessToken}`;
      } else if (this.anonKey && this.anonKey.startsWith('eyJ')) {
        h.Authorization = `Bearer ${this.anonKey}`;
      }
      return Object.assign(h, extra);
    }

    async signInAnonymously() {
      const res = await this.fetch(`${this.url}/auth/v1/signup`, {
        method: 'POST',
        headers: this.headers(null),
        body: JSON.stringify({})
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.msg || data.error_description || data.message || `Anonymous auth failed (${res.status})`);
      return data;
    }

    async signUpWithEmail(email, password) {
      const res = await this.fetch(`${this.url}/auth/v1/signup`, {
        method: 'POST',
        headers: this.headers(null),
        body: JSON.stringify({ email, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.msg || data.error_description || data.message || `Sign up failed (${res.status})`);
      return data;
    }

    async refreshSession(refreshToken) {
      const res = await this.fetch(`${this.url}/auth/v1/token?grant_type=refresh_token`, {
        method: 'POST',
        headers: this.headers(null),
        body: JSON.stringify({ refresh_token: refreshToken })
      });
      if (!res.ok) throw new Error(`Session refresh failed (${res.status})`);
      return res.json();
    }

    async linkEmailPassword(accessToken, email, password) {
      const res = await this.fetch(`${this.url}/auth/v1/user`, {
        method: 'PUT',
        headers: this.headers(accessToken),
        body: JSON.stringify({ email, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.msg || data.error_description || `Account link failed (${res.status})`);
      return data;
    }

    async signInWithPassword(email, password) {
      const res = await this.fetch(`${this.url}/auth/v1/token?grant_type=password`, {
        method: 'POST',
        headers: this.headers(null),
        body: JSON.stringify({ email, password })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.msg || data.error_description || `Sign in failed (${res.status})`);
      return data;
    }

    async fetchUserState(accessToken, userId) {
      const res = await this.fetch(
        `${this.url}/rest/v1/bedaya_user_state?user_id=eq.${encodeURIComponent(userId)}&select=state_json,last_synced_at,settings_updated_at`,
        { method: 'GET', headers: this.headers(accessToken) }
      );
      if (!res.ok) throw new Error(`Fetch cloud state failed (${res.status})`);
      const rows = await res.json();
      return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
    }

    async pushSyncOps(accessToken, userId, ops) {
      if (!ops || ops.length === 0) return true;
      const rows = ops.map(op => ({
        op_id: op.opId,
        user_id: userId,
        op_type: op.type,
        payload: op.payload || {},
        client_created_at: op.createdAt || new Date().toISOString()
      }));
      const res = await this.fetch(`${this.url}/rest/v1/bedaya_sync_ops?on_conflict=user_id,op_id`, {
        method: 'POST',
        headers: this.headers(accessToken, { Prefer: 'resolution=ignore-duplicates,return=minimal' }),
        body: JSON.stringify(rows)
      });
      if (!res.ok) throw new Error(`Push sync ops failed (${res.status})`);
      return true;
    }

    async upsertUserState(accessToken, userId, stateJson) {
      const res = await this.fetch(`${this.url}/rest/v1/bedaya_user_state?on_conflict=user_id`, {
        method: 'POST',
        headers: this.headers(accessToken, { Prefer: 'resolution=merge-duplicates,return=representation' }),
        body: JSON.stringify([{
          user_id: userId,
          state_json: stateJson,
          schema_version: MergeEngine.BACKUP_SCHEMA_VERSION,
          settings_updated_at: new Date(stateJson.settingsUpdatedAt || Date.now()).toISOString()
        }])
      });
      if (!res.ok) throw new Error(`Upsert cloud state failed (${res.status})`);
      return res.json();
    }
  }

  class BedayaSyncManager {
    constructor(options = {}) {
      this.db = options.dbAdapter || new IndexedDBAdapter(options.idbFactory);
      this.cloud = options.cloudClient || new SupabaseRestClient(options.config || (typeof globalThis !== 'undefined' ? globalThis.BEDAYA_CONFIG : {}), options.fetchImpl);
      this.isOnlineFn = options.isOnlineFn || (() => (typeof navigator !== 'undefined' ? navigator.onLine : true));

      // Explicitly separated state layers
      this.localState = {};
      this.cloudState = null;
      this.pendingQueue = [];
      this.session = null;
      this.lastSyncedAt = null;
      this.syncStatus = 'local_only';
      this.listeners = new Set();
      this._syncInFlight = null;
    }

    subscribe(fn) {
      this.listeners.add(fn);
      return () => this.listeners.delete(fn);
    }

    emit() {
      const snapshot = this.getStatusSnapshot();
      for (const fn of this.listeners) {
        try { fn(snapshot); } catch (_) {}
      }
    }

    getStatusSnapshot() {
      return {
        syncStatus: this.syncStatus,
        pendingCount: this.pendingQueue.length,
        lastSyncedAt: this.lastSyncedAt,
        hasCloudConfigured: this.cloud.isConfigured(),
        userId: this.session?.user?.id || null,
        isAnonymous: Boolean(this.session?.user?.is_anonymous ?? !this.session?.user?.email),
        email: this.session?.user?.email || null
      };
    }

    async init(legacyLocalStorageFallback = null) {
      const savedLocal = await this.db.get(STORES.STATE, 'localState');
      const savedCloud = await this.db.get(STORES.STATE, 'cloudState');
      const savedQueue = await this.db.getAll(STORES.QUEUE);
      const savedSession = await this.db.get(STORES.META, 'session');
      const savedSyncedAt = await this.db.get(STORES.META, 'lastSyncedAt');

      this.localState = savedLocal || legacyLocalStorageFallback || {};
      this.cloudState = savedCloud || null;
      this.pendingQueue = MergeEngine.deduplicateQueue(savedQueue);
      this.session = savedSession || null;
      this.lastSyncedAt = savedSyncedAt || null;

      if (!this.isOnlineFn()) {
        this.syncStatus = 'offline';
      } else if (!this.cloud.isConfigured()) {
        this.syncStatus = 'local_only';
      } else {
        await this.ensureSession();
        await this.syncNow();
      }
      this.emit();
      return this.localState;
    }

    async ensureSession() {
      if (!this.cloud.isConfigured()) return null;
      if (this.session?.access_token && this.session?.user?.id) {
        const exp = Number(this.session.expires_at || 0) * 1000;
        if (!exp || exp - Date.now() > 60000) {
          return this.session;
        }
        if (this.session.refresh_token) {
          try {
            const refreshed = await this.cloud.refreshSession(this.session.refresh_token);
            this.session = refreshed;
            await this.db.put(STORES.META, 'session', this.session);
            return this.session;
          } catch (_) {}
        }
      }
      try {
        this.session = await this.cloud.signInAnonymously();
        this.lastAuthError = null;
        await this.db.put(STORES.META, 'session', this.session);
        return this.session;
      } catch (err) {
        this.lastAuthError = err.message || 'Failed to connect';
        this.syncStatus = 'local_only';
        this.emit();
        return null;
      }
    }

    async saveLocalState(nextState) {
      this.localState = nextState;
      await this.db.put(STORES.STATE, 'localState', this.localState);
      this.emit();
    }

    async enqueueOp(type, payload = {}) {
      const op = {
        opId: generateOpId(),
        type,
        payload,
        createdAt: new Date().toISOString()
      };
      this.localState = MergeEngine.applyIdempotentOp(this.localState, op);
      this.pendingQueue = MergeEngine.deduplicateQueue([...this.pendingQueue, op]);

      await this.db.put(STORES.STATE, 'localState', this.localState);
      await this.db.put(STORES.QUEUE, op.opId, op);
      this.emit();

      if (this.isOnlineFn() && this.cloud.isConfigured()) {
        this.syncNow().catch(() => {});
      }
      return op;
    }

    async syncNow() {
      if (this._syncInFlight) return this._syncInFlight;
      if (!this.isOnlineFn()) {
        this.syncStatus = 'offline';
        this.emit();
        return { ok: false, reason: 'offline' };
      }
      if (!this.cloud.isConfigured()) {
        this.syncStatus = 'local_only';
        this.emit();
        return { ok: false, reason: 'not_configured' };
      }

      this._syncInFlight = (async () => {
        this.syncStatus = 'syncing';
        this.emit();
        try {
          const sess = await this.ensureSession();
          if (!sess?.access_token || !sess?.user?.id) {
            this.syncStatus = 'local_only';
            this.emit();
            return { ok: false, reason: this.lastAuthError || 'no_session' };
          }

          const remoteRow = await this.cloud.fetchUserState(sess.access_token, sess.user.id);
          const remoteState = remoteRow?.state_json || {};
          const opsSnapshot = [...this.pendingQueue];

          if (opsSnapshot.length > 0) {
            await this.cloud.pushSyncOps(sess.access_token, sess.user.id, opsSnapshot);
          }

          const merged = MergeEngine.mergeFullState(this.localState, remoteState, opsSnapshot);
          await this.cloud.upsertUserState(sess.access_token, sess.user.id, merged);

          this.cloudState = merged;
          this.localState = merged;
          this.lastSyncedAt = new Date().toISOString();
          await this.db.put(STORES.STATE, 'cloudState', this.cloudState);
          await this.db.put(STORES.STATE, 'localState', this.localState);
          await this.db.put(STORES.META, 'lastSyncedAt', this.lastSyncedAt);

          for (const op of opsSnapshot) {
            await this.db.deleteKey(STORES.QUEUE, op.opId);
          }
          this.pendingQueue = this.pendingQueue.filter(q => !opsSnapshot.some(done => done.opId === q.opId));
          this.syncStatus = 'synced';
          this.emit();
          return { ok: true, merged };
        } catch (err) {
          this.syncStatus = !this.isOnlineFn() ? 'offline' : (this.session?.user?.email ? 'error' : 'local_only');
          this.emit();
          return { ok: false, error: err.message };
        } finally {
          this._syncInFlight = null;
        }
      })();

      return this._syncInFlight;
    }

    async linkAccount(email, password) {
      const sess = await this.ensureSession();
      if (sess?.access_token) {
        const updatedUser = await this.cloud.linkEmailPassword(sess.access_token, email, password);
        this.session = { ...this.session, user: { ...this.session.user, ...updatedUser, email, is_anonymous: false } };
      } else {
        const signedUp = await this.cloud.signUpWithEmail(email, password);
        if (!signedUp?.access_token && signedUp?.user) {
          return signedUp.user;
        }
        this.session = signedUp;
      }
      await this.db.put(STORES.META, 'session', this.session);
      await this.syncNow();
      this.emit();
      return this.session?.user;
    }

    async signInExisting(email, password) {
      const newSess = await this.cloud.signInWithPassword(email, password);
      this.session = newSess;
      await this.db.put(STORES.META, 'session', this.session);
      const res = await this.syncNow();
      this.emit();
      return res;
    }
  }

  return {
    DB_NAME,
    STORES,
    generateOpId,
    IndexedDBAdapter,
    SupabaseRestClient,
    BedayaSyncManager
  };
}));
