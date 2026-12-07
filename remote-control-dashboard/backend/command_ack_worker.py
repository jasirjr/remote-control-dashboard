import os
import time
import pymysql
from dotenv import load_dotenv

load_dotenv()
DRY_RUN = os.getenv("DRY_RUN", "0") == "1"
DB_HOST = os.getenv("DB_HOST")
DB_PORT = int(os.getenv("DB_PORT", "3306"))
DB_USER = os.getenv("DB_USER")
DB_PASSWORD = os.getenv("DB_PASSWORD")

DB_DATABASES = [
    db.strip()
    for db in os.getenv("DB_DATABASES", "").split(",")
    if db.strip()
]

ACK_POLL_SECONDS = int(os.getenv("ACK_POLL_SECONDS", "5"))
RTC_DIAGNOSTICS_ENABLED = os.getenv(
    "RTC_DIAGNOSTICS_ENABLED", "0"
) == "1"

RTC_COMMAND_TEXT = os.getenv(
    "RTC_COMMAND_TEXT", "set rtc"
).strip().upper()

RTC_FEEDBACK_COLUMN = os.getenv(
    "RTC_FEEDBACK_COLUMN", "rtc"
).strip()

ALLOWED_RTC_COLUMNS = {"rtc"}

RTC_MAX_CLOCK_DIFFERENCE_SECONDS = int(
    os.getenv("RTC_MAX_CLOCK_DIFFERENCE_SECONDS", "120")
)

RTC_REQUIRE_SENT = os.getenv(
    "RTC_REQUIRE_SENT", "1"
) == "1"


def check_rtc_command(cursor, database, row):
    """Read-only diagnostic. Never acknowledges or deletes commands."""

    deviceid = str(row["deviceid"])
    command = str(row["sendprotocol"] or "").strip().upper()

    if command != RTC_COMMAND_TEXT:
        return False

    if not RTC_DIAGNOSTICS_ENABLED:
        return True

    # Validate dynamic SQL column name.
    if RTC_FEEDBACK_COLUMN not in ALLOWED_RTC_COLUMNS:
        print(f"[{database}] Invalid RTC column configuration")
        return True

    if RTC_REQUIRE_SENT and row["sent_date"] is None:
        print(
            f"[{database}] RTC device={deviceid}: NOT SENT",
            flush=True,
        )
        return True

    # nosemgrep: python.sqlalchemy.security.sqlalchemy-execute-raw-query.sqlalchemy-execute-raw-query -- RTC column is restricted by ALLOWED_RTC_COLUMNS; no user input is interpolated.
    cursor.execute(
        f"""
        SELECT
            `{RTC_FEEDBACK_COLUMN}` AS device_rtc,
            created_date AS feedback_time,
            TIMESTAMPDIFF(
                SECOND,
                `{RTC_FEEDBACK_COLUMN}`,
                created_date
            ) AS offset_seconds
        FROM currentreading
        WHERE meter_primary_id = %s
        LIMIT 1
        """,
        (deviceid,),
    )

    reading = cursor.fetchone()

    if not reading:
        print(f"[{database}] RTC device={deviceid}: NO FEEDBACK")
        return True

    offset = reading["offset_seconds"]
    feedback_time = reading["feedback_time"]

    if (
        offset is None
        or feedback_time is None
        or row["created_date"] is None
        or feedback_time <= row["created_date"]
    ):
        result = "INVALID OR OLD FEEDBACK"
    elif abs(int(offset)) <= RTC_MAX_CLOCK_DIFFERENCE_SECONDS:
        result = "CLOCK OFFSET WITHIN THRESHOLD - ACK NOT VERIFIED"
    else:
        result = "CLOCK OFFSET TOO LARGE"

    print(
        f"[{database}] RTC device={deviceid} "
        f"offset={offset}s "
        f"result={result}",
        flush=True,
    )

    return True

def get_connection(database):
    return pymysql.connect(
        host=DB_HOST,
        port=DB_PORT,
        user=DB_USER,
        password=DB_PASSWORD,
        database=database,
        cursorclass=pymysql.cursors.DictCursor,

        # Required for safe INSERT + DELETE transaction
        autocommit=False,
    )


def check_database(database):
    print(f"[{database}] Checking active commands...")

    conn = get_connection(database)

    try:
        with conn.cursor() as cursor:

            cursor.execute("""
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
                FROM remote_control rc
                ORDER BY rc.created_date
            """)

            rows = cursor.fetchall()

            if not rows:
                print(f"[{database}] No active commands")
                return

            for row in rows:
                deviceid = row["deviceid"]
                sendprotocol = str(row["sendprotocol"]).strip().upper()
            # Handle configurable RTC diagnostics separately.
                # Never process RTC through normal ON/OFF acknowledgement.
                if check_rtc_command(cursor, database, row):
                    continue
                # 1. Identify ON / OFF command configuration
                cursor.execute("""
                    SELECT
                        c.command_type,
                        c.comport,
                        c.meter_primary_id,
                        c.output_index,
                        c.start_address,
                        c.output_action,
                        p.protocol_name,
                        p.isactive
                    FROM meter_output_command_master AS c
                    INNER JOIN remote_control_protocol_master AS p
                        ON p.protocol_id = c.protocol_id
                    WHERE c.meter_primary_id = %s
                    AND p.isactive = 1
                """, (deviceid,))

                configs = cursor.fetchall()

                matched_config = None

                for config in configs:
                    protocol_name = str(
                        config["protocol_name"] or ""
                    ).strip().upper()

                    start_address = str(
                        config["start_address"] or ""
                    ).strip().upper()

                    comport_value = str(
                        config["comport"] or ""
                    ).strip().upper()

                    output_action = str(
                        config["output_action"] or ""
                    ).strip().upper()

                    if protocol_name.startswith("RAWHEX:"):
                        expected_packet = protocol_name[7:]

                        if (
                            len(expected_packet) >= 6
                            and len(expected_packet) <= 100
                            and len(expected_packet) % 2 == 0
                            and all(ch in "0123456789ABCDEF" for ch in expected_packet)
                            and expected_packet[:-4] == start_address + output_action
                            and sendprotocol == expected_packet
                        ):
                            matched_config = config
                            break

                    else:
                        # Existing MAWS matching
                        expected_prefix = (
                            start_address
                            + comport_value
                            + output_action.zfill(2)
                        )

                        if (
                            len(sendprotocol) == len(expected_prefix) + 4
                            and sendprotocol.startswith(expected_prefix)
                        ):
                            matched_config = config
                            break

                if not matched_config:
                    print(
                        f"[{database}] No command config match: "
                        f"deviceid={deviceid} protocol={sendprotocol}"
                    )
                    continue

                # RAWHEX commands require verified device acknowledgement.
                # Do not automatically complete them from currentreading alone.
                protocol_name = str(
                    matched_config.get("protocol_name") or ""
                ).strip().upper()

                if protocol_name.startswith("RAWHEX:"):
                    print(
                        f"[{database}] RAWHEX command matched for "
                        f"device={deviceid}. "
                        f"Automatic ACK disabled until device feedback "
                        f"is independently verified."
                    )
                    continue

                command_type = str(
                    matched_config["command_type"]
                ).strip().upper()

                comport = str(
                    matched_config["comport"]
                ).strip()

                output_index = matched_config["output_index"]

                print(
                    f"[{database}] MATCHED: "
                    f"deviceid={deviceid} "
                    f"command={command_type} "
                    f"output={output_index}"
                )

                # 2. Find related control
                cursor.execute("""
                    SELECT
                        control_id,
                        control_name,
                        sensing_meter_primary_id,
                        sensing_column_name,
                        on_status,
                        off_status
                    FROM control_master
                    WHERE comport = %s
                      AND control_number = %s
                    LIMIT 1
                """, (comport, output_index))

                control = cursor.fetchone()

                if not control:
                    print(
                        f"[{database}] No control mapping found "
                        f"for comport={comport} output={output_index}"
                    )
                    continue

                sensing_meter_id = control["sensing_meter_primary_id"]
                sensing_column = str(
                    control["sensing_column_name"]
                ).strip()

                # Validate the identifier format before checking the database schema.
                if (
                    not sensing_column.isascii()
                    or not sensing_column.replace("_", "").isalnum()
                ):
                    print(
                        f"[{database}] Invalid sensing column: "
                        f"{sensing_column}"
                    )
                    continue

                # Confirm the configured column exists in this database.
                cursor.execute(
                    """
                    SELECT 1
                    FROM INFORMATION_SCHEMA.COLUMNS
                    WHERE TABLE_SCHEMA = DATABASE()
                      AND TABLE_NAME = %s
                      AND COLUMN_NAME = %s
                    LIMIT 1
                    """,
                    ("currentreading", sensing_column),
                )

                if cursor.fetchone() is None:
                    print(
                        f"[{database}] Sensing column does not exist "
                        f"in currentreading: {sensing_column}"
                    )
                    continue

                # 3. Read actual feedback
                query = f"""
                    SELECT
                        `{sensing_column}` AS actual_status,
                        created_date
                    FROM currentreading
                    WHERE meter_primary_id = %s
                    LIMIT 1
                """

                # nosemgrep: python.sqlalchemy.security.sqlalchemy-execute-raw-query.sqlalchemy-execute-raw-query -- sensing_column is validated as a SQL identifier; meter ID is parameterized.
                cursor.execute(query, (sensing_meter_id,))
                reading = cursor.fetchone()

                if not reading:
                    print(
                        f"[{database}] No currentreading found "
                        f"for meter={sensing_meter_id}"
                    )
                    continue

                actual_status = reading["actual_status"]
                feedback_time = reading["created_date"]

                expected_status = (
                    control["on_status"]
                    if command_type == "ON"
                    else control["off_status"]
                )

                print(
                    f"[{database}] STATUS: "
                    f"command={command_type} "
                    f"actual={actual_status} "
                    f"expected={expected_status} "
                    f"feedback_time={feedback_time}"
                )

                # Safety: status values must exist
                if actual_status is None or expected_status is None:
                    print(
                        f"[{database}] Status unavailable - waiting..."
                    )
                    continue

                # 4. Compare requested state with actual device state
                if float(actual_status) == float(expected_status):

                    command_time = row["created_date"]
                    sent_time = row["sent_date"]

                    # Feedback timestamp must exist
                    if feedback_time is None:
                        print(
                            f"[{database}] Feedback timestamp missing. "
                            f"ACK skipped."
                        )
                        continue

                    # Prefer sent_date because device should receive
                    # the command before feedback can acknowledge it.
                    reference_time = command_time

                    if reference_time is None:
                        print(
                            f"[{database}] Command timestamp missing. "
                            f"ACK skipped."
                        )
                        continue

                    # Prevent old currentreading data from completing
                    # a newly created command.
                    if feedback_time < reference_time:
                        print(
                            f"[{database}] OLD FEEDBACK - waiting... "
                            f"feedback={feedback_time} "
                            f"command_sent={reference_time}"
                        )
                        continue

                    print(
                        f"[{database}] FEEDBACK MATCHED ✅ "
                        f"control={control['control_name']}"
                    )

                    if DRY_RUN:
                        print(
                            f"[{database}] DRY RUN: ACK would be attempted "
                            f"for device={deviceid}"
                        )
                        continue
                    # 5. Complete command safely
                    try:
                        # Start transaction
                        conn.begin()

                        # Lock the active command during completion
                        cursor.execute("""
                            SELECT
                                deviceid,
                                sendprotocol,
                                created_date,
                                sent_date,
                                ack_date
                            FROM remote_control
                            WHERE BINARY deviceid = BINARY %s
                            FOR UPDATE
                        """, (deviceid,))

                        locked_command = cursor.fetchone()

                        # The command may already have been removed or changed
                        if not locked_command:
                            print(f"[{database}] Active command no longer exists.")
                            conn.rollback()
                            continue

                        # Verify the exact command has not changed
                        if (
                            str(locked_command["sendprotocol"]).strip().upper() != sendprotocol
                            or locked_command["created_date"] != command_time
                            or locked_command["sent_date"] != sent_time
                            or locked_command["ack_date"] is not None
                        ):
                            print(f"[{database}] Active command changed. ACK skipped.")
                            conn.rollback()
                            continue

                        # Do not complete a command before it has been sent
                        if locked_command["sent_date"] is None:
                            print(f"[{database}] Command not sent yet. ACK skipped.")
                            conn.rollback()
                            continue

                        # Validate feedback against the locked command's sent time
                        if feedback_time <= locked_command["created_date"]:
                            print(f"[{database}] Feedback is older than command creation.")
                            conn.rollback()
                            continue

                        # Re-read actual device status before completing the command.
                        # nosemgrep: python.sqlalchemy.security.sqlalchemy-execute-raw-query.sqlalchemy-execute-raw-query -- reuses the validated query; meter ID is parameterized.
                        cursor.execute(query, (sensing_meter_id,))
                        latest_reading = cursor.fetchone()

                        if not latest_reading:
                            print(f"[{database}] Feedback missing during ACK.")
                            conn.rollback()
                            continue

                        latest_status = latest_reading["actual_status"]
                        latest_time = latest_reading["created_date"]

                        if latest_status is None or latest_time is None:
                            print(f"[{database}] Invalid latest feedback. ACK skipped.")
                            conn.rollback()
                            continue

                        if (
                            float(latest_status) != float(expected_status)
                            or latest_time <= locked_command["created_date"]
                        ):
                            print(f"[{database}] Latest feedback invalid. ACK skipped.")
                            conn.rollback()
                            continue
                        # Copy exact active command into history
                        cursor.execute("""
                            INSERT INTO remote_control_log
                            (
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
                            SELECT
                                deviceid,
                                sendprotocol,
                                created_date,
                                sent_date,
                                NOW(),
                                user,
                                automanual,
                                meterassociateid,
                                description
                            FROM remote_control
                            WHERE BINARY deviceid = BINARY %s
                                AND BINARY sendprotocol = BINARY %s
                                AND created_date = %s
                                AND sent_date = %s
                                AND ack_date IS NULL
                        """, (
                            deviceid,
                            sendprotocol,
                            command_time,
                            sent_time
                        ))

                        inserted = cursor.rowcount

                        if inserted != 1:
                            print(
                                f"[{database}] ACK skipped - "
                                f"active command changed or not found"
                            )
                            conn.rollback()
                            continue

                        
                        # Delete ONLY exact completed command
                        cursor.execute("""
                            DELETE FROM remote_control
                            WHERE BINARY deviceid = BINARY %s
                            AND BINARY sendprotocol = BINARY %s
                            AND created_date = %s
                            AND sent_date = %s
                            AND ack_date IS NULL
                        """, (
                            deviceid,
                            sendprotocol,
                            command_time,
                            sent_time
                        ))

                        deleted = cursor.rowcount

                        if deleted != 1:
                            print(
                                f"[{database}] ACK delete failed - "
                                f"rolling back"
                            )
                            conn.rollback()
                            continue

                        conn.commit()

                        print(
                            f"[{database}] COMMAND COMPLETED ✅ "
                            f"deviceid={deviceid} "
                            f"command={command_type}"
                        )

                    except Exception as e:
                        conn.rollback()

                        print(
                            f"[{database}] ACK ERROR: {e}"
                        )

                else:
                    print(
                        f"[{database}] WAITING FOR FEEDBACK..."
                    )

    finally:
        conn.close()


def main():
    if not DB_HOST or not DB_USER or not DB_DATABASES:
        print("Database connection settings are missing.")
        return

    print("Command ACK worker started")
    print("Databases:", ", ".join(DB_DATABASES))

    while True:
        for database in DB_DATABASES:
            try:
                check_database(database)
            except Exception as e:
                print(f"[{database}] ERROR: {e}")

        time.sleep(ACK_POLL_SECONDS)


if __name__ == "__main__":
    main()
