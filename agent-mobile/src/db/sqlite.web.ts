import { Platform } from 'react-native';

export const initDb = async () => {
  console.log('Web environment detected: SQLite mock init.');
  if (!localStorage.getItem('fieldwatt_properties')) {
    localStorage.setItem('fieldwatt_properties', JSON.stringify([]));
  }
  if (!localStorage.getItem('fieldwatt_readings_queue')) {
    localStorage.setItem('fieldwatt_readings_queue', JSON.stringify([]));
  }
  return {} as any; // mock ref
};

export const getDb = () => {
  return {} as any;
};

const recentLocalSubmits = new Map<string, { status: string; at: number }>();

const recordLocalSubmit = (assignmentId: string, status: string) => {
  recentLocalSubmits.set(assignmentId, { status, at: Date.now() });
};

// Cache today's assignments locally
export const saveProperties = async (
  properties: any[],
  _preserveStatus = false,
  fetchStartedAt = Date.now()
) => {
  if (!properties) return;
  if (properties.length === 0) {
    localStorage.setItem('fieldwatt_properties', JSON.stringify([]));
    return;
  }

  const queue = JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
  const queuedMap = new Map<string, string>();
  for (const q of queue) {
    if (q.assignment_id && q.status_code) queuedMap.set(q.assignment_id, q.status_code);
  }

  const merged = properties.map((p: any) => {
    let status = p.reading_status || null;
    if (!status) {
      const queuedStatus = queuedMap.get(p.assignment_id);
      if (queuedStatus) {
        status = queuedStatus;
      } else {
        const recent = recentLocalSubmits.get(p.assignment_id);
        if (recent && recent.at >= fetchStartedAt - 10000) {
          status = recent.status;
        }
      }
    }
    return {
      ...p,
      reading_status: status
    };
  });

  localStorage.setItem('fieldwatt_properties', JSON.stringify(merged));
  await reconcileQueueWithServer(properties);
};

// Retrieve cached properties merged with their queued readings if any
export const getCachedProperties = async () => {
  const props = JSON.parse(localStorage.getItem('fieldwatt_properties') || '[]');
  const queue = JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
  
  const rows = props.map((p: any) => {
    const q = queue.find((item: any) => item.assignment_id === p.assignment_id);
    return {
      id: p.property_id || p.id,
      assignment_id: p.assignment_id,
      serial_no: p.serial_no,
      consumer_name: p.consumer_name,
      address: p.address,
      meter_no: p.meter_no,
      property_type: p.property_type,
      lat: p.property_lat ? parseFloat(p.property_lat) : p.lat,
      lng: p.property_lng ? parseFloat(p.property_lng) : p.lng,
      area_name: p.area_name || null,
      society: p.society || null,
      sub_society: p.sub_society || null,
      building_code: p.building_code || null,
      bp_no: p.bp_no || null,
      phone_number: p.phone_number || null,
      reading_value: q ? q.reading_value : null,
      reading_status: q ? q.status_code : p.reading_status || null,
      photo_url: q ? q.photo_url : null,
      note: q ? q.note : null,
      is_synced: 0,
      queued_reading_id: q ? q.id : null
    };
  });

  // Sort by serial_no cast to integer
  return rows.sort((a: any, b: any) => parseInt(a.serial_no) - parseInt(b.serial_no));
};

export const updatePropertyStatus = async (assignmentId: string, status: string): Promise<void> => {
  recordLocalSubmit(assignmentId, status);
  const raw = localStorage.getItem('fieldwatt_properties');
  if (!raw) return;
  const props = JSON.parse(raw);
  const updated = props.map((p: any) =>
    p.assignment_id === assignmentId ? { ...p, reading_status: status } : p
  );
  localStorage.setItem('fieldwatt_properties', JSON.stringify(updated));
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
  const queue = JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
  // Filter old entry if exists to emulate replace
  const filtered = queue.filter((item: any) => item.assignment_id !== reading.assignment_id);
  filtered.push(reading);
  localStorage.setItem('fieldwatt_readings_queue', JSON.stringify(filtered));
};

// Retrieve all unsynced readings in the queue
export const getUnsyncedReadings = async () => {
  return JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
};

// Mark matching readings as synced (or delete them to keep the file small)
export const markReadingsAsSynced = async (idempotencyKeys: string[]) => {
  const queue = JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
  const filtered = queue.filter((item: any) => !idempotencyKeys.includes(item.idempotency_key));
  localStorage.setItem('fieldwatt_readings_queue', JSON.stringify(filtered));
};

export const updateQueuedReadingPhoto = async (idempotencyKey: string, photoUrl: string) => {
  const queue = JSON.parse(localStorage.getItem('fieldwatt_readings_queue') || '[]');
  const updated = queue.map((item: any) =>
    item.idempotency_key === idempotencyKey ? { ...item, photo_url: photoUrl } : item
  );
  localStorage.setItem('fieldwatt_readings_queue', JSON.stringify(updated));
};

export const reconcileQueueWithServer = async (serverAssignments: any[]) => {
  if (!serverAssignments || serverAssignments.length === 0) return;
  const raw = localStorage.getItem('fieldwatt_readings_queue');
  if (!raw) return;
  const queue = JSON.parse(raw);
  const completedAssignmentIds = new Set(
    serverAssignments.filter((a: any) => a.reading_status).map((a: any) => a.assignment_id)
  );
  const filtered = queue.filter((item: any) => item.is_synced !== 1 && !completedAssignmentIds.has(item.assignment_id));
  localStorage.setItem('fieldwatt_readings_queue', JSON.stringify(filtered));
};

export const getPropertyById = async (id: string) => {
  const props = JSON.parse(localStorage.getItem('fieldwatt_properties') || '[]');
  const found = props.find((p: any) => p.property_id === id || p.id === id);
  if (found) {
    return {
      ...found,
      id: found.property_id || found.id
    };
  }
  return null;
};

export const getStoredAgentId = async (): Promise<string | null> => {
  return localStorage.getItem('fieldwatt_current_agent_id');
};

export const setStoredAgentId = async (agentId: string) => {
  localStorage.setItem('fieldwatt_current_agent_id', agentId);
};

export const getStoredServer = async (): Promise<'main' | 'vendor2'> => {
  return localStorage.getItem('fieldwatt_current_server') === 'vendor2' ? 'vendor2' : 'main';
};

export const setStoredServer = async (server: 'main' | 'vendor2') => {
  localStorage.setItem('fieldwatt_current_server', server);
};

export const clearPropertiesCache = async () => {
  localStorage.removeItem('fieldwatt_properties');
  localStorage.removeItem('fieldwatt_readings_queue');
  console.log('Web mock cache wiped — agent identity changed.');
};

export const clearCachedPropertiesForSociety = async (societyName: string): Promise<void> => {
  const all = (await getCachedProperties()) as any[];
  const filtered = all.filter(p => (p.society || '').trim() !== societyName.trim());
  localStorage.setItem('fieldwatt_properties', JSON.stringify(filtered));
};

export const clearReadingsQueue = async (): Promise<void> => {
  localStorage.removeItem('fieldwatt_readings_queue');
  console.log('Web readings queue wiped.');
};

export const getStoredVersion = async (): Promise<string | null> => {
  return localStorage.getItem('fieldwatt_app_build_version');
};

export const setStoredVersion = async (version: string) => {
  localStorage.setItem('fieldwatt_app_build_version', version);
};

export const getStoredAuth = async (): Promise<{ user: any; token: string; server?: 'main' | 'vendor2' } | null> => {
  const data = localStorage.getItem('fieldwatt_auth');
  return data ? JSON.parse(data) : null;
};

export const setStoredAuth = async (user: any, token: string, server: 'main' | 'vendor2' = 'main'): Promise<void> => {
  localStorage.setItem('fieldwatt_auth', JSON.stringify({ user, token, server }));
};

export const clearStoredAuth = async (): Promise<void> => {
  localStorage.removeItem('fieldwatt_auth');
};

