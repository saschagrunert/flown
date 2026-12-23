"""Tests for the package itself."""

import runpy
import subprocess
import sys

import pytest

import flown


def test_version():
    assert flown.__version__ == "1.0.0"


def test_the_package_imports_none_of_its_modules():
    """``--help`` and ``--version`` stay quick: no lxml or numpy."""
    code = (
        "import sys, flown; "
        "print(sorted(m for m in sys.modules if m.startswith('flown.')))"
    )
    result = subprocess.run(  # noqa: S603
        [sys.executable, "-c", code], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == "[]"


@pytest.mark.parametrize("module", ["flown", "flown.obfuscate"])
def test_an_older_python_is_told_so(monkeypatch, module):
    """It ended in the error of the first module it could not read."""
    monkeypatch.delitem(sys.modules, module, raising=False)
    monkeypatch.setattr(sys, "version_info", (3, 13, 1))
    with pytest.raises(SystemExit, match=r"^Error: flown needs Python 3\.14"):
        runpy.run_module(module, run_name="__main__")
