# Queries in SQL

`parse(...).filter(rows)` asks every row in memory, which is cheap per keystroke for the rows on screen. When the rows live in a database, or there are too many to load, the database should do the first pass. `to_sql` (Python) and `toSql` (TypeScript, from `catsearch/sql`) turn what they can of a query into a WHERE clause, with every value bound as a parameter:

```python
import sqlite3
from textual_catsearch import parse, sql_fold, to_sql

conn = sqlite3.connect("works.db")
conn.create_function("catsearch_fold", 1, sql_fold, deterministic=True)

query = parse("kind:film year:2020.. -state:watched genre:horror", SCHEMA)
where = to_sql(query.expr, SCHEMA, {"kind": "kind", "year": "year", "state": "state"})
found = conn.execute(f"SELECT * FROM works WHERE {where.sql}", where.params).fetchall()
rows = [to_row(r) for r in found]
if not where.exact:
    rows = query.filter(rows)
```

```ts
import { DatabaseSync } from "node:sqlite";
import { parse } from "catsearch";
import { sqlFold, toSql } from "catsearch/sql";

db.function("catsearch_fold", { deterministic: true }, sqlFold);
const where = toSql(query.expr, schema, { kind: "kind", year: "year", state: "state" });
const found = db.prepare(`SELECT * FROM works WHERE ${where.sql}`).all(...where.params);
const rows = where.exact ? found.map(toRow) : query.filter(found.map(toRow));
```

The clause never loses a row the query keeps. `exact` says whether it keeps only those; when it is false, run the query's own filter over what comes back, and the answer is what `filter` over every row would give. Above, `genre:horror` is not in the map, so the database narrows by kind, year and state, and the filter decides the genre.

## The column map

The map is written by the program, never by the person typing: its SQL goes into the clause as it is. It names, for each field that lives in one column, the SQL for that column, and for a flag field, the SQL for each flag:

```python
{
    "kind": "kind",  # an enum field
    "year": "release_year",  # a number field
    "title": "lower(title)",  # any SQL expression works
    "is": {  # a flag field: every flag, by name
        "watched": "state = 'watched'",
        "favourite": "favourite",
        "blocked": None,  # only the evaluator can tell
    },
}
```

A column holds what the field's accessor returns for the row: one value, or NULL when it returns nothing (for text and enum fields, `''` is nothing too, as it is in the rows). A field whose accessor returns several values (`genres`), a custom field, whose test is code, and a relation path (`sequel-of.year:`) stay out of the map; a clause on one keeps every row and makes the result inexact. A flag mapped to `None` (`null`) does the same.

A map that cannot be meant is refused with `ValueError` (`Error` in TypeScript), naming what is wrong: a name the schema has no field for, an alias in place of the field's name, a custom field, a flag field mapped to one column, a flag field that leaves out one of its flags or names one it does not have, and a column of blank SQL.

## What each clause becomes

| Clause | SQL |
| --- | --- |
| text `title:dune` | `catsearch_fold(title) LIKE '%dune%' ESCAPE '\'`, the value folded and its `%`, `_` and `\` escaped |
| enum `kind:film` | `catsearch_fold(kind) IN ('movie')`, after the field's `normalize` |
| number `year:2020..2024`, `took:>5m` | `year >= 2020 AND year <= 2024`, strict where the range is |
| flag `is:watched` | the flag's SQL, NULL read as false |
| `none` (`year:none`) | `year IS NULL`; `COALESCE(kind, '') = ''` for text and enum |
| `+` (`genre:a+b`) | each value AND-ed |
| `-clause`, `-( … )`, `OR` | `NOT`, `OR`, pushed down only when what is under them is exact |

Each value is a parameter. `placeholder="$"` (`{ placeholder: "$" }`) writes `$1`, `$2` and on for drivers that number them, counted from `first`. An integer bound past 64 bits is bound as the nearest float, which no 64-bit column value can tell apart from the exact one.

Text is compared folded on both sides (`Café` finds `cafe`), so the database needs the library's own fold registered under the name `to_sql` is given as `fold` (`catsearch_fold` by default): `sql_fold` and `sqlFold` are that function, with NULL kept as NULL.

## What was checked

Both ports were checked against SQLite, generating rows and queries over the spec's three schemas and asserting that the clause keeps every row `filter` keeps, and exactly those when `exact`.

| Port | Driver | Generator |
| --- | --- | --- |
| Python | `sqlite3` | Hypothesis |
| TypeScript | `node:sqlite` | fast-check |

- Planted mutants were each caught: a negation pushed below an inexact clause, a bound off by one, `''` counted as a value.
- The two ports give the same SQL, parameters and `exact` for every spec case.
- NaN: SQLite stores a NaN as NULL (seen with SQLite 3.54.0 through both drivers), and the evaluator reads NaN as no number, so `took:none` keeps such a row in both. The property generates NaN durations and pins the case.

Not tested:

- Other databases, though the SQL is plain (`COALESCE`, `LIKE … ESCAPE`, `IN`, `TRUE`, `FALSE`).
- A database that keeps NaN apart from NULL (PostgreSQL), which would not match it with `IS NULL`.
