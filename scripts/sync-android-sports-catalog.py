"""Copy the owned Android TV league definitions without losing region/query data."""
from pathlib import Path
import json
import re

ROOT = Path(__file__).resolve().parents[1]
ANDROID = ROOT.parent / "AndroidTV/app/src/main/java/com/nuvio/tv/livetv/sports"
source = (ANDROID / "SportsCatalog.kt").read_text(encoding="utf8")
source = source[source.index("val leagues:"):source.index("private val byId")]
labels = dict(re.findall(r'^    (\w+)\("([^"\n]+)"', (ANDROID / "SportsModels.kt").read_text(encoding="utf8"), re.M))
ALL = ["US", "UK", "IE", "CA", "AU", "OTHER"]
aliases = {"US": ["US"], "UK": ["UK", "IE"], "NA": ["US", "CA"], "EVERYWHERE": ALL}


def arguments(text, start):
    parts, begin, depth, quoted, escaped = [], start, 0, False, False
    for i in range(start, len(text)):
        c = text[i]
        if quoted:
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                quoted = False
            continue
        if c == '"':
            quoted = True
        elif c in "([{":
            depth += 1
        elif c in ")]}":
            if depth == 0:
                parts.append(text[begin:i].strip())
                return parts
            depth -= 1
        elif c == "," and depth == 0:
            parts.append(text[begin:i].strip())
            begin = i + 1
    raise ValueError("Unclosed league definition")


def string(value):
    assert value.startswith('"') and value.endswith('"'), value
    return json.loads(value)


leagues = []
for match in re.finditer(r"^\s*(League|soc|rug)\(", source, re.M):
    kind = match.group(1)
    args = arguments(source, match.end())
    named = {}
    positional = []
    for arg in args:
        key = re.match(r"^(\w+)\s*=\s*(.*)$", arg, re.S)
        if key:
            named[key.group(1)] = key.group(2)
        else:
            positional.append(arg)
    if kind == "League":
        lid, sport, name, short = positional[:4]
        sport = sport.removeprefix("Sport.")
        path = string(positional[4]) if len(positional) > 4 and positional[4].startswith('"') else None
        regions = named.get("regions", "EVERYWHERE")
    else:
        lid, name, short = positional[:3]
        sport = "FOOTBALL" if kind == "soc" else "RUGBY"
        path = ("soccer/" if kind == "soc" else "rugby/") + string(lid)
        lid = json.dumps(path)
        regions = named.get("regions", positional[4] if len(positional) > 4 else "emptySet()")
    if regions in aliases:
        regions = aliases[regions]
    else:
        assert regions.startswith(("setOf(", "emptySet(")), regions
        regions = re.findall(r'"([^"\n]+)"', regions)
    leagues.append(dict(id=string(lid), sport=labels[sport], name=string(name), short=string(short),
                        espnPath=path, regions=regions, query=string(named.get("espnQuery", '""'))))

assert len({row["id"] for row in leagues}) == len(leagues)
target = ROOT / "js/ui/screens/sports/sportsLeagues.json"
target.write_text(json.dumps(leagues, ensure_ascii=False, indent=2) + "\n", encoding="utf8")
print(f"Copied {len(leagues)} Android leagues, {sum('US' in row['regions'] for row in leagues)} shown in the US.")
