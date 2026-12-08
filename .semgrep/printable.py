from rich.text import Text

from textual_catsearch.text import printable


def ok(value: str, n: int) -> Text:
    # ok: catsearch-text-from-data-without-printable
    hint = Text.assemble(("↹", "dim"), " ")
    # ok: catsearch-text-from-data-without-printable
    hint.append(printable(value), "dim")
    # ok: catsearch-text-from-data-without-printable
    hint.append("  ").append(f"{n + 1}/{len(value)}", "dim")
    # ok: catsearch-text-from-data-without-printable
    Text(f"? {printable(value)}", style="x")
    # ok: catsearch-text-from-data-without-printable
    return Text.assemble(("◂", "dim"), f" {printable(value)} ", ("▸", "dim"))


def bad(value: str, label: str) -> Text:
    # ruleid: catsearch-text-from-data-without-printable
    hint = Text.assemble(("↹", "dim"), label)
    # ruleid: catsearch-text-from-data-without-printable
    hint.append(value, "dim")
    # ruleid: catsearch-text-from-data-without-printable
    Text(f"? {value}", style="x")
    # ruleid: catsearch-text-from-data-without-printable
    return Text.assemble(("◂", "dim"), f" {value} ", ("▸", "dim"))
