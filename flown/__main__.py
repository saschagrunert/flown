"""Allow running as `python -m flown`."""

import sys

# Said here, in syntax an older Python can read: it fails to parse cli
if sys.version_info < (3, 14):  # noqa: UP036
    sys.exit(
        f"Error: flown needs Python 3.14 or newer, this is {sys.version.split()[0]}"
    )

from .cli import main

if __name__ == "__main__":
    main()
