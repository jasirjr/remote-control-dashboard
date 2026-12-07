import { Hono } from 'hono';
import { getDbConnection } from '../db';
import { buildCommandPacket } from '../utils/commandPacket';
import { AuthorizationConfigurationError } from '../utils/authorization';
import * as mysql from 'mysql2/promise';

const controlsRoute = new Hono();
const processingDevices = new Set<string>();
// Create the API Endpoint to process the command
controlsRoute.post('/send-command', async (c) => {
  let processingKey: string | null = null;
  let lockConnection: mysql.Connection | null = null;
  let lockName: string | null = null;
  try {
    let body: unknown;

    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request' }, 400);
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Invalid JSON request' }, 400);
    }

    const { client, token, control_id, command_type } =
      body as Record<string, unknown>;
    const controlId = Number(control_id);

    if (
      typeof client !== 'string' ||
      !/^[a-zA-Z0-9_]+$/.test(client.trim()) ||
      !Number.isSafeInteger(controlId) ||
      controlId <= 0 ||
      (typeof command_type !== 'string' ||
      !['ON', 'OFF'].includes(command_type))
    ) {
      return c.json({ error: 'Invalid command request' }, 400);
    }

    const database = client.trim().toLowerCase();
    const db = await getDbConnection(database);
    const requiredTables = [
        'usermaster',
        'control_master',
        'currentreading',
        'remote_control_queue',
        'remote_control',
        'remote_control_log',
        'meter_output_command_master',
        'remote_control_protocol_master',
      ];

      const tablePlaceholders = requiredTables.map(() => '?').join(',');

      const [tableRows]: any = await db.execute(
        `SELECT TABLE_NAME AS table_name
        FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = ?
          AND TABLE_NAME IN (${tablePlaceholders})`,
        [database, ...requiredTables]
      );

      const existingTables = new Set(
        tableRows.map((row: any) => String(row.table_name))
      );

      const missingTables = requiredTables.filter(
        table => !existingTables.has(table)
      );

      if (missingTables.length > 0) {
        return c.json(
          {error: `Missing required tables in ${database}: ${missingTables.join(', ')}`,
            success: false,
            
            missingTables,
          },
          503
        );
      }
    if (typeof token !== 'string' || !token.trim()) {
      return c.json({ error: 'Please log in again.' }, 401);
    }

    const [users]: any = await db.execute(
      `SELECT userid
      FROM usermaster
      WHERE accessrights = ?
      LIMIT 1`,
      [token]
    );

    if (users.length === 0) {
      return c.json({ error: 'Invalid session. Please log in again.' }, 401);
    }

    // Resolve the control details on the backend.
    const [controls]: any = await db.execute(
      `SELECT
         control_id,
         comport,
         control_number,
         sensing_meter_primary_id
       FROM control_master
       WHERE control_id = ?`,
      [controlId]
    );

    if (controls.length === 0) {
      return c.json({ error: 'Control not found' }, 404);
    }

    const control = controls[0];
    let deviceId = String(control.control_id);

    if (control.comport === 'OFFLINE-DEMO') {
      // Demo controls have no real assigned output meter. Do not let the
      // demo-mode switch bypass the same user-to-meter authorization rule.
      return c.json({ error: 'This control is not assigned to your account' }, 403);
    }

    if (control.comport !== 'OFFLINE-DEMO') {
      const [mappings]: any = await db.execute(
        `SELECT meter_primary_id
        FROM meter_output_command_master
        WHERE comport = ?
          AND output_index = ?
          AND command_type = ?`,
        [control.comport, control.control_number, command_type]
      );

      if (mappings.length !== 1) {
        return c.json(
          { error: 'Exactly one command configuration is required' },
          422
        );
      }

      const outputMeterId = Number(mappings[0].meter_primary_id);

      if (!Number.isSafeInteger(outputMeterId) || outputMeterId <= 0) {
        return c.json(
          { error: 'Invalid output meter ID in command configuration' },
          422
        );
      }

      deviceId = String(outputMeterId);
    }

    // Separate connection for the device-level database lock
    const { DB_HOST, DB_USER, DB_PASSWORD, DB_PORT } = Bun.env;

    lockConnection = await mysql.createConnection({
      host: DB_HOST,
      port: Number(DB_PORT ?? '3306'),
      user: DB_USER,
      password: DB_PASSWORD,
      database,
      connectTimeout: 10000,
    });

    // MySQL lock names must fit within 64 characters.
    // Use a short, unique lock name for database + device.
    lockName = `rc:${database}:${deviceId}`;

    if (lockName.length > 64) {
      return c.json({ error: 'Device lock identifier is too long' }, 422);
    }

    const [lockRows]: any = await lockConnection.query(
      'SELECT GET_LOCK(?, 5) AS acquired',
      [lockName]
    );

    if (Number(lockRows[0]?.acquired) !== 1) {
      return c.json(
        { error: 'Device is busy. Please retry.' },
        409
      );
    }
    
    const key = `${database}:${deviceId}`;

      if (processingDevices.has(key)) {
        return c.json(
          { error: 'Another request is processing this device. Please retry.' },
          409
        );
      }

      processingDevices.add(key);
      processingKey = key;
    
    // RTC commands should not block ON/OFF controls.
    // Other pending commands must continue to block new commands.
    const [pendingRows]: any = await db.execute(
      `SELECT (
         EXISTS (
           SELECT 1 FROM remote_control
           WHERE BINARY deviceid = BINARY ?
             AND LOWER(TRIM(sendprotocol)) <> 'set rtc'
         )
         OR EXISTS (
           SELECT 1 FROM remote_control_queue
           WHERE BINARY deviceid = BINARY ?
             AND LOWER(TRIM(sendprotocol)) <> 'set rtc'
         )
       ) AS is_pending`,
      [deviceId, deviceId]
    );


    if (Number(pendingRows[0].is_pending) === 1) {
      return c.json(
        { error: 'This control already has a pending command' },
        409
      );
    }

    // Offline demonstration only.
    // Keep the real device sender stopped during this test.
    if (control.comport === 'OFFLINE-DEMO') {
      if (Bun.env.OFFLINE_DEMO_ENABLED !== 'true') {
        return c.json(
          { error: 'Offline demo mode is disabled' },
          403
        );
      }

      if (Number(control.sensing_meter_primary_id) !== 999001) {
        return c.json(
          { error: 'This control is not linked to the demo meter' },
          422
        );
      }

      const simulationProtocol = `SIMULATION_ONLY_${command_type}`;

      await db.execute(
        `INSERT INTO remote_control_queue
         (
           deviceid,
           sendprotocol,
           user,
           automanual,
           meterassociateid,
           description
         )
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          deviceId,
          simulationProtocol,
          'demo',
          1,
          999001,
          `Offline simulation: Output ${control.control_number} ${command_type}`,
        ]
      );

      return c.json(
        {
          success: true,
          message: 'Offline simulation command queued',
          simulation: true,
          control_id: controlId,
          isPending: true,
          requestedCommand: command_type,
        },
        202
      );
    }

    // The output meter comes from command configuration.
    // It is not necessarily the same as the sensing meter.
    const [configs]: any = await db.execute(
      `SELECT
         command_id,
         comport,
         meter_primary_id,
         start_address,
         output_action,
         protocol_id
       FROM meter_output_command_master
       WHERE comport = ?
         AND output_index = ?
         AND command_type = ?`,
      [control.comport, control.control_number, command_type]
    );

    if (configs.length === 0) {
      return c.json(
        { error: 'ON/OFF command configuration has not been added' },
        404
      );
    }

    if (configs.length !== 1) {
      return c.json(
        { error: 'Multiple command configurations match this control' },
        409
      );
    }

    const config = configs[0];

    // Re-check the exact command configuration used to build the packet.
    // This prevents a changed meter mapping from bypassing the earlier check.
    if (String(config.meter_primary_id) !== deviceId) {
      return c.json(
        { error: 'Command configuration changed. Please retry.' },
        409
      );
    }
    const [protocols]: any = await db.execute(
      `SELECT protocol_id, protocol_name
      FROM remote_control_protocol_master
      WHERE protocol_id = ? AND isactive = 1`,
      [config.protocol_id]
    );

    if (protocols.length === 0) {
      return c.json(
        { error: 'An active response protocol configuration is required' },
        422
      );
    }

    // Generate command according to configured protocol
    let protocol: string;

    try {
      protocol = buildCommandPacket({
        protocol_name: protocols[0].protocol_name,
        start_address: config.start_address,
        comport: config.comport,
        output_action: config.output_action,
      });
    } catch (error) {
      console.error('Invalid command configuration:', error);

      return c.json(
        { error: 'Invalid command protocol configuration' },
        422
      );
    }

    // Queue the command; do not change currentreading.
    await db.execute(
      `INSERT INTO remote_control_queue
       (
         deviceid,
         sendprotocol,
         user,
         automanual,
         meterassociateid,
         description
       )
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        deviceId,
        protocol,
        'admin',
        1,
        config.meter_primary_id,
        `Output ${control.control_number} ${command_type} command queued`,
      ]
    );

    return c.json({
      success: true,
      message: 'Command queued',
      control_id: controlId,
      isPending: true,
      requestedCommand: command_type,
    });
  } catch (error: any) {
    console.error('Send command error:', error);

    if (error instanceof AuthorizationConfigurationError) {
      return c.json({ error: error.message }, 503);
    }

    if (error.code === 'ER_DUP_ENTRY') {
      return c.json(
        { error: 'This command is already queued' },
        409
      );
    }

        return c.json({ error: 'Could not queue command' }, 500);
  } finally {
      if (processingKey !== null) {
        processingDevices.delete(processingKey);
      }

      if (lockConnection) {
        try {
          if (lockName) {
            await lockConnection.query(
              'SELECT RELEASE_LOCK(?)',
              [lockName]
            );
          }
        } catch (error) {
          console.error('Could not release device lock:', error);
        } finally {
          await lockConnection.end().catch(() => {});
        }
      }
    }
});

controlsRoute.post('/history', async (c) => {
  try {
    const { client, token, control_id } = await c.req.json();

    const controlId = Number(control_id);

    if (
      typeof client !== 'string' ||
      !/^[a-zA-Z0-9_]+$/.test(client.trim()) ||
      !Number.isSafeInteger(controlId) ||
      controlId <= 0
    ) {
      return c.json({ error: 'Invalid history request' }, 400);
    }

    if (typeof token !== 'string' || !token.trim()) {
      return c.json({ error: 'Please log in again.' }, 401);
    }

    const database = client.trim().toLowerCase();
    const db = await getDbConnection(database);

    const [users]: any = await db.execute(
      `SELECT userid
       FROM usermaster
       WHERE accessrights = ?
       LIMIT 1`,
      [token]
    );

    if (users.length === 0) {
      return c.json(
        { error: 'Invalid session. Please log in again.' },
        401
      );
    }
    const [controls]: any = await db.execute(
      `SELECT
         control_id,
         control_name,
         comport,
         control_number
       FROM control_master
       WHERE control_id = ?
       LIMIT 1`,
      [controlId]
    );

    if (controls.length === 0) {
      return c.json({ error: 'Control not found' }, 404);
    }

    const control = controls[0];

    const [mappings]: any = await db.execute(
      `SELECT DISTINCT meter_primary_id
       FROM meter_output_command_master
       WHERE comport = ?
         AND output_index = ?`,
      [control.comport, control.control_number]
    );

    if (mappings.length !== 1) {
      return c.json({
        success: true,
        history: [],
      });
    }

    const deviceId = String(mappings[0].meter_primary_id);

    const [history]: any = await db.execute(
      `SELECT
         deviceid,
         sendprotocol,
         DATE_FORMAT(created_date, '%Y-%m-%d %H:%i:%s') AS created_date,
         DATE_FORMAT(sent_date, '%Y-%m-%d %H:%i:%s') AS sent_date,
         DATE_FORMAT(ack_date, '%Y-%m-%d %H:%i:%s') AS ack_date,
         user,
         description
       FROM remote_control_log
       WHERE BINARY deviceid = BINARY ?
       ORDER BY ack_date DESC
       LIMIT 50`,
      [deviceId]
    );

    return c.json({
      success: true,
      control_id: controlId,
      control_name: control.control_name,
      device_id: deviceId,
      history,
    });

  } catch (error) {
    console.error('History error:', error);

    if (error instanceof AuthorizationConfigurationError) {
      return c.json({ error: error.message }, 503);
    }

    return c.json(
      { error: 'Could not load control history' },
      500
    );
  }
});

// Administrative cancellation of an unacknowledged RTC command.
// Disabled unless explicitly enabled in .env.
controlsRoute.post('/cancel-rtc', async (c) => {
  try {
    if (Bun.env.RTC_CANCEL_ENABLED !== '1') {
      return c.json({ error: 'RTC cancellation disabled' }, 403);
    }

    const {
      client,
      token,
      deviceid,
      created_date,
      confirm
    } = await c.req.json();

    if (
      !/^[a-zA-Z0-9_]+$/.test(String(client ?? '')) ||
      !/^\d+$/.test(String(deviceid ?? '')) ||
      typeof created_date !== 'string' ||
      !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(created_date) ||
      confirm !== 'CANCEL_UNACKNOWLEDGED_RTC'
    ) {
      return c.json({ error: 'Invalid cancellation request' }, 400);
    }

    const database = String(client).toLowerCase();
    const allowedDatabase = (Bun.env.RTC_CANCEL_DATABASE || '').trim().toLowerCase();

      if (!allowedDatabase || database !== allowedDatabase) {
        return c.json({ error: 'RTC cancellation not allowed for this database' }, 403);
      }
    const db = await getDbConnection(database);

    // Authenticate before any cancellation.
    const [users]: any = await db.execute(
      'SELECT userid FROM usermaster WHERE accessrights = ? LIMIT 1',
      [token]
    );

    if (!users.length) {
      return c.json({ error: 'Unauthorized' }, 401);
    }

    // Authentication is not sufficient authorization.
    // Require an explicitly configured administrator account.
    if (
      !Bun.env.RTC_CANCEL_ADMIN_USERID ||
      String(users[0].userid) !== Bun.env.RTC_CANCEL_ADMIN_USERID
    ) {
      return c.json({ error: 'Administrator required' }, 403);
    }

    const commandText = (
      Bun.env.RTC_CANCEL_COMMAND || 'set rtc'
    ).trim();

    // Use a dedicated connection for this transaction.
    const connection = await mysql.createConnection({
      host: Bun.env.DB_HOST,
      port: Number(Bun.env.DB_PORT || '3306'),
      user: Bun.env.DB_USER,
      password: Bun.env.DB_PASSWORD,
      database,
    });

    try {
      await connection.beginTransaction();

      const [rows]: any = await connection.execute(
        `SELECT *
         FROM remote_control
         WHERE BINARY deviceid = BINARY ?
           AND BINARY sendprotocol = BINARY ?
           AND created_date = ?
           AND ack_date IS NULL
         FOR UPDATE`,
        [String(deviceid), commandText, created_date]
      );

      if (rows.length !== 1) {
        await connection.rollback();
        return c.json(
          { error: 'Exact active RTC command not found' },
          409
        );
      }

      // Archive as administrative cancellation, not device ACK.
      const [archive]: any = await connection.execute(
        `INSERT INTO remote_control_log
         (deviceid, sendprotocol, created_date, sent_date,
          ack_date, user, automanual, meterassociateid, description)
         SELECT deviceid, sendprotocol, created_date, sent_date,
                NULL, user, automanual, meterassociateid,
                'ADMIN CANCELLED - RTC UNACKNOWLEDGED'
         FROM remote_control
         WHERE BINARY deviceid = BINARY ?
           AND BINARY sendprotocol = BINARY ?
           AND created_date = ?
           AND ack_date IS NULL`,
        [String(deviceid), commandText, created_date]
      );

      if (archive.affectedRows !== 1) {
        throw new Error('RTC archival failed');
      }

      const [deleted]: any = await connection.execute(
        `DELETE FROM remote_control
         WHERE BINARY deviceid = BINARY ?
           AND BINARY sendprotocol = BINARY ?
           AND created_date = ?
           AND ack_date IS NULL`,
        [String(deviceid), commandText, created_date]
      );

      if (deleted.affectedRows !== 1) {
        throw new Error('RTC cancellation failed');
      }

      await connection.commit();

      return c.json({
        success: true,
        message: 'RTC command administratively cancelled; not acknowledged'
      });

    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      await connection.end();
    }

  } catch (error) {
    console.error('RTC cancellation error:', error);
    return c.json({ error: 'RTC cancellation failed' }, 500);
  }
});

export default controlsRoute;
