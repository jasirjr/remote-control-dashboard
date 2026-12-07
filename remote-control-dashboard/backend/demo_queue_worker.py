import getpass
import time

import pymysql
from pymysql.cursors import DictCursor


def move_one_command(connection):
    connection.begin()

    try:
        with connection.cursor() as cursor:
            # Select the oldest eligible demo command.
            # Leave commands queued if their control is already active.
            cursor.execute("""
                SELECT q.*
                FROM remote_control_queue AS q
                WHERE q.meterassociateid = 999001
                  AND q.sent_date IS NULL
                  AND q.ack_date IS NULL
                  AND q.sendprotocol IN (
                      'SIMULATION_ONLY_ON',
                      'SIMULATION_ONLY_OFF'
                  )
                  AND EXISTS (
                      SELECT 1
                      FROM control_master AS cm
                      WHERE BINARY q.deviceid =
                            BINARY CAST(cm.control_id AS CHAR)
                        AND cm.comport = 'OFFLINE-DEMO'
                        AND cm.sensing_meter_primary_id = 999001
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM remote_control AS rc
                      WHERE BINARY rc.deviceid = BINARY q.deviceid
                  )
                ORDER BY q.created_date, q.deviceid, q.sendprotocol
                LIMIT 1
                FOR UPDATE
            """)

            command = cursor.fetchone()

            if command is None:
                connection.commit()
                return False

            # Preserve every command field.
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

            # Delete only the queue row that was copied.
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

        # Copy and deletion succeed together.
        connection.commit()

        print(
            f"Moved control {command['deviceid']}: "
            f"{command['sendprotocol']} → ACTIVE",
            flush=True,
        )
        return True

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
        # Prevent two copies of this demo worker running together.
        with connection.cursor() as cursor:
            cursor.execute(
                "SELECT GET_LOCK(%s, 0) AS acquired",
                ("sail_demo_queue_worker",),
            )

            if cursor.fetchone()["acquired"] != 1:
                print("Another demo queue worker is already running.")
                return

        print(
            "Demo queue worker started. Checking every 5 seconds.\n"
            "This worker only moves simulation commands to ACTIVE.\n"
            "Press Ctrl+C to stop.",
            flush=True,
        )

        while True:
            move_one_command(connection)
            time.sleep(5)

    except KeyboardInterrupt:
        print("\nWorker stopped.")

    except Exception as error:
        print(f"Worker stopped because of an error: {error}")

    finally:
        # Closing also releases the worker lock.
        connection.close()


if __name__ == "__main__":
    main()