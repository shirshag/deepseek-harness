---
name: xlsx
description: Use this skill whenever the user wants to create, read, edit, or analyze Excel workbooks or CSV files (.xlsx, .xlsm, .csv). Triggers include spreadsheets, workbooks, pivot-style tables, column summaries, and any attached or workspace .xlsx/.csv file. Do not use for Word (.docx) or PowerPoint (.pptx).
---

# Spreadsheet and CSV analysis

Uploaded workbooks and CSVs land in the workspace `uploads/` directory. Analyze those paths; do not ask the user to re-attach a file that is already on disk.

## Read and summarize

Prefer pandas. Fall back to the csv module for a plain CSV when pandas is unavailable.

```bash
python - <<'PY'
import sys
from pathlib import Path
path = Path(sys.argv[1])
try:
    import pandas as pd
except ImportError:
    raise SystemExit("install pandas: pip install pandas openpyxl")
if path.suffix.lower() == ".csv":
    df = pd.read_csv(path)
    print("shape", df.shape)
    print(df.head(20).to_string(index=False))
    print(df.dtypes)
else:
    xl = pd.ExcelFile(path)
    print("sheets", xl.sheet_names)
    for name in xl.sheet_names:
        df = xl.parse(name)
        print(f"\n# {name} shape={df.shape}")
        print(df.head(20).to_string(index=False))
        print(df.dtypes)
PY
uploads/workbook.xlsx
```

For a large sheet, print `shape`, column names, dtypes, and a bounded head or value_counts — do not dump the entire frame into the transcript.

## Edit

```bash
python - <<'PY'
from pathlib import Path
import pandas as pd
src = Path("uploads/workbook.xlsx")
out = Path("uploads/workbook-edited.xlsx")
df = pd.read_excel(src, sheet_name=0)
# mutate df
df.to_excel(out, index=False)
print(out)
PY
```

CSV output uses `df.to_csv(path, index=False)`.

## Create

```bash
python - <<'PY'
import pandas as pd
pd.DataFrame({"name": ["a", "b"], "value": [1, 2]}).to_excel("uploads/new.xlsx", index=False)
PY
```

## Raw XML (optional)

An `.xlsx` file is a ZIP of XML. Unpack only when pandas cannot answer a layout question:

```bash
python ../docx/scripts/office/unpack.py uploads/workbook.xlsx unpacked-xlsx/
```

That script lives in the sibling `docx` skill. Prefer pandas for analysis.

## Dependencies

```bash
pip install pandas openpyxl
```
