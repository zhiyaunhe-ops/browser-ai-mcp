"""Import a local Luban design-document export (requires PyYAML)."""
import json
from pathlib import Path
import sys

import yaml

root = Path(sys.argv[1]).resolve()
version = root.name.removeprefix("luban-docs-")
if version == root.name:
    sys.exit("Expected a versioned luban-docs-<version> export")
rows = json.loads((root / "inventory.json").read_text(encoding="utf-8"))
index = yaml.safe_load((root / "knowledge-index.yaml").read_bytes())
by_path = {v["documents"]["properties"].removeprefix("knowledge/"): v
           for v in index["components"].values() if "properties" in v["documents"]}
docs = []
for row in rows:
    path = row["file"]
    if not (path.startswith("guides/") or path.endswith("/properties.yaml")):
        continue
    doc = yaml.safe_load((root / path).read_bytes())
    meta = by_path.get(path, {})
    kind = "properties" if "properties" in doc else "guide"
    parts = path.split("/")
    key = ".".join([parts[0], *parts[2:-1]]) if kind == "properties" else path[:-5]
    docs.append(dict(id=key, kind=kind, name=row["title"], sourceFile=path,
                     aliases=meta.get("aliases", []), billTypes=meta.get("billTypes", []), document=doc))
assert len({d["id"] for d in docs}) == len(docs)
out = Path(__file__).resolve().parents[1] / ".runtime/luban-design.json"
out.parent.mkdir(exist_ok=True)
tmp = out.with_suffix(".tmp")
tmp.write_text(json.dumps(dict(version=version, docs=docs), ensure_ascii=False), encoding="utf-8")
tmp.replace(out)
print(f"Imported {len(docs)} design documents into {out}")
