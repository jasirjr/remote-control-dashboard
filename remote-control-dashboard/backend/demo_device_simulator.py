import getpass
import time

import pymysql
from pymysql.cursors import DictCursor


# Only these three offline controls can be processed.
# Allowed sensing columns in the existing currentreading table.
DEMO_COLUMNS = {
    f"t{group}s{channel}"
    for group in range(1, 6)
    for channel in range(1, 7)
}

DEMO_COMMANDS = {
    "SIMULATION_ONLY_ON": 1,
    "SIMULATION_ONLY_OFF": 0,
}


def process_one_command(connection):
    connection.begin()

    try:
        with connection.cursor() as cursor:
            cursor.execute("""
                SELECT
                    rc.*,
                    cm.sensing_column_name,
                    TIMESTAMPDIFF(
                        SECOND, rc.sent_date, NOW()
                    ) AS seconds_since_sent
                FROM remote_control AS rc
                INNER JOIN control_master AS cm
                    ON BINARY rc.deviceid =
                       BINARY CAST(cm.control_id AS CHAR)
                WHERE rc.meterassociateid = 999001
                  AND rc.sendprotocol IN (
                      'SIMULATION_ONLY_ON',
                      'SIMULATION_ONLY_OFF'
                  )
                  AND cm.comport = 'OFFLINE-DEMO'
                  AND cm.sensing_meter_primary_id = 999001
                  AND rc.ack_date IS NULL
                  AND (
                      rc.sent_date IS NULL
                      OR TIMESTAMPDIFF(
                          SECOND, rc.sent_date, NOW()
                      ) >= 10
                  )
                ORDER BY rc.created_date, rc.deviceid
                LIMIT 1
                FOR UPDATE
            """)

            command = cursor.fetchone()

            if command is None:
                connection.commit()
                return

            device_id = str(command["deviceid"])

            column = str(
                command["sensing_column_name"] or ""
            ).strip().lower()

            if column not in DEMO_COLUMNS:
                raise RuntimeError(
                    f"Control {device_id}: invalid demo sensing column {column!r}"
            )

            # Stage 1: simulate sending the command.
            if command["sent_date"] is None:
                cursor.execute("""
                    UPDATE remote_control
                    SET sent_date = NOW()
                    WHERE BINARY deviceid = BINARY %s
                      AND BINARY sendprotocol = BINARY %s
                      AND created_date = %s
                      AND sent_date IS NULL
                """, (
                    device_id,
                    command["sendprotocol"],
                    command["created_date"],
                ))

                if cursor.rowcount != 1:
                    raise RuntimeError("Could not mark command as sent")

                connection.commit()

                print(
                    f"Control {device_id}: simulated SEND; "
                    "waiting 10 seconds",
                    flush=True,
                )
                return

            # Stage 2: simulate successful device operation and feedback.
            value = DEMO_COMMANDS[command["sendprotocol"]]

            cursor.execute("""
                SELECT meter_primary_id
                FROM currentreading
                WHERE meter_primary_id = 999001
                FOR UPDATE
            """)

            if cursor.fetchone() is None:
                raise RuntimeError("Demo currentreading row is missing")

            # Configured column has been checked against the allowed sensing columns.
            # nosemgrep: python.sqlalchemy.security.sqlalchemy-execute-raw-query.sqlalchemy-execute-raw-query -- column is restricted by DEMO_COLUMNS; update value is parameterized.
            cursor.execute(
                f"""
                    UPDATE currentreading
                    SET `{column}` = %s,
                        created_date = NOW()
                    WHERE meter_primary_id = 999001
                """,
                (value,),
            )

            # Archive with a simulated acknowledgement timestamp.
            cursor.execute("""
                INSERT INTO remote_control_log (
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
                  AND meterassociateid = 999001
            """, (
                device_id,
                command["sendprotocol"],
                command["created_date"],
            ))

            if cursor.rowcount != 1:
                raise RuntimeError("Expected one command to be logged")

            cursor.execute("""
                DELETE FROM remote_control
                WHERE BINARY deviceid = BINARY %s
                  AND BINARY sendprotocol = BINARY %s
                  AND created_date = %s
                  AND meterassociateid = 999001
            """, (
                device_id,
                command["sendprotocol"],
                command["created_date"],
            ))

            if cursor.rowcount != 1:
                raise RuntimeError("Expected one active command to be deleted")

        connection.commit()

        state = "ON" if value == 1 else "OFF"
        print(
            f"Control {device_id}: simulated {state} feedback; "
            "ACK logged; active command removed",
            flush=True,
        )

    except BaseException:
        connection.rollback()
        raise


def main():
    username = input("Database username: ")
    password = getpass.getpass("Database password: ")

    connection = pymysql.connect(
        host="127.0.0.1",
        port=3306,
        user=username,
        password=password,
        database="sail",
        cursorclass=DictCursor,
        autocommit=True,
        connect_timeout=10,
        read_timeout=15,
        write_timeout=15,
    )

    try:
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT GET_LOCK(%s, 0) AS acquired",
                ("sail_demo_device_simulator",),
            )

            if cursor.fetchone()["acquired"] != 1:
                print("Another demo simulator is already running.")
                return

        print(
            "Offline device simulator started.\n"
            "Configured OFFLINE-DEMO controls using meter 999001 are processed.\n"
            "No commands are sent to hardware.\n"
            "Press Ctrl+C to stop.",
            flush=True,
        )

        while True:
            process_one_command(connection)
            time.sleep(2)

    except KeyboardInterrupt:
        print("\nSimulator stopped.")

    except Exception as error:
        print(f"Simulator stopped because of an error: {error}")

    finally:
        connection.close()


if __name__ == "__main__":
    main()