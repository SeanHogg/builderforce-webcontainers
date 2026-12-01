"""Run with the browser package's Valkey parity test using BFWC_REDIS_PYTHON."""
import os
import operator
import sys

from redis import Redis
from rq import Queue, SimpleWorker
from rq.timeouts import TimerDeathPenalty


class PortableWorker(SimpleWorker):
    # RQ's default SIGALRM timeout is unavailable on Windows.
    death_penalty_class = TimerDeathPenalty


connection = Redis(host="127.0.0.1", port=int(sys.argv[1]), password=os.environ["BFWC_REDIS_PASSWORD"])
assert connection.ping()
queue = Queue("python-tasks", connection=connection)
job = queue.enqueue(operator.add, 20, 22)
PortableWorker([queue], connection=connection).work(burst=True)
assert job.get_status(refresh=True) == "finished"
assert job.return_value() == 42
