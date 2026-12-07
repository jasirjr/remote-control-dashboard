
/**
 * User-to-output-meter authorization.
 *
 * Authorization is based on the output meter configured for the control,
 * not the sensing meter used to display the actual ON/OFF state.
 * Missing authorization tables or ambiguous MAWS gateway mappings fail closed.
 */

export class AuthorizationConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthorizationConfigurationError';
  }
}

export type OutputMeterAccess = {
  meterId: number | string;
  comport: string;
};

export async function getAuthorizedOutputMeterIds(
  db: any,
  database: string,
  userId: number | string,
  requestedMeters: OutputMeterAccess[]
): Promise<Set<string>> {
  const result = new Set<string>();
  const entries = new Map<string, string>();

  for (const item of requestedMeters) {
    const meterId = String(item.meterId ?? '').trim();
    const comport = String(item.comport ?? '').trim();

    if (/^\d+$/.test(meterId) && Number(meterId) > 0 && comport) {
      entries.set(meterId, comport);
    }
  }

  if (entries.size === 0) return result;

  if (database !== 'spzmc' && database !== 'maws') {
    throw new AuthorizationConfigurationError(
      'Authorization is not configured for this database'
    );
  }

  const requiredTables = [
    'meter_primary_master',
    'locationmaster',
    'usermeterassociation',
  ];

  const tablePlaceholders = requiredTables.map(() => '?').join(',');

  const [tableRows]: any = await db.execute(
    `SELECT TABLE_NAME AS table_name
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = ?
        AND TABLE_NAME IN (${tablePlaceholders})`,
    [database, ...requiredTables]
  );

  const existing = new Set(
    tableRows.map((row: any) => String(row.table_name))
  );

  if (requiredTables.some((name) => !existing.has(name))) {
    throw new AuthorizationConfigurationError(
      'Required user-to-meter authorization tables are missing'
    );
  }

  const meterIds = [...entries.keys()];
  const placeholders = meterIds.map(() => '?').join(',');

  // Direct location-based assignment (SPZMC and MAWS meters with a location).
  // Match both output meter ID and its configured gateway comport.

  const meterConditions = [...entries.entries()]
    .map(() => '(mpm.meter_primary_id = ? AND mpm.comport = ?)')
    .join(' OR ');

  const meterParams = [...entries.entries()].flatMap(
    ([meterId, comport]) => [meterId, comport]
  );

  const [directRows]: any = await db.execute(
    `SELECT DISTINCT CAST(mpm.meter_primary_id AS CHAR) AS meter_id
       FROM meter_primary_master mpm
       JOIN locationmaster lm
         ON lm.locationid = mpm.locationid
       JOIN usermeterassociation uma
         ON uma.locationid = lm.locationid
        AND uma.userid = ?
        AND (
          uma.meterassociateid = lm.meterassociateid
          OR (
            lm.associatedid IS NOT NULL
            AND uma.meterassociateid = lm.associatedid
          )
        )
      WHERE (${meterConditions})
        AND mpm.locationid > 0`,
    [userId, ...meterParams]
  );

  for (const row of directRows) {
    result.add(String(row.meter_id));
  }

  if (database === 'spzmc') return result;

  // MAWS controller meters can have locationid=0.
  // Resolve their location only through active source meters
  // sharing the same gateway comport.

  const fallbackIds = meterIds.filter((id) => !result.has(id));

  if (fallbackIds.length === 0) return result;

  const fallbackPlaceholders = fallbackIds.map(() => '?').join(',');

  const [mappingRows]: any = await db.execute(
    `SELECT DISTINCT
        CAST(controller.meter_primary_id AS CHAR) AS controller_meter_id,
        controller.comport AS controller_comport,
        source.locationid,
        lm.meterassociateid,
        lm.associatedid
       FROM meter_primary_master controller
       JOIN meter_primary_master source
         ON source.comport = controller.comport
        AND source.isactive = 1
        AND source.locationid > 0
       JOIN locationmaster lm
         ON lm.locationid = source.locationid
      WHERE controller.meter_primary_id IN (${fallbackPlaceholders})
        AND controller.locationid = 0`,
    fallbackIds
  );

  const mappingsByController = new Map<string, Map<string, any>>();

  for (const row of mappingRows) {
    const controllerId = String(row.controller_meter_id);
    const expectedComport = entries.get(controllerId);

    if (
      !expectedComport ||
      String(row.controller_comport) !== expectedComport
    ) {
      continue;
    }

    const pairKey = [
      String(row.locationid),
      String(row.meterassociateid ?? ''),
      String(row.associatedid ?? ''),
    ].join(':');

    if (!mappingsByController.has(controllerId)) {
      mappingsByController.set(controllerId, new Map());
    }

    mappingsByController.get(controllerId)!.set(pairKey, row);
  }

  const checkedPairs = new Map<string, boolean>();

  for (const [controllerId, pairs] of mappingsByController) {
    // Multiple possible locations for one gateway are ambiguous: deny access.
    if (pairs.size !== 1) continue;

    const mapping = [...pairs.values()][0];

    const pairKey = [
      String(mapping.locationid),
      String(mapping.meterassociateid ?? ''),
      String(mapping.associatedid ?? ''),
    ].join(':');

    let allowed = checkedPairs.get(pairKey);

    if (allowed === undefined) {
      const [associationRows]: any = await db.execute(
        `SELECT 1
           FROM usermeterassociation
          WHERE userid = ?
            AND locationid = ?
            AND (
              meterassociateid = ?
              OR (? IS NOT NULL AND meterassociateid = ?)
            )
          LIMIT 1`,
        [
          userId,
          mapping.locationid,
          mapping.meterassociateid,
          mapping.associatedid,
          mapping.associatedid,
        ]
      );

      allowed = associationRows.length > 0;
      checkedPairs.set(pairKey, allowed);
    }

    if (allowed) {
      result.add(controllerId);
    }
  }

  return result;
}
