import os
import time

from dotenv import load_dotenv
import pymysql
from pymysql.cursors import DictCursor

load_dotenv()
DRY_RUN = os.getenv("DRY_RUN", "0") == "1"

def move_one_command(connection):
    connection.begin()

    try:
        with connection.cursor() as cursor:

            cursor.execute("""
                SELECT q.*
                FROM remote_control_queue AS q
                WHERE q.sent_date IS NULL
                  AND q.ack_date IS NULL

                  /* Protocol must contain only HEX characters */
                  AND q.sendprotocol REGEXP '^[0-9A-Fa-f]+$'

                  /* Queue command must match configured command */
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

                        /* Real output meter must match */
                        AND BINARY q.deviceid =
                            BINARY CAST(config.meter_primary_id AS CHAR)

                        AND q.meterassociateid =
                            config.meter_primary_id

                        /* Only configured ON/OFF command rows */
                        AND UPPER(TRIM(config.command_type))
                            IN ('ON', 'OFF')

                        /* Configuration must be complete */
                        AND config.start_address IS NOT NULL
                        AND config.start_address <> ''

                        AND config.comport IS NOT NULL
                        AND config.comport <> ''

                        AND config.output_action IS NOT NULL
                        AND config.output_action <> ''

                        AND (
                            (
                                /* RAWHEX: complete configured packet */
                                UPPER(TRIM(p.protocol_name)) LIKE 'RAWHEX:%'

                                AND BINARY UPPER(q.sendprotocol) =
                                    BINARY SUBSTRING(
                                        UPPER(TRIM(p.protocol_name)), 8
                                    )

                                AND CHAR_LENGTH(q.sendprotocol) BETWEEN 6 AND 100

                                AND CHAR_LENGTH(q.sendprotocol) MOD 2 = 0

                                /* Ensure configured body matches the action */
                                AND BINARY LEFT(
                                    UPPER(q.sendprotocol),
                                    CHAR_LENGTH(q.sendprotocol) - 4
                                ) =
                                BINARY UPPER(CONCAT(
                                    TRIM(config.start_address),
                                    TRIM(config.output_action)
                                ))
                            )

                            OR

                            (
                                /* Existing MAWS packet format */
                                UPPER(TRIM(p.protocol_name)) NOT LIKE 'RAWHEX:%'

                                AND BINARY LEFT(
                                    UPPER(q.sendprotocol),
                                    CHAR_LENGTH(
                                        CONCAT(
                                            TRIM(config.start_address),
                                            TRIM(config.comport),
                                            LPAD(TRIM(config.output_action), 2, '0')
                                        )
                                    )
                                ) =
                                BINARY UPPER(CONCAT(
                                    TRIM(config.start_address),
                                    TRIM(config.comport),
                                    LPAD(TRIM(config.output_action), 2, '0')
                                ))

                                AND CHAR_LENGTH(q.sendprotocol) =
                                    CHAR_LENGTH(
                                        CONCAT(
                                            TRIM(config.start_address),
                                            TRIM(config.comport),
                                            LPAD(TRIM(config.output_action), 2, '0')
                                        )
                                    ) + 4
                            )
                        )
                  )

                  /*
                   * Never move another command while the same
                   * device already has an active command.
                   */
                  AND NOT EXISTS (
                      SELECT 1
                      FROM remote_control AS rc
                      WHERE BINARY rc.deviceid =
                            BINARY q.deviceid
                  )

                ORDER BY
                    q.created_date,
                    q.deviceid,
                    q.sendprotocol

                LIMIT 1
                FOR UPDATE
            """)

            command = cursor.fetchone()

            if command is None:
                connection.commit()
                return False

            if DRY_RUN:
                print(
                    f"DRY RUN: Eligible command found: "
                    f"device={command['deviceid']} "
                    f"packet={command['sendprotocol']}",
                    flush=True,
                )
                connection.rollback()
                return False
            # Move queue command to active table
            cursor.execute("""
                INSERT INTO remote_control (
                    deviceid,
                    sendprotocol,
                    created_date,
                    sent_date,
                    ack_date,
                    user,
                    automanual,
                    meterassociateid,
                    description
                )
                VALUES (
                    %s, %s, %s, %s, %s,
                    %s, %s, %s, %s
                )
            """, (
                command["deviceid"],
                command["sendprotocol"],
                command["created_date"],
                command["sent_date"],
                command["ack_date"],
                command["user"],
                command["automanual"],
                command["meterassociateid"],
                command["description"],
            ))

            # Delete only the exact queue row that was moved
            cursor.execute("""
                DELETE FROM remote_control_queue
                WHERE BINARY deviceid = BINARY %s
                  AND BINARY sendprotocol = BINARY %s
                  AND created_date = %s
                  AND meterassociateid = %s
            """, (
                command["deviceid"],
                command["sendprotocol"],
                command["created_date"],
                command["meterassociateid"],
            ))

            if cursor.rowcount != 1:
                raise RuntimeError(
                    "Expected exactly one queue row to be deleted"
                )

        connection.commit()

        print(
            f"Moved device {command['deviceid']}: "
            f"{command['sendprotocol']} → ACTIVE",
            flush=True,
        )

        return True

    except BaseException:
        connection.rollback()
        raise


def discover_databases(connection):
    with connection.cursor() as cursor:

        cursor.execute("""
            SELECT TABLE_SCHEMA AS database_name
            FROM information_schema.TABLES
            WHERE TABLE_TYPE = 'BASE TABLE'
              AND TABLE_NAME IN (
                  'control_master',
                  'meter_output_command_master',
                  'remote_control_queue',
                  'remote_control'
              )
            GROUP BY TABLE_SCHEMA
            HAVING COUNT(DISTINCT TABLE_NAME) = 4
            ORDER BY TABLE_SCHEMA
        """)

        return [
            row["database_name"]
            for row in cursor.fetchall()
        ]


def validate_database(connection):

    required = {

        "control_master": {
            "comport",
            "control_number",
        },

        "meter_output_command_master": {
            "comport",
            "output_index",
            "meter_primary_id",
            "command_type",
            "start_address",
            "output_action",
        },

        "remote_control_queue": {
            "deviceid",
            "sendprotocol",
            "created_date",
            "sent_date",
            "ack_date",
            "user",
            "automanual",
            "meterassociateid",
            "description",
        },

        "remote_control": {
            "deviceid",
            "sendprotocol",
            "created_date",
            "sent_date",
            "ack_date",
            "user",
            "automanual",
            "meterassociateid",
            "description",
        },
    }

    with connection.cursor() as cursor:

        # Validate required tables and columns
        for table, columns in required.items():

            cursor.execute("""
                SELECT COLUMN_NAME
                FROM information_schema.COLUMNS
                WHERE TABLE_SCHEMA = DATABASE()
                  AND TABLE_NAME = %s
            """, (table,))

            existing = {
                row["COLUMN_NAME"]
                for row in cursor.fetchall()
            }

            missing = columns - existing

            if missing:
                raise RuntimeError(
                    f"{table} missing columns: "
                    + ", ".join(sorted(missing))
                )

        # Transaction safety check
        cursor.execute("""
            SELECT
                TABLE_NAME,
                TABLE_TYPE,
                ENGINE
            FROM information_schema.TABLES
            WHERE TABLE_SCHEMA = DATABASE()
              AND TABLE_NAME IN (
                  'remote_control_queue',
                  'remote_control'
              )
        """)

        table_rows = cursor.fetchall()

        if len(table_rows) != 2:
            raise RuntimeError(
                "remote_control_queue and remote_control "
                "must both exist"
            )

        for row in table_rows:

            if (
                row["TABLE_TYPE"] != "BASE TABLE"
                or str(row["ENGINE"]).upper() != "INNODB"
            ):
                raise RuntimeError(
                    f"{row['TABLE_NAME']} "
                    f"must be an InnoDB table"
                )


def main():

    settings = {
        "host": os.environ.get(
            "DB_HOST", ""
        ).strip(),

        "port": int(
            os.environ.get(
                "DB_PORT",
                "3306"
            )
        ),

        "user": os.environ.get(
            "DB_USER", ""
        ).strip(),

        "password": os.environ.get(
            "DB_PASSWORD"
        ),

        "cursorclass": DictCursor,

        # Explicit transactions are used inside move_one_command()
        "autocommit": True,

        "connect_timeout": 10,
        "read_timeout": 15,
        "write_timeout": 15,
    }

    if (
        not settings["host"]
        or not settings["user"]
        or settings["password"] is None
    ):
        raise RuntimeError(
            "Database connection settings are missing"
        )

    connections = {}

    # Only explicitly approved databases are processed
    databases = list(dict.fromkeys(
        name.strip()
        for name in os.environ.get(
            "DB_DATABASES",
            ""
        ).split(",")
        if name.strip()
    ))

    if not databases:
        raise RuntimeError(
            "DB_DATABASES must contain "
            "approved database names"
        )

    print(
        "Automatic configurable queue worker started.",
        flush=True,
    )

    print(
        "Approved databases: "
        + ", ".join(databases),
        flush=True,
    )

    try:

        while True:

            for database in databases:

                try:
                    connection = connections.get(
                        database
                    )

                    if connection is None:

                        connection = pymysql.connect(
                            **settings,
                            database=database,
                        )

                        try:

                            validate_database(
                                connection
                            )

                            # Only one worker instance
                            # may process this database.
                            with connection.cursor() as cursor:

                                cursor.execute(
                                    """
                                    SELECT GET_LOCK(
                                        %s,
                                        0
                                    ) AS acquired
                                    """,
                                    (
                                        f"command_queue_worker:"
                                        f"{database}",
                                    ),
                                )

                                acquired = cursor.fetchone()[
                                    "acquired"
                                ]

                            if acquired != 1:
                                print(
                                    f"Worker lock already active "
                                    f"for database: {database}",
                                    flush=True,
                                )

                                connection.close()
                                continue

                        except BaseException:
                            connection.close()
                            raise

                        connections[
                            database
                        ] = connection

                        print(
                            f"Processing database: "
                            f"{database}",
                            flush=True,
                        )

                    if move_one_command(
                        connection
                    ):
                        print(
                            f"Queue move completed in: "
                            f"{database}",
                            flush=True,
                        )

                except Exception as error:

                    print(
                        f"Database {database}: "
                        f"{error}",
                        flush=True,
                    )

                    connection = connections.pop(
                        database,
                        None,
                    )

                    if connection is not None:
                        connection.close()

            time.sleep(5)

    except KeyboardInterrupt:

        print(
            "\nWorker stopped.",
            flush=True,
        )

    finally:

        for connection in connections.values():
            connection.close()


if __name__ == "__main__":
    main()