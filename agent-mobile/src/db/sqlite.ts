import * as SQLite from 'expo-sqlite';

let db: SQLite.SQLiteDatabase | null = null;

export const initDb = async () => {
  if (db) return db;
  
  db = await SQLite.openDatabaseAsync('fieldwatt.db');
  
  // Create properties table to cache today's assignments
  await db.execAsync(`
    PRAGMA journal_mode = WAL;
    
    CREATE TABLE IF NOT EXISTS properties (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      serial_no TEXT NOT NULL,
      consumer_name TEXT NOT NULL,
      address TEXT NOT NULL,
      meter_no TEXT,
      property_type TEXT,
      lat REAL,
      lng REAL,
      area_name TEXT,
      society TEXT,
      sub_society TEXT,
      building_code TEXT,
      bp_no TEXT,
      phone_number TEXT,
      reading_status TEXT
    );

    CREATE TABLE IF NOT EXISTS readings_queue (
      id TEXT PRIMARY KEY,
      assignment_id TEXT NOT NULL,
      idempotency_key TEXT UNIQUE NOT NULL,
      reading_value TEXT,
      status_code TEXT NOT NULL,
      photo_url TEXT,
      note TEXT,
      gps_lat REAL,
      gps_lng REAL,
      gps_accuracy REAL,
      submitted_at TEXT NOT NULL,
      is_synced INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS meta (
      key TEXT PRIMARY KEY,
      value TEXT
    );
  `);

  // Handle migration upgrades for existing local db instances
  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN area_name TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN society TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN sub_society TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN building_code TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN bp_no TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN reading_status TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  try {
    await db.execAsync('ALTER TABLE properties ADD COLUMN phone_number TEXT;');
  } catch (err) {
    // Column already exists, safe to ignore
  }

  console.log('Local SQLite database initialized.');
  return db;
};

export const getDb = () => {
  if (!db) throw new Error('Database not initialized. Call initDb() first.');
  return db;
};

// Serialize all SQLite write operations so background sync/refresh never races local submissions
let writeChain: Promise<any> = Promise.resolve();
const withWriteLock = <T>(fn: () => Promise<T>): Promise<T> => {
  const run = writeChain.then(fn, fn);
  writeChain = run.catch(() => {});
  return run;
};

// Track recent local submissions (assignment_id -> { status, at }) so an overlapping server snapshot never reverts a just-submitted reading to null
const recentLocalSubmits = new Map<string, { status: string; at: number }>();

const recordLocalSubmit = (assignmentId: string, status: string) => {
  const now = Date.now();
  recentLocalSubmits.set(assignmentId, { status, at: now });
  for (const [key, val] of recentLocalSubmits.entries()) {
    if (now - val.at > 300000) recentLocalSubmits.delete(key);
  }
};

// Get the agent ID that last populated this device's local cache
export const getStoredAgentId = async (): Promise<string | null> => {
  const database = getDb();
  const row: any = await database.getFirstAsync(
    "SELECT value FROM meta WHERE key = 'current_agent_id'"
  );
  return row ? row.value : null;
};

// Persist the agent ID into meta so we can detect agent switches on next login
export const setStoredAgentId = async (agentId: string) => {
  const database = getDb();
  await database.runAsync(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('current_agent_id', ?)",
    [agentId]
  );
};

export const getStoredServer = async (): Promise<'main' | 'vendor2'> => {
  const database = getDb();
  const row: any = await database.getFirstAsync(
    "SELECT value FROM meta WHERE key = 'current_server'"
  );
  return row?.value === 'vendor2' ? 'vendor2' : 'main';
};

export const setStoredServer = async (server: 'main' | 'vendor2') => {
  const database = getDb();
  await database.runAsync(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('current_server', ?)",
    [server]
  );
};

// Wipe all properties and delete database records safely
export const clearPropertiesCache = async () => {
  const database = getDb();
  await database.runAsync('DELETE FROM properties');
  await database.runAsync('DELETE FROM readings_queue WHERE is_synced = 1 OR is_synced IS NULL');
  console.log('Local cache database records wiped.');
};

// Wipe cached properties for a specific society name
export const clearCachedPropertiesForSociety = async (societyName: string): Promise<void> => {
  const database = getDb();
  const all = (await getCachedProperties()) as any[];
  const filtered = all.filter(p => (p.society || '').trim() !== societyName.trim());
  
  // Delete all records and re-save the filtered ones (no table dropping)
  await database.runAsync('DELETE FROM properties');
  await saveProperties(filtered);
};

// Wipe the readings queue completely (used to resolve stuck validation payloads)
export const clearReadingsQueue = async (): Promise<void> => {
  const database = getDb();
  await database.runAsync('DELETE FROM readings_queue');
  console.log('Local readings queue wiped.');
};

const upsertPropertiesInTx = async (
  database: SQLite.SQLiteDatabase,
  properties: any[],
  preserveStatus: boolean,
  fetchStartedAt: number
) => {
  await database.withTransactionAsync(async () => {
    if (!preserveStatus) {
      await database.runAsync('DELETE FROM properties');
    } else {
      const existingRows: any[] = await database.getAllAsync('SELECT id FROM properties');
      const incomingIds = new Set(properties.map(p => p.property_id));
      for (const row of existingRows) {
        if (!incomingIds.has(row.id)) {
          await database.runAsync('DELETE FROM properties WHERE id = ?', [row.id]);
        }
      }
    }

    const queuedRows: any[] = await database.getAllAsync(
      'SELECT assignment_id, status_code FROM readings_queue WHERE is_synced = 0'
    );
    const queuedMap = new Map<string, string>();
    for (const qr of queuedRows) {
      if (qr.assignment_id && qr.status_code) queuedMap.set(qr.assignment_id, qr.status_code);
    }

    const upsertSql = `
      INSERT INTO properties 
       (id, assignment_id, serial_no, consumer_name, address, meter_no, property_type, lat, lng, area_name, society, sub_society, building_code, bp_no, phone_number, reading_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         assignment_id = excluded.assignment_id,
         serial_no = excluded.serial_no,
         consumer_name = excluded.consumer_name,
         address = excluded.address,
         meter_no = excluded.meter_no,
         property_type = excluded.property_type,
         lat = excluded.lat,
         lng = excluded.lng,
         area_name = excluded.area_name,
         society = excluded.society,
         sub_society = excluded.sub_society,
         building_code = excluded.building_code,
         bp_no = excluded.bp_no,
         phone_number = excluded.phone_number,
         reading_status = excluded.reading_status`;

    for (const prop of properties) {
      let effectiveStatus = prop.reading_status || null;
      if (!effectiveStatus) {
        const queuedStatus = queuedMap.get(prop.assignment_id);
        if (queuedStatus) {
          effectiveStatus = queuedStatus;
        } else {
          const recent = recentLocalSubmits.get(prop.assignment_id);
          if (recent && recent.at >= fetchStartedAt - 10000) {
            effectiveStatus = recent.status;
          }
        }
      }

      await database.runAsync(upsertSql, [
        prop.property_id,
        prop.assignment_id,
        prop.serial_no,
        prop.consumer_name,
        prop.address,
        prop.meter_no || null,
        prop.property_type,
        prop.property_lat ? parseFloat(prop.property_lat) : null,
        prop.property_lng ? parseFloat(prop.property_lng) : null,
        prop.area_name || null,
        prop.society || null,
        prop.sub_society || null,
        prop.building_code || null,
        prop.bp_no || null,
        prop.phone_number || null,
        effectiveStatus
      ]);
    }
  });
};

export const saveProperties = async (
  properties: any[],
  preserveStatus = false,
  fetchStartedAt = Date.now()
) => {
  if (!properties) return;

  return withWriteLock(async () => {
    const database = getDb();
    try {
      if (properties.length === 0) {
        await database.runAsync('DELETE FROM properties');
        console.log('Server returned 0 assignments — local properties cache wiped.');
        return;
      }

      await upsertPropertiesInTx(database, properties, preserveStatus, fetchStartedAt);
      await _reconcileQueueWithServer(database, properties);
    } catch (err: any) {
      if (err?.message?.includes('constraint') || err?.message?.includes('UNIQUE')) {
        console.warn('Constraint error in saveProperties — resetting properties table and retrying');
        try {
          await database.execAsync('DROP TABLE IF EXISTS properties');
          await database.execAsync(`
            CREATE TABLE IF NOT EXISTS properties (
              id TEXT PRIMARY KEY,
              assignment_id TEXT NOT NULL,
              serial_no TEXT NOT NULL,
              consumer_name TEXT NOT NULL,
              address TEXT NOT NULL,
              meter_no TEXT,
              property_type TEXT,
              lat REAL,
              lng REAL,
              area_name TEXT,
              society TEXT,
              sub_society TEXT,
              building_code TEXT,
              bp_no TEXT,
              phone_number TEXT,
              reading_status TEXT
            )
          `);
          await upsertPropertiesInTx(database, properties, false, fetchStartedAt);
          await _reconcileQueueWithServer(database, properties);
          console.log('Properties table reset and repopulated successfully');
        } catch (retryErr) {
          console.error('Fatal: saveProperties failed even after table reset:', retryErr);
        }
      } else {
        console.error('saveProperties error:', err);
        throw err;
      }
    }
  });
};

// Retrieve cached properties merged with their queued readings if any
export const getCachedProperties = async () => {
  const database = getDb();
  const rows = await database.getAllAsync(`
    SELECT p.*, r.reading_value, COALESCE(r.status_code, p.reading_status) as reading_status, r.photo_url, r.note, r.is_synced, r.id as queued_reading_id
    FROM properties p
    LEFT JOIN (
      SELECT id, assignment_id, reading_value, status_code, photo_url, note, is_synced, MAX(submitted_at) as submitted_at
      FROM readings_queue
      WHERE is_synced = 0
      GROUP BY assignment_id
    ) r ON p.assignment_id = r.assignment_id
    ORDER BY CAST(p.serial_no AS INTEGER) ASC
  `);
  return rows;
};

export const updatePropertyStatus = async (assignmentId: string, status: string): Promise<void> => {
  recordLocalSubmit(assignmentId, status);
  return withWriteLock(async () => {
    const database = getDb();
    await database.runAsync(
      `UPDATE properties SET reading_status = ? WHERE assignment_id = ?`,
      [status, assignmentId]
    );
  });
};

// Queue a reading for offline upload
export const queueReading = async (reading: {
  assignment_id: string;
  idempotency_key: string;
  reading_value?: string | null;
  status_code: string;
  photo_url?: string | null;
  note?: string | null;
  gps_lat?: number | null;
  gps_lng?: number | null;
  gps_accuracy?: number | null;
  submitted_at: string;
}) => {
  recordLocalSubmit(reading.assignment_id, reading.status_code);
  return withWriteLock(async () => {
    const database = getDb();
    const uuid = reading.idempotency_key;

    await database.runAsync(
      `INSERT OR REPLACE INTO readings_queue (
        id, assignment_id, idempotency_key, reading_value, status_code, photo_url, note, gps_lat, gps_lng, gps_accuracy, submitted_at, is_synced
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        uuid,
        reading.assignment_id,
        reading.idempotency_key,
        reading.reading_value !== undefined ? reading.reading_value : null,
        reading.status_code,
        reading.photo_url || null,
        reading.note || null,
        reading.gps_lat || null,
        reading.gps_lng || null,
        reading.gps_accuracy || null,
        reading.submitted_at
      ]
    );
  });
};

// Retrieve all unsynced readings in the queue
export const getUnsyncedReadings = async () => {
  const database = getDb();
  const rows = await database.getAllAsync(
    'SELECT * FROM readings_queue WHERE is_synced = 0'
  );
  return rows;
};

// Mark matching readings as synced (or delete them to keep the file small)
export const markReadingsAsSynced = async (idempotencyKeys: string[]) => {
  return withWriteLock(async () => {
    const database = getDb();
    for (const key of idempotencyKeys) {
      // ponytail: delete to save storage space on device after confirmation
      await database.runAsync(
        'DELETE FROM readings_queue WHERE idempotency_key = ?',
        [key]
      );
    }
  });
};

// Update the photo_url of a queued reading once uploaded to R2
export const updateQueuedReadingPhoto = async (idempotencyKey: string, photoUrl: string) => {
  return withWriteLock(async () => {
    const database = getDb();
    await database.runAsync(
      'UPDATE readings_queue SET photo_url = ? WHERE idempotency_key = ?',
      [photoUrl, idempotencyKey]
    );
  });
};

const _reconcileQueueWithServer = async (database: SQLite.SQLiteDatabase, serverAssignments: any[]) => {
  if (!serverAssignments || serverAssignments.length === 0) return;
  try {
    await database.runAsync('DELETE FROM readings_queue WHERE is_synced = 1');
    const completedAssignments = serverAssignments.filter(a => a.reading_status);
    for (const a of completedAssignments) {
      await database.runAsync(
        'DELETE FROM readings_queue WHERE assignment_id = ?',
        [a.assignment_id]
      );
    }
  } catch (err) {
    console.warn('reconcileQueueWithServer error:', err);
  }
};

// Reconcile local queue with server assignments: drop already-synced rows and server-completed items
export const reconcileQueueWithServer = async (serverAssignments: any[]) => {
  if (!serverAssignments || serverAssignments.length === 0) return;
  return withWriteLock(async () => {
    const database = getDb();
    await _reconcileQueueWithServer(database, serverAssignments);
  });
};

export const getPropertyById = async (id: string) => {
  const database = getDb();
  const rows = await database.getAllAsync('SELECT * FROM properties WHERE id = ?', [id]);
  if (rows.length > 0) {
    return rows[0];
  }
  return null;
};

// Retrieve app build version from SQLite meta table
export const getStoredVersion = async (): Promise<string | null> => {
  const database = getDb();
  try {
    const row: any = await database.getFirstAsync(
      "SELECT value FROM meta WHERE key = 'app_build_version'"
    );
    return row ? row.value : null;
  } catch (e) {
    return null;
  }
};

// Update app build version in SQLite meta table
export const setStoredVersion = async (version: string) => {
  const database = getDb();
  await database.runAsync(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('app_build_version', ?)",
    [version]
  );
};

// Retrieve persistent auth credentials from SQLite meta table
export const getStoredAuth = async (): Promise<{ user: any; token: string; server?: 'main' | 'vendor2' } | null> => {
  const database = getDb();
  try {
    const row: any = await database.getFirstAsync(
      "SELECT value FROM meta WHERE key = 'auth_data'"
    );
    if (row && row.value) {
      return JSON.parse(row.value);
    }
    return null;
  } catch (e) {
    return null;
  }
};

// Save persistent auth credentials to SQLite meta table
export const setStoredAuth = async (user: any, token: string, server: 'main' | 'vendor2' = 'main'): Promise<void> => {
  const database = getDb();
  await database.runAsync(
    "INSERT OR REPLACE INTO meta (key, value) VALUES ('auth_data', ?)",
    [JSON.stringify({ user, token, server })]
  );
};

// Delete persistent auth credentials from SQLite meta table
export const clearStoredAuth = async (): Promise<void> => {
  const database = getDb();
  await database.runAsync("DELETE FROM meta WHERE key = 'auth_data'");
};

