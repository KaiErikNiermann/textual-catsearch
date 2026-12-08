#!/usr/bin/env bash
# The pre-push gate: run by the global pre-push dispatcher, and by hand before a release.
# Lint, format, strict types, complexity, duplication, the suite, then the TypeScript port.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

echo "▶ ruff check"
poetry run ruff check src tests examples docs
echo "▶ ruff format"
poetry run ruff format --check src tests examples docs
# Pyrefly first: under a second, where pyright, the checker of record, takes several.
echo "▶ pyrefly"
poetry run pyrefly check
echo "▶ pyright (strict)"
poetry run pyright

# Grade B is the ceiling: anything at C or worse is listed and fails.
echo "▶ radon"
above="$(poetry run radon cc -n C -s src)"
if [ -n "$above" ]; then
    echo "$above" >&2
    echo "✗ functions above complexity grade B" >&2
    exit 1
fi

if command -v jscpd >/dev/null; then
    echo "▶ jscpd"
    jscpd --config .jscpd.json --silent
else
    echo "▷ jscpd not installed, duplication not checked" >&2
fi

# The conformance and differential tests ask the TypeScript port too; without node they would
# skip, so the gate requires it rather than pass on a suite that did not run.
echo "▶ pytest"
CATSEARCH_REQUIRE_NODE=1 poetry run pytest

echo "▶ js: install"
pnpm -C js install --frozen-lockfile --silent
echo "▶ js: lint"
pnpm -C js lint
echo "▶ js: typecheck"
pnpm -C js typecheck
echo "▶ js: tests (spec fixtures, properties, API)"
pnpm -C js test
echo "▶ js: size"
pnpm -C js size
# The package as it ships: each build config checks its own types (the core has no DOM, no Node),
# which typecheck, run with both, cannot see.
echo "▶ js: build"
pnpm -C js build
# Sphinx with warnings as errors (autodoc, cross-references, the README include), then the demo
# built into the site. Needs the docs group: poetry install --with docs.
echo "▶ docs"
make -C docs html
# The project's own semgrep rules (.semgrep/), each with its planted cases. Tested one rule file
# at a time: semgrep --test finds no tests in a dot-directory when given the directory.
echo "▶ semgrep (project rules)"
for rule in .semgrep/*.yaml; do
    EIO_BACKEND=posix poetry run semgrep --quiet --metrics off --test --config "$rule" "${rule%.yaml}.py"
done
EIO_BACKEND=posix poetry run semgrep --quiet --metrics off --error --config .semgrep src
# The principled-css markup rules (Tailwind arbitrary values, !important, breakpoint ladders in
# class attributes): they live in the local skill, so they run where it is installed. The docs'
# custom.css is LangCheck's stylesheet copied as is, so it is not held to these rules.
rules="$HOME/.claude/skills/principled-css/rules/principled-css.yml"
if [ -f "$rules" ]; then
    echo "▶ semgrep (principled-css)"
    EIO_BACKEND=posix poetry run semgrep --quiet --metrics off --error \
        --config "$rules" --exclude custom.css js/examples/search-bar js/src/ui docs/_static docs/_templates
else
    echo "▷ principled-css rules not installed, markup not checked" >&2
fi

# WebKit's Linux build needs Ubuntu's libraries; CI runs it, and
# js/scripts/e2e-webkit-docker.sh runs it here. CI sets CATSEARCH_SKIP_E2E=1 where a separate
# job runs the whole e2e suite in Playwright's image, so a bare runner never installs browsers.
if [ "${CATSEARCH_SKIP_E2E:-}" = 1 ]; then
    echo "▷ js: e2e skipped here (CATSEARCH_SKIP_E2E=1), run by its own job" >&2
else
    echo "▶ js: e2e (Chromium, Firefox, Chromium phone)"
    pnpm -C js e2e --project chromium --project firefox --project phone-chromium
fi
