#!/bin/bash
set -e
python - <<'PY'
from pathlib import Path
p = Path("/app/paginate.py")
p.write_text(p.read_text().replace(
    "return total_items // page_size + 1",
    "return (total_items + page_size - 1) // page_size",
))
PY
