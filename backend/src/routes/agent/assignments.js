const express = require('express');
const router = express.Router();
const db = require('../../db');
const authMiddleware = require('../../middleware/auth');
const { requireAgent } = require('../../middleware/roleGuard');

// GET /agent/assignments - Get current assigned property list for the logged in agent
router.get('/', authMiddleware, requireAgent, async (req, res, next) => {
  try {
    const agentId = req.user.id;
    const safeAgentId = agentId.replace(/'/g, "''");

    // Smart active cycle resolution:
    // 1. For field agents: prefer active cycle where this agent HAS assignments
    // 2. Fallback to any cycle (active or not) where this agent has assignments (most recent first)
    // 3. Final fallback: latest active cycle
    let cycleId = null;

    if (req.user.role !== 'admin') {
      // Try active cycle with assignments first
      const agentCycleRes = await db.query(
        `SELECT asg.cycle_id 
         FROM assignments asg 
         INNER JOIN cycles c ON asg.cycle_id = c.id 
         WHERE asg.agent_id = '${safeAgentId}' AND c.is_active = true 
         ORDER BY c.start_date DESC LIMIT 1`
      );
      if (agentCycleRes.rows.length > 0) {
        cycleId = agentCycleRes.rows[0].cycle_id;
      }

      // ponytail: if agent has no active-cycle assignments, show their most recent work
      // so Kothrud agents (whose September data hasn't been uploaded yet) still see their properties
      if (!cycleId) {
        const fallbackCycleRes = await db.query(
          `SELECT asg.cycle_id 
           FROM assignments asg 
           INNER JOIN cycles c ON asg.cycle_id = c.id 
           WHERE asg.agent_id = '${safeAgentId}'
           ORDER BY c.start_date DESC LIMIT 1`
        );
        if (fallbackCycleRes.rows.length > 0) {
          cycleId = fallbackCycleRes.rows[0].cycle_id;
        }
      }
    }

    if (!cycleId) {
      const defaultCycleRes = await db.query(
        'SELECT id FROM cycles WHERE is_active = true ORDER BY start_date DESC LIMIT 1'
      );
      if (defaultCycleRes.rows.length > 0) {
        cycleId = defaultCycleRes.rows[0].id;
      }
    }

    if (!cycleId) {
      return res.json([]); // Return empty list if no active billing cycle
    }

    const safeCycleId = cycleId.replace(/'/g, "''");
    let queryText = '';

    if (req.user.role === 'admin') {
      // Admins see all properties and assignments (capped at 5000 for performance stability)
      queryText = `
        SELECT 
          asg.id as assignment_id,
          p.id as property_id,
          p.serial_no,
          LTRIM(COALESCE(json_extract(p.raw_sap_data,'$."BP No."'), json_extract(p.raw_sap_data,'$.\"BP NO\"'), json_extract(p.raw_sap_data,'$.\"BP No\"'), json_extract(p.raw_sap_data,'$.\"BP NO.\"'), json_extract(p.raw_sap_data,'$.\"BP\"'), p.serial_no), '0') AS bp_no,
          p.consumer_name,
          p.address,
          p.meter_no,
          p.property_type,
          COALESCE(p.phone_number, json_extract(p.raw_sap_data,'$.\"Mobile No.\"'), json_extract(p.raw_sap_data,'$.\"Mobile\"'), json_extract(p.raw_sap_data,'$.\"Telephone No.\"'), json_extract(p.raw_sap_data,'$.\"Telephone\"'), json_extract(p.raw_sap_data,'$.\"Phone\"'), json_extract(p.raw_sap_data,'$.\"Contact No\"')) AS phone_number,
          p.lat as property_lat,
          p.lng as property_lng,
          p.society,
          p.sub_society,
          p.wing_code as building_code,
          ar.name as area_name,
          r.id as reading_id,
          r.reading_value,
          r.status_code as reading_status,
          r.photo_url,
          r.note,
          r.submitted_at as reading_submitted_at
        FROM properties p
        LEFT JOIN areas ar ON ar.id = p.area_id
        LEFT JOIN assignments asg ON asg.property_id = p.id AND asg.cycle_id = '${safeCycleId}'
        LEFT JOIN readings r ON r.assignment_id = asg.id
        ORDER BY p.serial_no ASC
        LIMIT 5000
      `;
    } else {
      // Standard agents see only their own assignments
      queryText = `
        SELECT 
          asg.id as assignment_id,
          p.id as property_id,
          p.serial_no,
          LTRIM(COALESCE(json_extract(p.raw_sap_data,'$."BP No."'), json_extract(p.raw_sap_data,'$.\"BP NO\"'), json_extract(p.raw_sap_data,'$.\"BP No\"'), json_extract(p.raw_sap_data,'$.\"BP NO.\"'), json_extract(p.raw_sap_data,'$.\"BP\"'), p.serial_no), '0') AS bp_no,
          p.consumer_name,
          p.address,
          p.meter_no,
          p.property_type,
          COALESCE(p.phone_number, json_extract(p.raw_sap_data,'$.\"Mobile No.\"'), json_extract(p.raw_sap_data,'$.\"Mobile\"'), json_extract(p.raw_sap_data,'$.\"Telephone No.\"'), json_extract(p.raw_sap_data,'$.\"Telephone\"'), json_extract(p.raw_sap_data,'$.\"Phone\"'), json_extract(p.raw_sap_data,'$.\"Contact No\"')) AS phone_number,
          p.lat as property_lat,
          p.lng as property_lng,
          p.society,
          p.sub_society,
          p.wing_code as building_code,
          ar.name as area_name,
          latest_r.id as reading_id,
          latest_r.reading_value,
          CASE
            WHEN asg.is_completed = 0 AND (latest_r.status_code IS NULL OR latest_r.status_code != 'reading_taken')
            THEN NULL
            ELSE latest_r.status_code
          END as reading_status,
          latest_r.photo_url,
          latest_r.note,
          latest_r.submitted_at as reading_submitted_at
        FROM assignments asg
        INNER JOIN properties p ON asg.property_id = p.id
        INNER JOIN imports i ON p.import_id = i.id
        INNER JOIN cycles c ON c.label = i.billing_month AND asg.cycle_id = c.id
        LEFT JOIN areas ar ON ar.id = p.area_id
        LEFT JOIN (
          SELECT id, assignment_id, reading_value, status_code, photo_url, note, submitted_at,
                 ROW_NUMBER() OVER(PARTITION BY assignment_id ORDER BY CASE WHEN status_code = 'reading_taken' THEN 0 ELSE 1 END, submitted_at DESC) as rn
          FROM readings
        ) latest_r ON latest_r.assignment_id = asg.id AND latest_r.rn = 1
        WHERE asg.agent_id = '${safeAgentId}' AND c.is_active = true
        ORDER BY p.serial_no ASC
      `;
    }

    const result = await db.query(queryText);
    
    if (req.user.role !== 'admin') {
      // Track attendance check-in for the day (agents only)
      try {
        await db.query(`
          INSERT INTO attendance (agent_id, date, login_time, last_active)
          VALUES ('${safeAgentId}', CURRENT_DATE, NOW(), NOW())
          ON CONFLICT (agent_id, date)
          DO UPDATE SET last_active = NOW()
        `);
      } catch (_) {}
    }

    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

// GET /agent/properties/:id/history - Get last 3 cycles/months history of readings for a property
router.get('/properties/:id/history', authMiddleware, requireAgent, async (req, res, next) => {
  try {
    const propertyId = req.params.id;

    const queryText = `
      SELECT 
        r.id as reading_id,
        r.reading_value,
        r.status_code,
        r.note,
        r.submitted_at,
        c.label as cycle_label
      FROM readings r
      INNER JOIN assignments asg ON r.assignment_id = asg.id
      INNER JOIN cycles c ON asg.cycle_id = c.id
      WHERE asg.property_id = $1
      ORDER BY r.submitted_at DESC
      LIMIT 3
    `;
    const result = await db.query(queryText, [propertyId]);
    res.json(result.rows);
  } catch (error) {
    next(error);
  }
});

// GET /agent/assignments/nearest?lat=&lng= — returns nearest pending assignment by haversine distance
router.get('/nearest', authMiddleware, requireAgent, async (req, res, next) => {
  try {
    const agentId = req.user.id;
    const lat = parseFloat(req.query.lat);
    const lng = parseFloat(req.query.lng);

    const cycleResult = await db.query('SELECT id FROM cycles WHERE is_active = true ORDER BY start_date DESC LIMIT 1');
    if (cycleResult.rows.length === 0) return res.json(null);
    const cycleId = cycleResult.rows[0].id;

    // If GPS not available, return first pending assignment by serial_no
    if (isNaN(lat) || isNaN(lng)) {
      const result = await db.query(`
        SELECT asg.id as assignment_id, p.id as property_id, p.serial_no, p.consumer_name, p.address, p.lat as property_lat, p.lng as property_lng
        FROM assignments asg
        INNER JOIN properties p ON p.id = asg.property_id
        WHERE asg.agent_id = $1 AND asg.cycle_id = $2
          AND asg.is_completed = 0
          AND NOT EXISTS (SELECT 1 FROM readings r WHERE r.assignment_id = asg.id AND r.status_code = 'reading_taken')
        ORDER BY p.serial_no ASC
        LIMIT 1
      `, [agentId, cycleId]);
      return res.json(result.rows[0] || null);
    }

    // SQLite-compatible distance: Euclidean degrees * 111000 m/degree approximation
    // Good enough for ordering nearest ~5km radius
    const result = await db.query(`
      SELECT
        asg.id as assignment_id,
        p.id as property_id,
        p.serial_no,
        p.consumer_name,
        p.address,
        p.lat as property_lat,
        p.lng as property_lng,
        (
          (p.lat - $3) * (p.lat - $3) + (p.lng - $4) * (p.lng - $4)
        ) AS distance_sq
      FROM assignments asg
      INNER JOIN properties p ON p.id = asg.property_id
      WHERE asg.agent_id = $1 AND asg.cycle_id = $2
        AND asg.is_completed = 0
        AND NOT EXISTS (SELECT 1 FROM readings r WHERE r.assignment_id = asg.id AND r.status_code = 'reading_taken')
        AND p.lat IS NOT NULL AND p.lng IS NOT NULL
      ORDER BY distance_sq ASC
      LIMIT 1
    `, [agentId, cycleId, lat, lng]);

    res.json(result.rows[0] || null);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
