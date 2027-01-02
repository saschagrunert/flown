"""Tests for workers module."""

import logging
import os
import pickle
import signal
import subprocess
import sys
import zipfile
from concurrent.futures import Future
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path
from unittest.mock import MagicMock, mock_open, patch

import pytest

import flown.airport_lookup as lookup_module
import flown.workers as workers_module
from flown.logger import logger, set_debug_mode
from flown.workers import init_worker, parse_worker_count
from tests.conftest import cached_in

MB = 1024 * 1024


class TestInitWorker:
    def test_enables_debug(self):
        try:
            init_worker(logging.DEBUG)
            assert logger.level == logging.DEBUG
        finally:
            set_debug_mode(False)

    def test_without_debug_keeps_info_level(self):
        init_worker(logging.INFO)
        assert logger.level == logging.INFO

    def test_does_not_load_the_airport_database(self):
        """Export workers never look up airports; lookups load it lazily."""
        init_worker(logging.INFO)
        assert lookup_module.databases.airports is None

    def test_uses_the_database_of_the_parent(self, monkeypatch):
        """Parse workers must not read the 86,000 row CSV again."""
        lookup_module.databases.reset()
        record = lookup_module.AirportRecord(1.0, 2.0, "Parent Field", "DE")
        init_worker(logging.INFO, pickle.dumps({"ZZZZ": record}))
        with patch.object(lookup_module, "_read_database") as read_csv:
            assert lookup_module.lookup_airport_coordinates("ZZZZ") == (
                1.0,
                2.0,
                "Parent Field",
            )
        read_csv.assert_not_called()

    def test_uses_the_runways_of_the_parent(self):
        """Each parse worker read the runway CSV again (0.2 s)."""
        lookup_module.databases.reset()
        runways = {"ZZZZ": ()}
        init_worker(logging.INFO, None, pickle.dumps(runways))
        with patch.object(lookup_module, "_read_database") as read_csv:
            assert lookup_module.load_runway_database() == runways
        read_csv.assert_not_called()
        lookup_module.databases.reset()

    def test_uses_the_fingerprint_of_the_parent(self):
        """Not one of the files on disk, which a download may have replaced."""
        lookup_module.databases.reset()
        try:
            init_worker(logging.INFO, pickle.dumps({}), pickle.dumps({}), "0badf00d")
            assert lookup_module.database_fingerprint() == "0badf00d"
        finally:
            lookup_module.databases.reset()

    def test_a_fingerprint_without_both_databases_is_not_used(self):
        """The worker loads what it lacks itself, which the fingerprint misses."""
        lookup_module.databases.reset()
        try:
            init_worker(logging.INFO, b"not a pickle", pickle.dumps({}), "0badf00d")
            assert lookup_module.database_fingerprint() != "0badf00d"
        finally:
            lookup_module.databases.reset()

    def test_a_broken_database_is_loaded_lazily(self, monkeypatch):
        lookup_module.databases.reset()
        init_worker(logging.INFO, b"not a pickle")
        assert lookup_module.databases.airports is None


class TestParseWorkerCount:
    @pytest.fixture(autouse=True)
    def _every_byte_pays_off(self, monkeypatch):
        """The files here are a few bytes: the size limits are what counts."""
        monkeypatch.setattr(workers_module, "MIN_PARSE_BYTES_PER_WORKER", 1)

    def test_little_kml_gets_few_workers(self, tmp_path, monkeypatch):
        """A worker costs a process start and the databases before its file."""
        monkeypatch.setattr(workers_module, "MIN_PARSE_BYTES_PER_WORKER", 100)
        files = self._files(tmp_path, *[60] * 10)
        with (
            patch("os.process_cpu_count", return_value=16),
            patch.object(workers_module, "_available_memory_bytes", return_value=None),
        ):
            assert parse_worker_count(files) == 6

    def _files(self, tmp_path, *sizes):
        paths = []
        for index, size in enumerate(sizes):
            path = tmp_path / f"{index}.kml"
            path.write_bytes(b"x" * size)
            paths.append(str(path))
        return paths

    def test_one_worker_per_cpu_when_memory_suffices(self, tmp_path):
        files = self._files(tmp_path, 10, 10, 10)
        with (
            patch("os.process_cpu_count", return_value=2),
            patch.object(
                workers_module, "_available_memory_bytes", return_value=64_000 * MB
            ),
        ):
            assert parse_worker_count(files) == 2

    def test_never_more_workers_than_files(self, tmp_path):
        files = self._files(tmp_path, 10)
        with patch("os.process_cpu_count", return_value=8):
            assert parse_worker_count(files) == 1

    def test_large_files_limit_the_pool(self, tmp_path):
        """A 121 MB gx:Track took 1.68 GB; eight at once must not start."""
        files = self._files(tmp_path, 1000, 10, 10, 10)
        per_large = workers_module.WORKER_BASE_BYTES + 1000 * 15
        per_small = workers_module.WORKER_BASE_BYTES + 10 * 15
        available = per_large + per_small + per_small // 2
        with (
            patch("os.process_cpu_count", return_value=8),
            patch.object(
                workers_module, "_available_memory_bytes", return_value=available
            ),
        ):
            assert parse_worker_count(files) == 2

    def test_at_least_one_worker(self, tmp_path):
        files = self._files(tmp_path, 1000, 1000)
        with patch.object(workers_module, "_available_memory_bytes", return_value=1):
            assert parse_worker_count(files) == 1

    def test_unknown_memory_does_not_limit(self, tmp_path):
        files = self._files(tmp_path, 10, 10, 10)
        with (
            patch("os.process_cpu_count", return_value=4),
            patch.object(workers_module, "_available_memory_bytes", return_value=None),
        ):
            assert parse_worker_count(files) == 3

    def test_a_kmz_counts_with_the_kml_inside(self, tmp_path):
        """A KMZ is ten to twenty times smaller than the KML it holds."""
        kmz = tmp_path / "large.kmz"
        with zipfile.ZipFile(kmz, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("doc.kml", b" " * MB)
        assert kmz.stat().st_size < MB // 100
        files = [str(kmz), *self._files(tmp_path, 10, 10)]
        per_large = workers_module.WORKER_BASE_BYTES + MB * 15
        per_small = workers_module.WORKER_BASE_BYTES + 10 * 15
        # Room for all three if the archive counted with its own size
        available = per_large + per_small // 2
        with (
            patch("os.process_cpu_count", return_value=8),
            patch.object(
                workers_module, "_available_memory_bytes", return_value=available
            ),
        ):
            assert parse_worker_count(files) == 1

    def test_missing_file_counts_as_empty(self, tmp_path):
        with patch.object(
            workers_module, "_available_memory_bytes", return_value=64_000 * MB
        ):
            assert parse_worker_count([str(tmp_path / "missing.kml")]) == 1


class TestAvailableMemory:
    def test_reads_meminfo(self):
        meminfo = "MemTotal: 16000000 kB\nMemAvailable:    2048 kB\n"
        with patch("builtins.open", mock_open(read_data=meminfo)):
            assert workers_module._available_memory_bytes() == 2048 * 1024

    def test_falls_back_to_sysconf(self):
        with (
            patch("builtins.open", side_effect=OSError("no /proc")),
            patch(
                "os.sysconf", side_effect=lambda name: 4096 if "SIZE" in name else 10
            ),
        ):
            assert workers_module._available_memory_bytes() == 40960

    def test_unknown_without_meminfo_and_sysconf(self):
        with (
            patch("builtins.open", mock_open(read_data="MemTotal: 1 kB\n")),
            patch("os.sysconf", side_effect=ValueError("unsupported")),
        ):
            assert workers_module._available_memory_bytes() is None

    def test_container_limit_wins_over_host_memory(self, tmp_path):
        (tmp_path / "memory.max").write_text(f"{2048 * MB}\n")
        (tmp_path / "memory.current").write_text(f"{768 * MB}\n")
        # Page cache the kernel can drop counts as available
        (tmp_path / "memory.stat").write_text(
            f"anon {512 * MB}\ninactive_file {256 * MB}\nactive_file 0\n"
        )
        with (
            patch.object(workers_module, "CGROUP_DIR", str(tmp_path)),
            patch.object(
                workers_module, "_host_available_bytes", return_value=64_000 * MB
            ),
        ):
            assert workers_module._available_memory_bytes() == 1536 * MB

    def test_unlimited_cgroup_keeps_host_memory(self, tmp_path):
        (tmp_path / "memory.max").write_text("max\n")
        with (
            patch.object(workers_module, "CGROUP_DIR", str(tmp_path)),
            patch.object(workers_module, "_host_available_bytes", return_value=MB),
        ):
            assert workers_module._available_memory_bytes() == MB

    def test_container_limit_without_memory_stat(self, tmp_path):
        (tmp_path / "memory.max").write_text(f"{1024 * MB}\n")
        (tmp_path / "memory.current").write_text(f"{1024 * MB}\n")
        with (
            patch.object(workers_module, "CGROUP_DIR", str(tmp_path)),
            patch.object(workers_module, "_host_available_bytes", return_value=None),
        ):
            assert workers_module._available_memory_bytes() == 0


class TestDefaultWorkerCount:
    def _count(self, tmp_path, cpu_max, cpus=16):
        if cpu_max is not None:
            (tmp_path / "cpu.max").write_text(cpu_max)
        with (
            patch.object(workers_module, "CGROUP_DIR", str(tmp_path)),
            patch("os.process_cpu_count", return_value=cpus),
        ):
            return workers_module.default_worker_count()

    def test_a_cpu_quota_limits_the_workers(self, tmp_path):
        """docker run --cpus=2 on a host of 16 CPUs."""
        assert self._count(tmp_path, "200000 100000\n") == 2

    def test_part_of_a_cpu_counts_as_one(self, tmp_path):
        assert self._count(tmp_path, "150000 100000\n") == 2
        assert self._count(tmp_path, "10000 100000\n") == 1

    def test_no_quota_keeps_every_cpu(self, tmp_path):
        assert self._count(tmp_path, "max 100000\n") == 16
        assert self._count(tmp_path, None) == 16
        assert self._count(tmp_path, "garbage") == 16

    def test_jobs_limit_the_workers_further(self, tmp_path):
        workers_module.configure_workers(1)
        try:
            assert self._count(tmp_path, "400000 100000\n") == 1
        finally:
            workers_module.configure_workers(None)


def _double(value):
    return value * 2


def _sigint_handler():
    return signal.getsignal(signal.SIGINT)


def _broken_future(*_args, **_kwargs):
    future: Future[int] = Future()
    future.set_exception(BrokenProcessPool("a worker died"))
    return future


class TestWorkerPool:
    def test_without_processes_a_pool_works_here_without_trying(self, caplog):
        """The build in the page, which has none (flown.browser)."""
        pool_class = MagicMock()
        workers_module.configure_workers(1, processes=False)
        with (
            patch.object(workers_module, "ProcessPoolExecutor", pool_class),
            workers_module.WorkerPool(2, "testing") as pool,
        ):
            assert pool.submit(_double, 2).result() == 4
            assert list(pool.map(_double, [1, 2])) == [2, 4]
        pool_class.assert_not_called()
        assert "failed" not in caplog.text

    def test_a_pool_that_cannot_start_works_here(self, caplog):
        with (
            patch.object(
                workers_module,
                "ProcessPoolExecutor",
                MagicMock(side_effect=OSError("no semaphores")),
            ),
            workers_module.WorkerPool(2, "testing") as pool,
        ):
            assert pool.submit(_double, 2).result() == 4
            assert list(pool.map(_double, [1, 2])) == [2, 4]
        assert "processes for testing failed (no semaphores)" in caplog.text

    def test_a_pool_that_cannot_start_its_workers_works_here(self):
        pool_class = MagicMock()
        pool_class.return_value.submit.side_effect = OSError("no processes")
        with (
            patch.object(workers_module, "ProcessPoolExecutor", pool_class),
            workers_module.WorkerPool(2, "testing") as pool,
        ):
            assert pool.submit(_double, 3).result() == 6
            # Given up: the next task does not try the pool again
            assert pool.submit(_double, 4).result() == 8
        pool_class.return_value.submit.assert_called_once()
        pool_class.return_value.shutdown.assert_called_once()

    def test_a_broken_pool_does_the_task_again_here(self, caplog):
        pool_class = MagicMock()
        pool_class.return_value.submit.side_effect = _broken_future
        with (
            patch.object(workers_module, "ProcessPoolExecutor", pool_class),
            workers_module.WorkerPool(2, "testing") as pool,
        ):
            futures = [pool.submit(_double, value) for value in (1, 2)]
            assert [
                pool.result(f, _double, v) for f, v in zip(futures, (1, 2), strict=True)
            ] == [2, 4]
        # Once, however many tasks it broke
        assert caplog.text.count("going on in this process") == 1

    def test_a_task_that_fails_here_fails_its_future(self):
        with (
            patch.object(
                workers_module, "ProcessPoolExecutor", MagicMock(side_effect=OSError)
            ),
            workers_module.WorkerPool(1, "testing") as pool,
        ):
            future = pool.submit(int, "not a number")
            with pytest.raises(ValueError, match="not a number"):
                future.result()

    def test_an_interrupt_cancels_the_pending_tasks(self):
        """Ctrl-C parsed every file still in the queue before the run ended."""
        pool_class = MagicMock()
        with (
            patch.object(workers_module, "ProcessPoolExecutor", pool_class),
            pytest.raises(KeyboardInterrupt),
            workers_module.WorkerPool(2, "testing"),
        ):
            raise KeyboardInterrupt
        pool_class.return_value.shutdown.assert_called_once_with(
            wait=True, cancel_futures=True
        )

    def test_a_pool_left_without_an_error_finishes_its_tasks(self):
        pool_class = MagicMock()
        with (
            patch.object(workers_module, "ProcessPoolExecutor", pool_class),
            workers_module.WorkerPool(2, "testing"),
        ):
            pass
        pool_class.return_value.shutdown.assert_called_once_with(
            wait=True, cancel_futures=False
        )

    def test_the_workers_leave_an_interrupt_to_the_parent(self):
        """One interrupted with the lock of the result queue held up the
        others for good."""
        before = _sigint_handler()
        with workers_module.WorkerPool(1, "testing", (logging.INFO,)) as pool:
            assert pool.submit(_sigint_handler).result() == signal.SIG_IGN
        assert _sigint_handler() == before

    def test_the_workers_get_the_initializer(self):
        pool_class = MagicMock()
        with patch.object(workers_module, "ProcessPoolExecutor", pool_class):
            workers_module.WorkerPool(3, "testing", (logging.DEBUG,)).shutdown()
        kwargs = pool_class.call_args.kwargs
        assert kwargs["max_workers"] == 3
        assert kwargs["initializer"].func is init_worker
        assert kwargs["initargs"] == (logging.DEBUG,)

    def test_the_workers_use_the_cache_directory_of_the_parent(self, private_caches):
        """Whatever it was when the forkserver started, whose environment they
        are forked with."""
        for directory in (private_caches, private_caches / "other"):
            with (
                cached_in(directory),
                workers_module.WorkerPool(1, "testing", (logging.INFO,)) as pool,
            ):
                found = pool.submit(os.getenv, "FLOWN_CACHE_DIR").result()
            assert found == str(directory)

    @pytest.mark.parametrize(
        ("method", "preloaded"), [("forkserver", True), ("spawn", False)]
    )
    def test_the_forkserver_imports_the_package_for_the_workers(
        self, method, preloaded
    ):
        """Each worker imported it again otherwise; with spawn (macOS and
        Windows) every worker is a new interpreter, which has nothing to
        preload."""
        context = MagicMock()
        context.get_start_method.return_value = method
        with (
            patch("multiprocessing.get_context", return_value=context),
            patch.object(workers_module, "ProcessPoolExecutor", MagicMock()),
        ):
            workers_module.WorkerPool(2, "testing").shutdown()
        if preloaded:
            context.set_forkserver_preload.assert_called_once_with(
                ["__main__", "flown.pipeline"]
            )
        else:
            context.set_forkserver_preload.assert_not_called()

    def test_no_forkserver_is_set_up_without_processes(self):
        """The build in the page has no multiprocessing to speak of."""
        get_context = MagicMock()
        workers_module.configure_workers(None, processes=False)
        with patch("multiprocessing.get_context", get_context):
            workers_module.WorkerPool(2, "testing").shutdown()
        get_context.assert_not_called()

    def test_the_preloaded_package_has_what_every_pool_runs(self):
        """A pool that runs a function of a module flown.pipeline does not
        import would have its workers import it again."""
        names = [name for name in workers_module._WORKER_MODULES if name != "__main__"]
        code = (
            "import sys\n"
            f"for name in {names!r}:\n"
            "    __import__(name)\n"
            "print(' '.join(sorted(m for m in sys.modules if m.startswith('flown'))))"
        )
        done = subprocess.run(  # noqa: S603
            [sys.executable, "-c", code],
            capture_output=True,
            text=True,
            check=True,
            cwd=Path(__file__).parent.parent,
        )
        imported = done.stdout.split()
        for module in (
            "flown.data_exporter",
            "flown.parse_inputs",
            "flown.previews",
            "flown.terrain_fetch",
            "flown.workers",
        ):
            assert module in imported


class TestAKilledRun:
    @pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
    def test_leaves_no_process_behind(self):
        """The workers and their server waited for good, and whatever read
        the output of the run waited for its end with them."""
        code = (
            "import time; from flown.workers import WorkerPool\n"
            "if __name__ == '__main__':\n"
            "    with WorkerPool(2, 'testing', (20,)) as pool:\n"
            "        list(pool.map(abs, [1, 2]))\n"
            "        pool.submit(time.sleep, 120)\n"
            "        print('ready', flush=True)\n"
            "        time.sleep(120)\n"
        )
        run = subprocess.Popen(  # noqa: S603
            [sys.executable, "-c", code], stdout=subprocess.PIPE, text=True
        )
        assert run.stdout is not None
        assert run.stdout.readline() == "ready\n"
        run.kill()
        # The end of the pipe, which every process of the run holds open
        assert run.communicate(timeout=20)[0] == ""


class TestStartWorkerServer:
    @staticmethod
    def _context(method):
        context = MagicMock()
        context.get_start_method.return_value = method
        return patch("multiprocessing.get_context", return_value=context)

    def test_the_forkserver_starts_with_the_package(self):
        with (
            self._context("forkserver") as get_context,
            patch("multiprocessing.forkserver.ensure_running") as ensure_running,
        ):
            workers_module.start_worker_server()
        get_context.return_value.set_forkserver_preload.assert_called_once()
        ensure_running.assert_called_once_with()

    def test_nothing_starts_with_spawn(self):
        with (
            self._context("spawn"),
            patch("multiprocessing.forkserver.ensure_running") as ensure_running,
        ):
            workers_module.start_worker_server()
        ensure_running.assert_not_called()

    def test_nothing_starts_without_processes(self):
        workers_module.configure_workers(None, processes=False)
        with (
            self._context("forkserver") as get_context,
            patch("multiprocessing.forkserver.ensure_running") as ensure_running,
        ):
            workers_module.start_worker_server()
        get_context.assert_not_called()
        ensure_running.assert_not_called()

    def test_a_server_that_cannot_start_is_left_to_the_pool(self):
        with (
            self._context("forkserver"),
            patch(
                "multiprocessing.forkserver.ensure_running",
                side_effect=OSError("no processes"),
            ),
        ):
            workers_module.start_worker_server()
