import { Hono } from 'hono';
import { getDbConnection } from '../db';

const metersRoute = new Hono();

// Compare values such as "1" and "1.000".
// Missing or empty values must not be treated as zero.
function statusMatches(actual: unknown, expected: unknown): boolean {
  if (actual == null || expected == null) return false;

  const actualText = String(actual).trim();
  const expectedText = String(expected).trim();

  if (!actualText || !expectedText) return false;
  if (actualText === expectedText) return true;

  const actualNumber = Number(actualText);
  const expectedNumber = Number(expectedText);

  return (
    Number.isFinite(actualNumber) &&
    Number.isFinite(expectedNumber) &&
    actualNumber === expectedNumber
  );
}

metersRoute.post('/', async (c) => {
  try {
    const { client, token } = await c.req.json();

    if (
      typeof client !== 'string' ||
      !/^[a-zA-Z0-9_]+$/.test(client.trim()) ||
      typeof token !== 'string' ||
      !token.trim()
    ) {
      return c.json(
        { error: 'Invalid database name or missing token' },
        400
      );
    }

    const database = client.trim();
    const db = await getDbConnection(database);
    const requiredTables = [
      'usermaster',
      'control_master',
      'currentreading',
      'remote_control_queue',
      'remote_control',
      'remote_control_log',
      'meter_output_command_master',
    ];

    const placeholders = requiredTables.map(() => '?').join(',');

    const [tableRows]: any = await db.execute(
      `SELECT TABLE_NAME AS table_name
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME IN (${placeholders})`,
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
        {
          success: false,
          error: `Missing required tables in ${database}: ${missingTables.join(', ')}`,
          missingTables,
        },
        503
      );
    }

    // Keep the existing session check for this step.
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

    // Pending depends on command-table contents,
    // independently of the actual ON/OFF reading.
   const [controls]: any = await db.execute(`
      SELECT
        cm.control_id,
        cm.comport,
        cm.control_number,
        cm.control_name,
        cm.sensing_meter_primary_id,
        cm.sensing_column_name,
        cm.on_status,
        cm.off_status,
        EXISTS (
          SELECT 1
          FROM (
            SELECT deviceid
            FROM remote_control
            WHERE LOWER(TRIM(COALESCE(sendprotocol, ''))) <> 'set rtc'

            UNION ALL

            SELECT deviceid
            FROM remote_control_queue
            WHERE LOWER(TRIM(COALESCE(sendprotocol, ''))) <> 'set rtc'
          ) pending
          WHERE (
            cm.comport = 'OFFLINE-DEMO'
            AND BINARY pending.deviceid =
                BINARY CAST(cm.control_id AS CHAR)
          )
          OR (
            cm.comport <> 'OFFLINE-DEMO'
            AND EXISTS (
              SELECT 1
              FROM meter_output_command_master config
              WHERE config.comport = cm.comport
                AND config.output_index = cm.control_number
                AND config.command_type IN ('ON', 'OFF')
                AND BINARY pending.deviceid =
                    BINARY CAST(config.meter_primary_id AS CHAR)
            )
          )
        ) AS pending_flag
      FROM control_master cm
      ORDER BY cm.comport, cm.control_number
    `);

    const meterIds: number[] = [
      ...new Set<number>(
        controls
          .map((control: any) => control.sensing_meter_primary_id)
          .filter((id: any) => id != null)
          .map((id: any) => Number(id))
          .filter((id: number) => Number.isSafeInteger(id) && id > 0)
      ),
    ];

    const readingsByMeter = new Map<string, Record<string, any>>();

    if (meterIds.length > 0) {
      const placeholders = meterIds.map(() => '?').join(',');

      const [readings]: any = await db.execute(
        `SELECT *
         FROM currentreading
         WHERE meter_primary_id IN (${placeholders})`,
        meterIds
      );

      for (const reading of readings) {
        readingsByMeter.set(
          String(reading.meter_primary_id),
          reading
        );
      }
    }

    const grouped = new Map<string, any>();

    for (const control of controls) {
      const comport = String(control.comport);

      if (!grouped.has(comport)) {
        grouped.set(comport, {
          gateway_id: comport,
          gateway_name: `Datalogger ${comport}`,
          comport,
          sectionid: null,
          sectionname: database.toUpperCase(),
          controls: [],
        });
      }

      let isActualOn: boolean | null = null;
      let actualStatus: string | null = null;

      const reading = readingsByMeter.get(
        String(control.sensing_meter_primary_id)
      );

      const columnName = String(
        control.sensing_column_name ?? ''
      ).trim().toLowerCase();

      if (reading && columnName) {
        // Find the column without inserting its name into SQL.
        const actualKey = Object.keys(reading).find(
          (key) => key.toLowerCase() === columnName
        );

        if (actualKey && reading[actualKey] != null) {
          const value = reading[actualKey];

          actualStatus = String(value).trim();

          const matchesOn = statusMatches(value, control.on_status);
          const matchesOff = statusMatches(value, control.off_status);

          // Ambiguous or unrecognized values stay unknown.
          if (matchesOn && !matchesOff) {
            isActualOn = true;
          } else if (matchesOff && !matchesOn) {
            isActualOn = false;
          }
        }
      }

      const { pending_flag, ...controlDetails } = control;

      grouped.get(comport).controls.push({
        ...controlDetails,
        isActualOn,
        actualStatus,
        isPending: Number(pending_flag) === 1,

        // Command tables have no command_type column.
        // Leave unknown until command resolution is implemented.
        requestedCommand: null,
      });
    }

    return c.json({
      success: true,
      data: [...grouped.values()],
    });
  } catch (error: any) {
      console.error('Meters API error:', error);

      if (
        error instanceof Error &&
        (
          error.message === 'Database is not allowed' ||
          error.message === 'A valid database name is required'
        )
      ) {
        return c.json({ error: error.message }, 400);
      }

      return c.json(
        { error: 'Could not load control status' },
        500
      );
    }
});

export default metersRoute;