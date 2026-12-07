import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { upgradeWebSocket, websocket } from 'hono/bun';

import loginRoute from './routes/login';
import metersRoute from './routes/meters';
import controlsRoute from './routes/controls';
import { getDbConnection } from './db';
import {
  getAuthorizedOutputMeterIds,
  AuthorizationConfigurationError,
} from './utils/authorization';

const app = new Hono();

app.use('/api/*', cors());

app.route('/api/login', loginRoute);
app.route('/api/meters', metersRoute);
app.route('/api/controls', controlsRoute);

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

app.get(
  '/ws',
  upgradeWebSocket(() => ({
    async onMessage(event, ws) {
      try {
        const message = JSON.parse(event.data.toString());

        if (message.type !== 'status_request') return;

        if (
          typeof message.client !== 'string' ||
          !/^[a-zA-Z0-9_]+$/.test(message.client.trim()) ||
          !Array.isArray(message.comports) ||
          !message.comports.every(
            (value: unknown) =>
              typeof value === 'string' &&
              value.trim().length > 0 &&
              value.length <= 45
          )
        ) {
          ws.send(JSON.stringify({
            success: false,
            error: 'Invalid status request',
          }));
          return;
        }

        const comports: string[] = [
          ...new Set<string>(message.comports),
        ];

        if (comports.length === 0) {
          ws.send(JSON.stringify({ success: true, data: [] }));
          return;
        }

        const database = message.client.trim().toLowerCase();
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
          ws.send(JSON.stringify({
            success: false,
            error: `Missing required tables in ${database}: ${missingTables.join(', ')}`,
            missingTables,
          }));
          return;
        }
        if (typeof message.token !== 'string' || !message.token.trim()) {
          ws.send(JSON.stringify({
            success: false,
            error: 'Please log in again.',
          }));
          return;
        }

        const [users]: any = await db.execute(
          `SELECT userid
          FROM usermaster
          WHERE accessrights = ?
          LIMIT 1`,
          [message.token]
        );

        if (users.length === 0) {
          ws.send(JSON.stringify({
            success: false,
            error: 'Invalid session. Please log in again.',
          }));
          return;
        }
        const userId = users[0].userid;
        const placeholders = comports.map(() => '?').join(',');

        // deviceid stores control_id under the current convention.
        const [controlRows]: any = await db.execute(
         `
            SELECT
              cm.control_id,
              cm.comport,
              cm.control_number,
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
            WHERE cm.comport IN (${placeholders})
          `,
          comports
        );

        // Filter WebSocket results by the user's assigned output meters;
        // client-supplied comport values alone are not authorization.
        const controlIds = controlRows
          .map((control: any) => Number(control.control_id))
          .filter((id: number) => Number.isSafeInteger(id) && id > 0);
        let authorizedControlRows: any[] = [];

        if (controlIds.length > 0) {
          const controlIdPlaceholders = controlIds.map(() => '?').join(',');
          const [outputMappings]: any = await db.execute(
            `SELECT
               cm.control_id,
               cm.comport,
               config.meter_primary_id
             FROM control_master cm
             JOIN meter_output_command_master config
               ON config.comport = cm.comport
              AND config.output_index = cm.control_number
              AND config.command_type IN ('ON', 'OFF')
             WHERE cm.control_id IN (${controlIdPlaceholders})
               AND cm.comport <> 'OFFLINE-DEMO'`,
            controlIds
          );

          const mappingsByControl = new Map<string, Map<string, string>>();
          for (const mapping of outputMappings) {
            const controlKey = String(mapping.control_id);
            const meterId = String(mapping.meter_primary_id ?? '').trim();
            if (!/^\d+$/.test(meterId) || Number(meterId) <= 0) continue;
            if (!mappingsByControl.has(controlKey)) {
              mappingsByControl.set(controlKey, new Map());
            }
            mappingsByControl.get(controlKey)!.set(
              meterId,
              String(mapping.comport)
            );
          }

          const accessEntries = [...mappingsByControl.entries()]
            .filter(([, meters]) => meters.size === 1)
            .map(([, meters]) => {
              const [meterId, comport] = [...meters.entries()][0];
              return { meterId, comport };
            });
          const authorizedMeterIds = await getAuthorizedOutputMeterIds(
            db,
            database,
            userId,
            accessEntries
          );

          authorizedControlRows = controlRows.filter((control: any) => {
            const meters = mappingsByControl.get(String(control.control_id));
            if (!meters || meters.size !== 1) return false;
            return authorizedMeterIds.has([...meters.keys()][0]);
          });
        }

        const meterIds: number[] = [
        ...new Set<number>(
          authorizedControlRows
            .map((control: any) => control.sensing_meter_primary_id)
            .filter((id: any) => id != null)
            .map((id: any) => Number(id))
            .filter((id: number) => Number.isSafeInteger(id) && id > 0)
        ),
      ];

        const readingsByMeter =
          new Map<string, Record<string, any>>();

        if (meterIds.length > 0) {
          const meterPlaceholders =
            meterIds.map(() => '?').join(',');

          const [readingRows]: any = await db.execute(
            `SELECT *
             FROM currentreading
             WHERE meter_primary_id IN (${meterPlaceholders})`,
            meterIds
          );

          for (const reading of readingRows) {
            readingsByMeter.set(
              String(reading.meter_primary_id),
              reading
            );
          }
        }

        const statusData = authorizedControlRows.map((control: any) => {
          let isActualOn: boolean | null = null;
          let actualStatus: string | null = null;

          const reading = readingsByMeter.get(
            String(control.sensing_meter_primary_id)
          );

          const columnName = String(
            control.sensing_column_name ?? ''
          ).trim().toLowerCase();

          if (reading && columnName) {
            const actualKey = Object.keys(reading).find(
              (key) => key.toLowerCase() === columnName
            );

            if (actualKey && reading[actualKey] != null) {
              const value = reading[actualKey];

              actualStatus = String(value).trim();

              const matchesOn =
                statusMatches(value, control.on_status);

              const matchesOff =
                statusMatches(value, control.off_status);

              if (matchesOn && !matchesOff) {
                isActualOn = true;
              } else if (matchesOff && !matchesOn) {
                isActualOn = false;
              }
            }
          }

          return {
            control_id: control.control_id,
            isActualOn,
            actualStatus,
            isPending: Number(control.pending_flag) === 1,
            requestedCommand: null,
          };
        });

        ws.send(JSON.stringify({
          success: true,
          data: statusData,
        }));
      } catch (error) {
        console.error('WebSocket status error:', error);

        ws.send(JSON.stringify({
          success: false,
          error: error instanceof AuthorizationConfigurationError
            ? error.message
            : 'Could not load control status',
        }));
      }
    },
  }))
);

export default {
  port: 3014,
  fetch: app.fetch,
  websocket,
};