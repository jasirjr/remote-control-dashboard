import os
import time
from pathlib import Path

from dotenv import load_dotenv
import pymysql
from pymysql.cursors import DictCursor

load_dotenv(Path(__file__).with_name(".env"))

# Safe by default: only inspect eligible commands.
DRY_RUN = os.getenv("RTC_CLEANUP_DRY_RUN", "1").strip() != "0"
RTC_COMMAND_TEXT = os.getenv(
    "RTC_COMMAND_TEXT", "set rtc"
).strip()

RTC_CLEANUP_LOG_DESCRIPTION = os.getenv(
    "RTC_CLEANUP_LOG_DESCRIPTION",
    "AUTO-CANCELLED - RTC REPLACED BY ON/OFF COMMAND"
).strip()

POLL_SECONDS = int(os.getenv("RTC_CLEANUP_POLL_SECONDS", "5"))


def validate_database(connection):
    required = {
        "control_master": {"comport", "control_number"},
        "meter_output_command_master": {
            "comport", "output_index", "meter_primary_id",
            "command_type", "start_address", "output_action",
            "protocol_id",
        },
        "remote_control_protocol_master": {
            "protocol_id", "protocol_name", "isactive",
        },
        "remote_control_queue": {
            "deviceid", "sendprotocol", "created_date",
            "sent_date", "ack_date", "meterassociateid",
        },
        "remote_control": {
            "deviceid", "sendprotocol", "created_date",
            "sent_date", "ack_date", "user", "automanual",
            "meterassociateid", "description",
        },
        "remote_control_log": {
            "deviceid", "sendprotocol", "created_date",
            "sent_date", "ack_date", "user", "automanual",
            "meterassociateid", "description",
        },
    }

    with connection.cursor() as cursor:
        for table, required_columns in required.items():
            cursor.execute(
                """
                SELECT COLUMN_NAME
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = %s
                """,
                (table,),
            )
            existing = {row["COLUMN_NAME"] for row in cursor.fetchall()}
            missing = required_columns - existing
            if missing:
                raise RuntimeError(
                    f"{table} missing columns: {', '.join(sorted(missing))}"
                )

        cursor.execute(
            """
            SELECT TABLE_NAME, ENGINE
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN (
                  'remote_control_queue',
                  'remote_control',
                  'remote_control_log'
              )
              AND TABLE_TYPE = 'BASE TABLE'
            """
        )
        engines = {row["TABLE_NAME"]: str(row["ENGINE"]).upper()
                   for row in cursor.fetchall()}

        if len(engines) != 3:
            raise RuntimeError("A required command table is missing")

        for table, engine in engines.items():
            if engine != "INNODB":
                raise RuntimeError(f"{table} must use InnoDB")


def cleanup_one_rtc(connection):
    connection.begin()

    try:
        with connection.cursor() as cursor:
            # Select RTC only when a queued ON/OFF command matches
            # the existing active protocol configuration.
            cursor.execute(
                """
                SELECT
                    rc.deviceid,
                    rc.sendprotocol,
                    rc.created_date,
                    rc.sent_date,
                    rc.ack_date,
                    rc.user,
                    rc.automanual,
                    rc.meterassociateid,
                    rc.description
                FROM remote_control AS rc
                INNER JOIN remote_control_queue AS q
                    ON BINARY q.deviceid = BINARY rc.deviceid
                WHERE LOWER(TRIM(COALESCE(rc.sendprotocol, ''))) = LOWER(%s)
                  AND rc.ack_date IS NULL
                  AND q.sent_date IS NULL
                  AND q.ack_date IS NULL
                  AND q.sendprotocol REGEXP '^[0-9A-Fa-f]+$'
                  AND EXISTS (
                      SELECT 1
                      FROM meter_output_command_master AS config
                      INNER JOIN remote_control_protocol_master AS p
                          ON p.protocol_id = config.protocol_id
                         AND p.isactive = 1
                      INNER JOIN control_master AS cm
                          ON cm.comport = config.comport
                         AND cm.control_number = config.output_index
                      WHERE cm.comport <> 'OFFLINE-DEMO'
                        AND BINARY q.deviceid =
                            BINARY CAST(config.meter_primary_id AS CHAR)
                        AND q.meterassociateid = config.meter_primary_id
                        AND UPPER(TRIM(config.command_type)) IN ('ON', 'OFF')
                        AND config.start_address IS NOT NULL
                        AND config.start_address <> ''
                        AND config.comport IS NOT NULL
                        AND config.comport <> ''
                        AND config.output_action IS NOT NULL
                        AND config.output_action <> ''
                        AND (
                            (
                                UPPER(TRIM(p.protocol_name)) LIKE 'RAWHEX:%%'
                                AND BINARY UPPER(q.sendprotocol) =
                                    BINARY SUBSTRING(
                                        UPPER(TRIM(p.protocol_name)), 8
                                    )
                                AND CHAR_LENGTH(q.sendprotocol)
                                    BETWEEN 6 AND 100
                                AND CHAR_LENGTH(q.sendprotocol) MOD 2 = 0
                                AND BINARY LEFT(
                                    UPPER(q.sendprotocol),
                                    CHAR_LENGTH(q.sendprotocol) - 4
                                ) = BINARY UPPER(CONCAT(
                                    TRIM(config.start_address),
                                    TRIM(config.output_action)
                                ))
                            )
                            OR
                            (
                                UPPER(TRIM(p.protocol_name)) NOT LIKE 'RAWHEX:%%'
                                AND BINARY LEFT(
                                    UPPER(q.sendprotocol),
                                    CHAR_LENGTH(CONCAT(
                                        TRIM(config.start_address),
                                        TRIM(config.comport),
                                        LPAD(TRIM(config.output_action), 2, '0')
                                    ))
                                ) = BINARY UPPER(CONCAT(
                                    TRIM(config.start_address),
                                    TRIM(config.comport),
                                    LPAD(TRIM(config.output_action), 2, '0')
                                ))
                                AND CHAR_LENGTH(q.sendprotocol) =
                                    CHAR_LENGTH(CONCAT(
                                        TRIM(config.start_address),
                                        TRIM(config.comport),
                                        LPAD(TRIM(config.output_action), 2, '0')
                                    )) + 4
                            )
                        )
                  )
                ORDER BY q.created_date, q.deviceid, q.sendprotocol
                LIMIT 1
                FOR UPDATE
                """,
                (RTC_COMMAND_TEXT,),
            )
            rtc = cursor.fetchone()

            if rtc is None:
                connection.commit()
                return False

            if DRY_RUN:
                print(
                    f"DRY RUN: eligible RTC row found: "
                    f"device={rtc['deviceid']}, "
                    f"created={rtc['created_date']}, "
                    f"acknowledged={rtc['ack_date'] is not None}",
                    flush=True,
                )
                connection.rollback()
                return False

            # This worker only selects unacknowledged RTC commands.
            # Keep the cancellation reason configurable.
            log_description = RTC_CLEANUP_LOG_DESCRIPTION
            if not log_description:
                raise RuntimeError("RTC cleanup log description is empty")

            cursor.execute(
                """
                INSERT INTO remote_control_log (
                    deviceid, sendprotocol, created_date, sent_date,
                    ack_date, user, automanual, meterassociateid,
                    description
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    rtc["deviceid"],
                    rtc["sendprotocol"],
                    rtc["created_date"],
                    rtc["sent_date"],
                    rtc["ack_date"],
                    rtc["user"],
                    rtc["automanual"],
                    rtc["meterassociateid"],
                    log_description,
                ),
            )

            if cursor.rowcount != 1:
                raise RuntimeError("RTC archival failed")

            cursor.execute(
                """
                DELETE FROM remote_control
                WHERE BINARY deviceid = BINARY %s
                  AND BINARY sendprotocol = BINARY %s
                  AND created_date = %s
                  AND ack_date <=> %s
                """,
                (
                    rtc["deviceid"],
                    rtc["sendprotocol"],
                    rtc["created_date"],
                    rtc["ack_date"],
                ),
            )

            if cursor.rowcount != 1:
                raise RuntimeError("RTC removal failed")

        connection.commit()
        print(
            f"RTC archived for device {rtc['deviceid']}; "
            "the ON/OFF queue worker can process the queued command next.",
            flush=True,
        )
        return True

    except BaseException:
        connection.rollback()
        raise


def main():
    settings = {
        "host": os.environ.get("DB_HOST", "").strip(),
        "port": int(os.environ.get("DB_PORT", "3306")),
        "user": os.environ.get("DB_USER", "").strip(),
        "password": os.environ.get("DB_PASSWORD"),
        "cursorclass": DictCursor,
        "autocommit": True,
        "connect_timeout": 10,
        "read_timeout": 15,
        "write_timeout": 15,
    }

    if not settings["host"] or not settings["user"] or settings["password"] is None:
        raise RuntimeError("Database connection settings are missing")

    databases = list(dict.fromkeys(
        name.strip()
        for name in os.environ.get("DB_DATABASES", "").split(",")
        if name.strip()
    ))
    if not databases:
        raise RuntimeError("DB_DATABASES must list approved databases")

    connections = {}
    print(
        f"RTC cleanup worker started; DRY_RUN={DRY_RUN}; "
        f"databases={','.join(databases)}",
        flush=True,
    )

    try:
        while True:
            for database in databases:
                connection = connections.get(database)

                try:
                    if connection is None:
                        connection = pymysql.connect(
                            **settings,
                            database=database,
                        )
                        try:
                            validate_database(connection)
                            with connection.cursor() as cursor:
                                cursor.execute(
                                    "SELECT GET_LOCK(%s, 0) AS acquired",
                                    (f"rtc_cleanup_worker:{database}",),
                                )
                                acquired = cursor.fetchone()["acquired"]

                            if acquired != 1:
                                print(
                                    f"RTC worker lock already active: {database}",
                                    flush=True,
                                )
                                connection.close()
                                continue
                        except BaseException:
                            connection.close()
                            raise

                        connections[database] = connection
                        print(f"Processing database: {database}", flush=True)

                    cleanup_one_rtc(connection)

                except Exception as error:
                    print(f"Database {database}: {error}", flush=True)
                    stale = connections.pop(database, None)
                    if stale is not None:
                        stale.close()

            time.sleep(POLL_SECONDS)

    except KeyboardInterrupt:
        print("RTC cleanup worker stopped.", flush=True)

    finally:
        for connection in connections.values():
            connection.close()


if __name__ == "__main__":
    main()