"""Read the analyst ZIP without extracting or changing its files."""
import base64
import csv
import io
import json
import subprocess
import sys
import zipfile
from pathlib import Path


def cases(archive):
    def read(name):
        return archive.read(name).decode("utf-8-sig")

    def table(name):
        return list(csv.DictReader(io.StringIO(read(name), newline="")))

    for name in sorted(archive.namelist()):
        if not (name.startswith("golden/") and name.endswith("/overdue.json")):
            continue
        _, dataset, date, _ = name.split("/")
        prefix = f"golden/{dataset}/{date}/"
        loans = table(f"data/{dataset}/loans.csv")
        for loan in loans:
            loan["return_date"] = loan["return_date"] or None
        yield {
            "dataset": dataset, "date": date,
            "seed": {
                "loans": loans,
                "books": table(f"data/{dataset}/books.csv"),
                "readers": table(f"data/{dataset}/readers.csv"),
            },
            "report": json.loads(read(name)),
            "detail": base64.b64encode(archive.read(prefix + "overdue_detail.csv")).decode("ascii"),
            "summary": table(prefix + "golden_summary.csv"),
            "summary_copy": table(prefix + "overdue.csv"),
        }


if __name__ == "__main__":
    with zipfile.ZipFile(sys.argv[1]) as archive:
        data = list(cases(archive))
    if len(data) != 7:
        raise SystemExit(f"Expected seven Golden slices, got {len(data)}")
    raise SystemExit(subprocess.run(
        ["node", str(Path(__file__).with_name("golden.check.mjs"))],
        input=json.dumps(data).encode("utf-8"),
        check=False,
    ).returncode)
